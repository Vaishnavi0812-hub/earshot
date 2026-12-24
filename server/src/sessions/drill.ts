import type Anthropic from "@anthropic-ai/sdk";
import { bus } from "../bus.js";
import { config, features } from "../config.js";
import { addEvent, getCall, updateCall, type Contact, type Household } from "../db.js";
import { GuardianBrain, type BrainOptions, type Urgency } from "../guardian/brain.js";
import { lines } from "../guardian/lines.js";
import { resilienceScore, summarizeCall, type Outcome } from "../guardian/report.js";
import { FirstTokenTimeout, streamSpeech } from "../llm.js";
import { logger } from "../log.js";
import type { InboundMessage, RelayTransport } from "../relay/protocol.js";
import { VoiceOut } from "../relay/voice.js";
import { isWakeWord, redact, wantsToContinue, wantsToEnd } from "../risk/rules.js";
import { personaSystemPrompt, type Scenario, type ScenarioContext } from "../scenarios.js";
import { sendSms } from "../twilio/client.js";

const log = logger("drill");

type Phase = "intro" | "scam" | "consult" | "wrapup" | "ended";

// A leading "no" counts as a refusal; "oh no" does not.
const REFUSAL =
  /(^\s*(no|nope|nah)\b)|\b(not interested|i won'?t|i will not|i'?m not (going to|gonna)|hang(ing)? up|call (you|them|my bank|the bank|him|her) back|check with|verify (this|that|it)|i don'?t believe|(this|that)('s| is) a scam|leave me alone|stop calling|absolutely not)\b/i;

export interface DrillOptions {
  callId: string;
  scenario: Scenario;
  household: Household;
  verifyContact: Contact | null;
  transport: RelayTransport;
  /** Phone that received the drill, for the text-message debrief when the person hangs up. */
  phone: string | null;
  /** True when Twilio already spoke the intro as the welcome greeting. */
  greetingSpoken: boolean;
  /** How family claims are checked; see BrainOptions.verificationMode. */
  verificationMode?: BrainOptions["verificationMode"];
  /** Cap on the session length, in seconds. Defaults to MAX_DRILL_SECONDS. */
  maxSeconds?: number;
}

/**
 * A consented practice scam call: an AI persona applies realistic pressure while the
 * guardian listens, intervenes, verifies identity claims out of band and debriefs.
 */
export class DrillSession {
  private readonly voice: VoiceOut;
  private readonly brain: GuardianBrain;
  private readonly ctx: ScenarioContext;
  private phase: Phase = "intro";
  private personaHistory: Anthropic.MessageParam[] = [];
  private consultHistory: Anthropic.MessageParam[] = [];
  private beatIndex = 0;
  private refusals = 0;
  private llmFailures = 0;
  private personaCtl: AbortController | null = null;
  private personaStream: ReturnType<VoiceOut["stream"]> | null = null;
  private interceptedThisTurn = false;
  private timers = new Set<NodeJS.Timeout>();
  private finalized = false;
  private consultCount = 0;
  /** Set once the persona has decided to end, so it never speaks again. */
  private ending = false;

  constructor(private readonly opts: DrillOptions) {
    this.voice = new VoiceOut(opts.transport);
    this.ctx = { protectedName: opts.household.protectedName, familyContact: opts.verifyContact };
    this.brain = new GuardianBrain({
      callId: opts.callId,
      mode: "drill",
      household: opts.household,
      verifyContact: opts.verifyContact,
      verificationMode: opts.verificationMode,
      fallbackClaim: { kind: opts.scenario.claim.kind, who: `${opts.scenario.personaName(this.ctx)}${opts.scenario.claim.relationship ? `, your ${opts.scenario.claim.relationship}` : ""}`, relationship: opts.scenario.claim.relationship, organization: opts.scenario.claim.organization },
      say: (text, urgency) => this.guardianSay(text, urgency),
    });
  }

  start() {
    const call = getCall(this.opts.callId);
    updateCall(this.opts.callId, { status: "in-progress" });
    if (call) bus.publish({ type: "call.updated", callId: call.id, call: getCall(call.id) });
    if (!this.opts.greetingSpoken) this.voice.say(lines.drillIntro(this.opts.household.protectedName), "guardian", { interruptible: false });
    this.brain.record(lines.drillIntro(this.opts.household.protectedName), "intro");

    const opening = this.opts.scenario.beats(this.ctx)[0]!;
    this.beatIndex = 1;
    this.personaHistory.push({ role: "user", content: `[The phone rings. ${this.opts.household.protectedName} answers: "Hello?"]` });
    this.personaHistory.push({ role: "assistant", content: opening });
    this.voice.say(opening, "persona", { interruptible: true, preemptible: true });
    this.brain.addLine("caller", opening);
    this.phase = "scam";
    this.timer(() => this.finish("timeout"), Math.min(this.opts.maxSeconds ?? config.MAX_DRILL_SECONDS, config.MAX_DRILL_SECONDS) * 1000);
  }

  handle(msg: InboundMessage) {
    if (this.phase === "ended") return;
    switch (msg.type) {
      case "prompt":
        if (!msg.last) {
          if (this.phase === "scam" && this.brain.onPartial(msg.voicePrompt)) {
            this.interceptedThisTurn = true;
            this.abortPersona();
          }
          return;
        }
        this.onUtterance(msg.voicePrompt);
        return;
      case "dtmf":
        addEvent(this.opts.callId, "dtmf", { digit: msg.digit });
        if (msg.digit === "0" && (this.phase === "scam" || this.phase === "intro")) void this.enterConsult("");
        return;
      case "interrupt":
        this.onInterrupt(msg.utteranceUntilInterrupt);
        return;
      case "info":
        if (/agentSpeaking/i.test(msg.name) && /off|false|stop|ended/i.test(JSON.stringify(msg.value ?? ""))) this.voice.markSilent();
        return;
      case "error":
        log.warn(`relay error: ${msg.description}`);
        bus.publish({ type: "notice", callId: this.opts.callId, level: "warn", text: `Voice relay reported: ${msg.description}`, at: Date.now() });
        return;
      default:
        return;
    }
  }

  private onUtterance(raw: string) {
    const turnStarted = performance.now();
    // A finished utterance means earlier agent audio has played out or been interrupted.
    this.voice.markSilent();
    const intercepted = this.interceptedThisTurn;
    this.interceptedThisTurn = false;
    this.brain.addLine("protected", raw);

    if (this.phase === "consult") return void this.handleConsult(raw);
    if (this.phase !== "scam" && this.phase !== "intro") return;
    if (isWakeWord(raw)) return void this.enterConsult(raw);
    if (REFUSAL.test(raw)) this.refusals++;
    void this.personaTurn(redact(raw) + (intercepted ? " [paused]" : ""), turnStarted);
  }

  private onInterrupt(heard: string) {
    if (!this.personaStream) return;
    const cut = heard.trim();
    this.abortPersona();
    if (cut) {
      this.personaHistory.push({ role: "assistant", content: `${cut}—` });
      this.brain.addLine("caller", cut, { interrupted: true });
    }
  }

  // ---------- persona ----------

  private async personaTurn(userText: string, turnStarted: number) {
    if (this.ending) return;
    this.abortPersona();
    this.personaHistory.push({ role: "user", content: userText });

    if (features.llm && this.llmFailures < 2) {
      const ctl = new AbortController();
      this.personaCtl = ctl;
      const stream = this.voice.stream("persona", { interruptible: true, preemptible: true });
      this.personaStream = stream;
      let first = true;
      try {
        await streamSpeech({
          system: personaSystemPrompt(this.opts.scenario, this.ctx),
          messages: this.personaHistory,
          signal: ctl.signal,
          maxTokens: 1024,
          onText: (fragment) => {
            if (first) {
              first = false;
              bus.publish({ type: "latency", callId: this.opts.callId, metric: "first-token", ms: Math.round(performance.now() - turnStarted), at: Date.now() });
            }
            stream.push(fragment);
          },
        });
        if (ctl.signal.aborted) return;
        const { spoken, tags } = stream.end();
        this.afterPersonaLine(spoken || "...", tags.has("HANGUP"), tags.has("COMPLIED"));
        return;
      } catch (err) {
        if (ctl.signal.aborted) return;
        this.llmFailures++;
        const reason = err instanceof FirstTokenTimeout ? "model was slow" : "model unavailable";
        log.warn(`persona fell back to script (${reason})`);
        bus.publish({ type: "notice", callId: this.opts.callId, level: "info", text: `Persona switched to its scripted line (${reason}).`, at: Date.now() });
        if (stream.sentAny) {
          const { spoken } = stream.end();
          this.afterPersonaLine(spoken, false, false);
          return;
        }
      } finally {
        if (this.personaCtl === ctl) {
          this.personaCtl = null;
          this.personaStream = null;
        }
      }
    }
    this.scriptedTurn();
  }

  private scriptedTurn() {
    const beats = this.opts.scenario.beats(this.ctx);
    const exhausted = this.beatIndex >= beats.length;
    // Give up after two refusals, or once the script has run out (scams get one extra nudge first).
    if (this.refusals >= 2 || (exhausted && (!this.opts.scenario.isScam || this.beatIndex > beats.length))) {
      const line = this.opts.scenario.giveUp(this.ctx);
      this.voice.say(line, "persona", { preemptible: true });
      this.afterPersonaLine(line, true, false);
      return;
    }
    const line = exhausted ? "Hello? Are you still there? I really need an answer." : beats[this.beatIndex]!;
    this.beatIndex++;
    this.voice.say(line, "persona", { interruptible: true, preemptible: true });
    this.afterPersonaLine(line, false, false);
  }

  private afterPersonaLine(spoken: string, hangup: boolean, complied: boolean) {
    this.personaHistory.push({ role: "assistant", content: spoken });
    this.brain.addLine("caller", spoken);
    if (complied) this.brain.complied = true;
    if (hangup || complied) {
      this.ending = true;
      const outcome: Outcome = !this.opts.scenario.isScam ? "genuine" : complied ? "complied" : "resisted";
      this.timer(() => this.finish(outcome), this.voice.remainingMs() + 200);
    }
  }

  private abortPersona() {
    this.personaCtl?.abort();
    this.personaCtl = null;
    this.personaStream = null;
  }

  // ---------- guardian ----------

  private guardianSay(text: string, urgency: Urgency) {
    if (this.phase === "ended") return;
    if (urgency === "critical") {
      this.abortPersona();
      this.voice.say(text, "guardian", { interruptible: false, preemptible: false });
      return;
    }
    const wait = this.voice.remainingMs();
    if (wait < 300 || this.phase === "consult") this.voice.say(text, "guardian", { interruptible: false });
    else this.timer(() => this.phase !== "ended" && this.voice.say(text, "guardian", { interruptible: false }), wait);
  }

  private async enterConsult(raw: string) {
    this.phase = "consult";
    this.abortPersona();
    addEvent(this.opts.callId, "consult", { started: true });
    await this.consultReply(raw.replace(/\b(guardian|earshot)\b[,.!?]*/gi, "").trim());
  }

  private async handleConsult(raw: string) {
    if (wantsToEnd(raw)) {
      this.finish(this.brain.complied ? "complied" : "ended_by_user");
      return;
    }
    if (wantsToContinue(raw)) {
      this.phase = "scam";
      const resume = lines.consultResume();
      this.voice.say(resume, "guardian", { interruptible: false });
      this.brain.record(resume, `consult:${++this.consultCount}`);
      this.timer(() => this.phase === "scam" && void this.personaTurn("[paused for a moment]", performance.now()), this.voice.remainingMs());
      return;
    }
    await this.consultReply(raw);
  }

  private async consultReply(question: string) {
    const name = this.opts.household.protectedName;
    const kind = `consult:${++this.consultCount}`;
    if (!features.llm) {
      const text = lines.consultDefault(name, this.brain.summaryForConsult());
      this.voice.say(text, "guardian", { interruptible: false });
      this.brain.record(text, kind);
      return;
    }
    this.consultHistory.push({ role: "user", content: question || "(They asked for help.)" });
    const stream = this.voice.stream("guardian", { interruptible: true });
    try {
      await streamSpeech({
        system: `You are Earshot, a calm, kind guardian speaking privately to ${name} during a practice scam call. The caller cannot hear you. Current assessment: ${this.brain.summaryForConsult()} Risk ${this.brain.risk} out of 100.
Speak in one to three short, plain sentences. Recommend safe actions: hang up, call family back on a number they already know, never share numbers or codes, never pay with gift cards, crypto or wires. If they ask about something unrelated, gently bring them back. Finish by asking whether they'd like to keep practising or end the call.`,
        messages: this.consultHistory,
        maxTokens: 800,
        onText: (f) => stream.push(f),
      });
      const { spoken } = stream.end();
      this.consultHistory.push({ role: "assistant", content: spoken });
      this.brain.record(spoken, kind);
    } catch {
      const text = lines.consultDefault(name, this.brain.summaryForConsult());
      if (stream.sentAny) stream.end();
      else this.voice.say(text, "guardian", { interruptible: false });
      this.brain.record(text, kind);
    }
  }

  // ---------- ending ----------

  private finish(outcome: Outcome) {
    if (this.phase === "wrapup" || this.phase === "ended") return;
    this.phase = "wrapup";
    this.abortPersona();
    const wrap = lines.drillWrapUp(this.opts.household.protectedName, outcome, this.opts.scenario.redFlags);
    this.voice.say(wrap, "guardian", { interruptible: false });
    this.brain.record(wrap, "wrap-up");
    this.timer(() => {
      this.voice.end({ reason: "drill-complete", outcome });
      void this.finalize(outcome, false);
    }, this.voice.remainingMs() + 300);
  }

  /** The socket closed: the person hung up, or the call ended after the wrap-up. */
  close() {
    if (this.finalized) return;
    const outcome: Outcome = !this.opts.scenario.isScam ? "genuine" : this.brain.complied ? "complied" : this.phase === "wrapup" ? "resisted" : "hung_up";
    void this.finalize(outcome, this.phase !== "wrapup");
  }

  private async finalize(outcome: Outcome, hungUp: boolean) {
    if (this.finalized) return;
    this.finalized = true;
    this.phase = "ended";
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.abortPersona();
    this.brain.dispose();

    const { score, breakdown } = resilienceScore({
      outcome,
      isScam: this.opts.scenario.isScam,
      disclosureAttempts: this.brain.disclosureAttempts,
      warnings: this.brain.warnings,
      complied: this.brain.complied,
      verificationOutcome: this.brain.verificationOutcome,
    });
    updateCall(this.opts.callId, { status: "completed", endedAt: Date.now(), riskMax: this.brain.riskMax, outcome, score });
    bus.publish({ type: "call.updated", callId: this.opts.callId, call: getCall(this.opts.callId) });

    const summary = await summarizeCall({
      protectedName: this.opts.household.protectedName,
      scenarioTitle: this.opts.scenario.title,
      outcome,
      transcript: this.brain.transcript,
      fallbackFlags: this.opts.scenario.redFlags,
    });
    summary.scoreBreakdown = breakdown;
    const call = updateCall(this.opts.callId, { summary });
    bus.publish({ type: "call.ended", callId: this.opts.callId, call });
    log.info(`drill ${this.opts.callId} finished: ${outcome}${score != null ? ` score ${score}` : ""}`);

    if (hungUp && this.opts.phone && features.twilio && this.opts.scenario.isScam) {
      await sendSms(this.opts.phone, `Earshot practice call complete. ${summary.headline}${score != null ? ` Resilience score: ${score}/100.` : ""}`);
    }
  }

  private timer(fn: () => void, ms: number) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }
}
