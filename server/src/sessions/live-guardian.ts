import type Anthropic from "@anthropic-ai/sdk";
import { bus } from "../bus.js";
import { features } from "../config.js";
import { addEvent, getCall, getHousehold, updateCall } from "../db.js";
import { GuardianBrain } from "../guardian/brain.js";
import { lines } from "../guardian/lines.js";
import { summarizeCall } from "../guardian/report.js";
import { streamSpeech } from "../llm.js";
import { alertFamily, attachGuardianSession, dropCaller, holdCaller } from "../live/protection.js";
import { logger } from "../log.js";
import type { InboundMessage, RelayTransport } from "../relay/protocol.js";
import { VoiceOut } from "../relay/voice.js";
import { isWakeWord, wantsToContinue, wantsToEnd } from "../risk/rules.js";

const log = logger("live-guardian");

/**
 * The guardian's coach leg on a live call. Twilio Conference coaching means only the
 * protected person hears this voice; the caller never does. The leg hears both parties
 * on one mixed channel.
 */
export class LiveGuardianSession {
  private readonly voice: VoiceOut;
  private readonly brain: GuardianBrain;
  private readonly household = getHousehold();
  private privateTalk = false;
  private consultHistory: Anthropic.MessageParam[] = [];
  private finalized = false;
  private callerLeft = false;
  private autoTimeoutUsed = false;

  constructor(private readonly callId: string, transport: RelayTransport) {
    this.voice = new VoiceOut(transport);
    this.brain = new GuardianBrain({
      callId,
      mode: "live",
      household: this.household,
      say: (text) => this.voice.say(text, "guardian", { interruptible: false }),
      onAction: (action) => void this.onModelAction(action),
    });
  }

  start() {
    const signals = attachGuardianSession(this.callId, {
      onCallerHeld: (held) => this.onCallerHeld(held),
      onCallerLeft: (removedByUs) => this.onCallerLeft(removedByUs),
      close: () => this.close(),
    });
    addEvent(this.callId, "guardian.joined", {});
    bus.publish({ type: "notice", callId: this.callId, level: "info", text: "Guardian joined the call as a private coach.", at: Date.now() });
    if (signals?.notes.length) this.brain.whisper(lines.liveBriefing(this.household.protectedName, signals.notes), "normal", "briefing", true);
  }

  handle(msg: InboundMessage) {
    if (this.finalized) return;
    if (msg.type === "prompt") {
      if (!msg.last) {
        if (!this.privateTalk) this.brain.onPartial(msg.voicePrompt);
        return;
      }
      void this.onUtterance(msg.voicePrompt);
    } else if (msg.type === "error") {
      log.warn(`relay error: ${msg.description}`);
    }
  }

  private async onUtterance(raw: string) {
    if (this.privateTalk) {
      // The caller is on hold, so only the protected person is speaking.
      this.brain.addLine("protected", raw);
      if (wantsToEnd(raw)) return void dropCaller(this.callId);
      if (wantsToContinue(raw)) {
        this.say(lines.timeoutResume(), "consult-resume");
        return void holdCaller(this.callId, false);
      }
      return void this.consult(raw);
    }
    this.brain.addLine("mixed", raw);
    if (isWakeWord(raw)) {
      const held = await holdCaller(this.callId, true).catch(() => false);
      if (!held) this.say(lines.consultDefault(this.household.protectedName, this.brain.summaryForConsult()), "consult");
    }
    if (this.brain.risk >= 80) void alertFamily(this.callId, [...this.brain.tactics.values()].slice(0, 2).map((t) => t.label.toLowerCase()).join(", ") || "high risk");
    updateCall(this.callId, { riskMax: this.brain.riskMax });
  }

  private async onModelAction(action: "timeout" | "end_call") {
    if (this.autoTimeoutUsed || this.privateTalk || this.callerLeft) return;
    this.autoTimeoutUsed = true;
    void alertFamily(this.callId, action === "end_call" ? "very high risk" : "high pressure");
    await holdCaller(this.callId, true).catch((err) => log.warn("auto timeout failed", err));
  }

  private onCallerHeld(held: boolean) {
    this.privateTalk = held;
    if (held) this.say(lines.timeoutStart(this.household.protectedName), "timeout");
  }

  private onCallerLeft(removedByUs: boolean) {
    this.callerLeft = true;
    this.privateTalk = false;
    this.say(removedByUs ? lines.callerRemoved(this.household.protectedName) : `The caller hung up, ${this.household.protectedName}. If anything they said worries you, call family on a number you know.`, "caller-left");
  }

  private async consult(question: string) {
    const name = this.household.protectedName;
    if (!features.llm) return this.say(lines.consultDefault(name, this.brain.summaryForConsult()), "consult");
    this.consultHistory.push({ role: "user", content: question });
    const stream = this.voice.stream("guardian", { interruptible: true });
    try {
      await streamSpeech({
        system: `You are Earshot, a calm, kind guardian speaking privately to ${name}. The caller is on hold and cannot hear you. Assessment so far: ${this.brain.summaryForConsult()} Risk ${this.brain.risk} out of 100.
Speak in one to three short, plain sentences. Recommend safe actions: hang up, call family back on a number they already know, never share numbers or codes, never pay with gift cards, crypto or wires. Tell them they can say "hang up" to remove the caller or "put them back" to continue.`,
        messages: this.consultHistory,
        maxTokens: 200,
        onText: (f) => stream.push(f),
      });
      const { spoken } = stream.end();
      this.consultHistory.push({ role: "assistant", content: spoken });
      this.brain.record(spoken, `consult:${this.consultHistory.length}`);
    } catch {
      if (stream.sentAny) stream.end();
      else this.say(lines.consultDefault(name, this.brain.summaryForConsult()), "consult");
    }
  }

  private say(text: string, kind: string) {
    this.voice.say(text, "guardian", { interruptible: false });
    this.brain.record(text, kind);
  }

  close() {
    if (this.finalized) return;
    this.finalized = true;
    this.brain.dispose();
    void (async () => {
      const outcome = this.callerLeft ? "resisted" : this.brain.riskMax >= 70 ? "high-risk" : "completed";
      updateCall(this.callId, { status: "completed", endedAt: Date.now(), riskMax: this.brain.riskMax, outcome });
      const summary = await summarizeCall({
        protectedName: this.household.protectedName,
        scenarioTitle: null,
        outcome: this.callerLeft ? "resisted" : "dropped",
        transcript: this.brain.transcript,
        fallbackFlags: [...this.brain.tactics.values()].map((t) => t.label),
      });
      const call = updateCall(this.callId, { summary });
      bus.publish({ type: "call.ended", callId: this.callId, call: call ?? getCall(this.callId) });
    })();
  }
}
