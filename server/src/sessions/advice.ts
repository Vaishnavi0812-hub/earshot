import * as z from "zod/v4";
import { bus } from "../bus.js";
import { config, features } from "../config.js";
import { addEvent, createVerification, getCall, listContacts, updateCall, type Contact, type Household, type Verification } from "../db.js";
import { findFamilyContact, ruleStage } from "../guardian/brain.js";
import { officialChannel } from "../guardian/directory.js";
import { lines } from "../guardian/lines.js";
import { classifyAnswer, verifyFamilyClaim, type VerificationOutcome } from "../guardian/verification.js";
import { FirstTokenTimeout, streamSpeech, structured, type ChatMessage } from "../llm.js";
import { logger } from "../log.js";
import type { InboundMessage, RelayTransport } from "../relay/protocol.js";
import { VoiceOut } from "../relay/voice.js";
import { TACTICS, detectTactics, redact, scoreTactics, type TacticHit, type TacticId } from "../risk/rules.js";
import { STAND_IN_CONTACT } from "../scenarios.js";
import { sendSms } from "../twilio/client.js";

const log = logger("advice");

/**
 * The second-opinion line. Someone who just had a worrying call rings Earshot and describes
 * it. Earshot names the warning signs in plain words, and when the caller claimed to be
 * family, it offers to check with that relative right away by calling and texting the
 * number the family saved. Verification is the point: Earshot doesn't have to guess
 * whether the story was true when it can ask the person who was impersonated.
 */

type Phase = "listening" | "offered" | "verifying" | "closing" | "ended";

export interface AdviceOptions {
  callId: string;
  household: Household;
  transport: RelayTransport;
  /** Name to address the person by, or null when Earshot doesn't know who is calling. */
  addressName: string | null;
  /**
   * real: call and text the saved contact. practice: a stand-in answers (public phone demo).
   * dashboard: the dashboard user answers for the contact (simulator).
   */
  verificationMode: "real" | "practice" | "dashboard";
  /** Whether the household's saved contacts may be used. Never for the public demo. */
  useSavedContacts: boolean;
  /** Phone number of the person calling, for the follow-up text. */
  phone: string | null;
  /** True when Twilio already spoke the greeting. */
  greetingSpoken: boolean;
  maxSeconds?: number;
}

interface Claim {
  kind: "none" | "family" | "institution";
  who: string;
  relationship: string;
  organization: string;
  name: string;
}

const AssessmentSchema = z.object({
  risk: z.number().int().min(0).max(100).describe("How likely the call they describe was a scam, 0-100"),
  tactics: z.array(z.string()).describe(`Tactic ids present in their account. Use these ids: ${TACTICS.map((t) => t.id).join(", ")}`),
  claim: z.object({
    kind: z.enum(["none", "family", "institution"]).describe("Who the CALLER claimed to be"),
    who: z.string().describe("The claimed identity as a short phrase, e.g. 'your grandson Jake' or 'the IRS'. Empty if none"),
    relationship: z.string().describe("Claimed family relationship (grandson, daughter, nephew...). Empty if not family"),
    name: z.string().describe("First name the caller used for themselves, if any. Empty if unknown"),
    organization: z.string().describe("For institution claims: bank, tax, social_security, medicare, police, tech_support, utility or other. Empty otherwise"),
  }),
  harmDone: z.enum(["none", "paid", "shared_details", "remote_access", "unknown"]).describe("Whether the person says they already paid, shared details or let someone into their computer"),
});
type Assessment = z.infer<typeof AssessmentSchema>;

const ASSESS_SYSTEM = `You help Earshot, a phone guardian for older adults. Someone is describing, in their own words, a phone call they received. Assess the CALLER they describe. Report who the caller claimed to be, which scam tactics appear, and whether the person already paid or shared details. The account is already redacted.`;

const FAMILY_WORD = /\b(grand(?:son|daughter|child|kid|baby)|son|daughter|nephew|niece|cousin|brother|sister|husband|wife|mom|mum|dad|uncle|aunt)\b/i;
/** They say they already paid, sent money or handed something over. */
const HARM =
  /\b(i('ve| have)? (already |just )?(paid|sent|wired|transferred|bought|purchased|gave|read (out|them|him|her)|told (them|him|her) (my|the))|i did (pay|send|buy)|they (got|have|took) my|let (them|him|her) (in|on|into|connect|access))\b/i;
const DONE = /^\s*(no|nope|nah|no thanks?|no thank you|that'?s (all|it)|nothing( else)?|i'?m (fine|ok|okay|good)|thanks?|thank you|bye|goodbye)\b[\s\S]{0,40}$/i;

const ORGS: [RegExp, string][] = [
  [/\bsocial security\b/i, "social_security"],
  [/\bmedicare\b/i, "medicare"],
  [/\b(irs|tax(es)?|revenue)\b/i, "tax"],
  [/\b(police|sheriff|court|warrant|officer|marshal)\b/i, "police"],
  [/\b(bank|fraud department|credit card|debit card)\b/i, "bank"],
  [/\b(microsoft|apple|windows|computer|virus|tech support)\b/i, "tech_support"],
  [/\b(electric|utility|power company|gas company|water company)\b/i, "utility"],
];

function rulesClaim(text: string, ids: Set<TacticId>): Claim | null {
  const fam = text.match(FAMILY_WORD);
  if (fam && (ids.has("family_emergency") || /\b(said|says|claim|pretend|it was|it'?s|told me)\b/i.test(text))) {
    const relationship = fam[1]!.toLowerCase();
    return { kind: "family", who: `your ${relationship}`, relationship, organization: "", name: "" };
  }
  for (const [re, org] of ORGS) if (re.test(text)) return { kind: "institution", who: org.replace("_", " "), relationship: "", organization: org, name: "" };
  return null;
}

/** "Jake, your grandson", "your grandson" or whatever was said, for speaking back. */
function familyWho(c: { who: string; relationship: string; name: string }): string {
  const rel = c.relationship.trim().toLowerCase();
  const name = c.name.trim();
  if (rel && name) return `${name}, your ${rel}`;
  if (rel) return `your ${rel}`;
  return c.who || "a relative";
}

const SPEECH_SYSTEM = (name: string | null, signals: string) => `You are Earshot, a calm, kind phone guardian for older adults. ${name ? `You are speaking with ${name}.` : ""} The person on the line is telling you about a phone call they received and wants a second opinion. That call has already ended; they are now on a separate call with you.
Warning signs our rules found in what they said so far: ${signals}.
Reply in two or three short spoken sentences, in everyday words:
- Say plainly whether it sounds like a scam, and give the one or two clearest reasons.
- Don't assume whether they paid or shared anything; only advise on it if they say so.
- If they already paid: for a gift card, call the number on the back of the card straight away and ask to freeze it; for a bank payment or shared card details, call their bank on the number on their own card. Tell them not to send anything more.
- If the caller rings back, they can simply hang up.
- Only ask a question if you don't yet know who the caller claimed to be or what they wanted; then ask one short question about that. Otherwise don't end with a question, because Earshot asks its own follow-up next.
- Never offer to call, text or check with anyone; Earshot does that separately. Never ask for card numbers, codes or account details.
This is a phone call: no lists, no symbols, no markdown.`;

/** Longer than a drill turn: the acknowledgement is already playing while the model thinks. */
const ADVICE_FIRST_TOKEN_MS = 6000;

export class AdviceSession {
  private readonly voice: VoiceOut;
  private phase: Phase = "listening";
  private readonly account: string[] = [];
  private readonly tactics = new Map<TacticId, TacticHit>();
  private history: ChatMessage[] = [];
  private assessment: Assessment | null = null;
  private assessing: Promise<Assessment | null> | null = null;
  private risk = 0;
  private riskMax = 0;
  private turns = 0;
  private closingTurns = 0;
  private offeredContact: Contact | null = null;
  private offerRepeats = 0;
  private outcome: string = "advised";
  /** They said money or details already went. */
  private harm = false;
  private verdictLine = "";
  private lastStillChecking = 0;
  private busy = false;
  private finalized = false;
  private timers = new Set<NodeJS.Timeout>();

  constructor(private readonly opts: AdviceOptions) {
    this.voice = new VoiceOut(opts.transport);
  }

  start() {
    updateCall(this.opts.callId, { status: "in-progress" });
    bus.publish({ type: "call.updated", callId: this.opts.callId, call: getCall(this.opts.callId) });
    const greeting = lines.adviceGreeting(this.opts.addressName);
    if (!this.opts.greetingSpoken) this.voice.say(greeting, "guardian", { interruptible: true });
    this.record(greeting, "advice-greeting");
    this.publishRisk();
    this.timer(() => this.goodbye(), Math.min(this.opts.maxSeconds ?? 360, 360) * 1000);
  }

  handle(msg: InboundMessage) {
    if (this.phase === "ended") return;
    switch (msg.type) {
      case "prompt":
        if (msg.last) void this.onUtterance(msg.voicePrompt);
        return;
      case "dtmf":
        addEvent(this.opts.callId, "dtmf", { digit: msg.digit });
        if (this.phase === "offered" && (msg.digit === "1" || msg.digit === "2")) void this.onOfferAnswer(msg.digit === "1" ? "yes" : "no");
        return;
      case "interrupt":
        this.voice.markSilent();
        return;
      case "info":
        if (/agentSpeaking/i.test(msg.name) && /off|false|stop|ended/i.test(JSON.stringify(msg.value ?? ""))) this.voice.markSilent();
        return;
      default:
        return;
    }
  }

  // ---------- turns ----------

  private async onUtterance(raw: string) {
    this.voice.markSilent();
    const text = redact(raw).trim();
    if (!text) return;
    this.line(text);
    if (this.busy && this.phase !== "verifying") {
      // Still answering: keep what they said for the next turn's assessment.
      if (this.phase === "listening") this.account.push(text);
      return;
    }

    switch (this.phase) {
      case "listening":
        return this.withBusy(() => this.listen(text));
      case "offered": {
        const answer = classifyAnswer(text);
        if (answer === "unclear") {
          if (++this.offerRepeats > 1) return this.onOfferAnswer("no");
          return this.say(`Sorry, shall I check with ${this.offeredContact?.name ?? "them"}? Please say yes or no.`, "advice-offer");
        }
        return this.onOfferAnswer(answer);
      }
      case "verifying":
        if (Date.now() - this.lastStillChecking > 8000 && this.offeredContact) {
          this.lastStillChecking = Date.now();
          this.say(lines.adviceStillChecking(this.offeredContact.name), "advice-waiting");
        }
        return;
      case "closing":
        return this.withBusy(() => this.closing(text));
      default:
        return;
    }
  }

  private async listen(text: string) {
    this.turns++;
    this.account.push(text);
    const story = this.account.join(" ");
    for (const hit of detectTactics(text)) if (!this.tactics.has(hit.id)) this.tactics.set(hit.id, hit);
    this.bumpRisk(scoreTactics(this.tactics.keys()));
    this.assessing = structured({
      system: ASSESS_SYSTEM,
      prompt: `Their account so far:\n"""${story}"""`,
      schema: AssessmentSchema,
      maxTokens: 2000,
    }).then((a) => {
      if (a) this.applyAssessment(a);
      return a;
    });

    const harm = HARM.test(story);
    if (harm) this.harm = true;
    await this.reply(text, () => {
      const parts: string[] = [];
      if (this.tactics.size || harm) parts.push(lines.adviceVerdict([...this.tactics.values()]));
      if (harm) parts.push(lines.adviceRecovery());
      if (!this.tactics.size && !harm) parts.push(lines.adviceNeedMore());
      return parts.join(" ");
    });

    // Let the assessment land while the reply plays, then decide what happens next.
    const assessment = await Promise.race([this.assessing, this.sleep(Math.max(1500, this.voice.remainingMs()))]);
    if (this.phase !== "listening") return;
    const claim = this.claimFrom(assessment ?? this.assessment, story);
    if (claim) return this.actOnClaim(claim);
    const concerning = this.tactics.size > 0 || (this.assessment?.risk ?? 0) >= 50 || harm;
    if (concerning || this.turns >= 3) this.toClosing();
  }

  private claimFrom(a: Assessment | null, story: string): Claim | null {
    if (a && a.claim.kind !== "none") return a.claim.kind === "family" ? { ...a.claim, who: familyWho(a.claim) } : a.claim;
    return rulesClaim(story, new Set(this.tactics.keys()));
  }

  private actOnClaim(claim: Claim) {
    addEvent(this.opts.callId, "claim", claim);
    if (claim.kind === "institution") {
      const ch = officialChannel(claim.organization || "other", this.opts.household);
      const v = createVerification({
        callId: this.opts.callId,
        claimKind: "institution",
        claimText: claim.who,
        contactId: null,
        contactName: ch.orgLabel,
        officialNumber: ch.number,
        channels: ["official-directory"],
        status: "no-contact",
        detail: `Directed to an official channel: ${ch.spoken}`,
      });
      bus.publish({ type: "verification", callId: this.opts.callId, verification: v });
      this.say(lines.adviceInstitution(ch.orgLabel, ch.spoken), "advice-institution");
      return this.toClosing();
    }
    const contact = this.contactFor(claim);
    if (!contact) {
      this.say(lines.adviceNoContact(claim.who), "advice-no-contact");
      return this.toClosing();
    }
    this.offeredContact = contact;
    this.phase = "offered";
    const standIn = contact.id === STAND_IN_CONTACT.id;
    this.say(standIn ? lines.adviceOfferCheckPractice(claim.who, contact.name) : lines.adviceOfferCheck(claim.who, contact.name), "advice-offer");
  }

  private contactFor(claim: Claim): Contact | null {
    if (this.opts.verificationMode === "real") return features.calls ? findFamilyContact({ kind: "family", who: claim.who, relationship: claim.relationship }) : null;
    if (this.opts.useSavedContacts && listContacts().some((c) => c.verifier)) {
      const saved = findFamilyContact({ kind: "family", who: claim.who, relationship: claim.relationship });
      if (saved) return saved;
    }
    // A stand-in for the person the caller claimed to be, clearly announced as such.
    const name = claim.name || STAND_IN_CONTACT.name;
    return { ...STAND_IN_CONTACT, name, relationship: claim.relationship || STAND_IN_CONTACT.relationship };
  }

  private async onOfferAnswer(answer: "yes" | "no") {
    if (this.phase !== "offered" || !this.offeredContact) return;
    if (answer === "no") {
      this.say(lines.adviceDeclined(), "advice-declined");
      return this.toClosing();
    }
    const contact = this.offeredContact;
    this.phase = "verifying";
    this.lastStillChecking = Date.now();
    this.say(lines.adviceChecking(contact.name), "advice-checking");
    const simulate = this.opts.verificationMode === "practice" ? "practice" : this.opts.verificationMode === "dashboard" ? "dashboard" : undefined;
    try {
      await verifyFamilyClaim({
        callId: this.opts.callId,
        contact,
        claimText: this.assessment?.claim.who || `your ${contact.relationship}`,
        protectedName: this.opts.addressName ?? this.opts.household.protectedName,
        simulate,
        timing: "recent",
        onResult: (v, outcome) => this.onVerified(v, outcome, contact),
      });
    } catch (err) {
      log.error("verification failed to start", err);
      this.onVerified(null, "unreachable", contact);
    }
  }

  private onVerified(v: Verification | null, outcome: VerificationOutcome, contact: Contact) {
    if (this.phase !== "verifying") return;
    const practice = v?.channels.includes("practice") ?? false;
    if (outcome === "denied") {
      this.outcome = "verified_scam";
      this.bumpRisk(97);
      this.say(practice ? lines.adviceDeniedPractice(contact.name) : lines.adviceDenied(contact.name), "advice-denied");
    } else if (outcome === "confirmed") {
      this.outcome = "verified_genuine";
      this.risk = Math.min(this.risk, 10);
      this.publishRisk();
      this.say(lines.adviceConfirmed(contact.name), "advice-confirmed");
    } else {
      this.outcome = "unverified";
      this.say(lines.adviceUnreachable(contact.name), "advice-unreachable");
    }
    // Record the result straight away, so the dashboard shows it before the call ends.
    const call = updateCall(this.opts.callId, { outcome: this.outcome, riskMax: this.riskMax });
    bus.publish({ type: "call.updated", callId: this.opts.callId, call });
    this.toClosing();
  }

  private toClosing() {
    if (this.phase === "ended") return;
    this.phase = "closing";
    this.say(lines.adviceAnythingElse(), "advice-anything-else");
  }

  private async closing(text: string) {
    if (DONE.test(text) || ++this.closingTurns > 3) return this.goodbye();
    // A follow-up about the same call; a new suspicious detail can still lead to a check.
    for (const hit of detectTactics(text)) if (!this.tactics.has(hit.id)) this.tactics.set(hit.id, hit);
    this.bumpRisk(scoreTactics(this.tactics.keys()));
    if (HARM.test(text)) this.harm = true;
    await this.reply(text, () => (HARM.test(text) ? lines.adviceRecovery() : lines.adviceGeneral()));
    if (this.phase === "closing") this.say(lines.adviceAnythingElse(), "advice-anything-else");
  }

  private goodbye() {
    if (this.phase === "ended") return;
    this.phase = "ended";
    const bye = lines.adviceGoodbye(this.opts.addressName);
    this.say(bye, "advice-goodbye", true);
    this.timer(() => {
      this.voice.end({ reason: "advice-complete", outcome: this.outcome });
      this.finalize();
    }, this.voice.remainingMs() + 300);
  }

  // ---------- speech ----------

  /** Speaks a model reply to what they just said, or the template when no model is available. */
  private async reply(userText: string, template: () => string) {
    this.history.push({ role: "user", content: userText });
    const signals = [...this.tactics.values()].map((t) => t.label).join(", ") || "none yet";
    if (features.llm) {
      // A short acknowledgement first: it's what a person would say, and it covers the model's thinking time.
      if (this.history.length === 1) this.say(lines.adviceAck(), "advice-ack");
      const stream = this.voice.stream("guardian", { interruptible: true });
      try {
        await streamSpeech({
          system: SPEECH_SYSTEM(this.opts.addressName, signals),
          messages: this.history,
          maxTokens: 800,
          firstTokenTimeoutMs: ADVICE_FIRST_TOKEN_MS,
          onText: (f) => stream.push(f),
        });
        const { spoken } = stream.end();
        if (spoken) {
          this.history.push({ role: "assistant", content: spoken });
          this.record(spoken, "advice-reply");
          if (!this.verdictLine) this.verdictLine = spoken;
          return;
        }
      } catch (err) {
        const reason = err instanceof FirstTokenTimeout ? "model was slow" : "model unavailable";
        log.warn(`second opinion used its built-in answer (${reason})`);
        bus.publish({ type: "notice", callId: this.opts.callId, level: "info", text: `Earshot used its built-in answer (${reason}).`, at: Date.now() });
        if (stream.sentAny) {
          const { spoken } = stream.end();
          this.history.push({ role: "assistant", content: spoken });
          this.record(spoken, "advice-reply");
          return;
        }
      }
    }
    const text = template();
    this.history.push({ role: "assistant", content: text });
    if (!this.verdictLine && this.tactics.size) this.verdictLine = text;
    this.say(text, "advice-reply");
  }

  private say(text: string, kind: string, final = false) {
    if (this.phase === "ended" && !final) return;
    this.voice.say(text, "guardian", { interruptible: true });
    this.record(text, kind);
  }

  private record(text: string, kind: string) {
    bus.publish({ type: "guardian", callId: this.opts.callId, kind, text, at: Date.now() });
    addEvent(this.opts.callId, "guardian", { kind, text, urgency: "normal" });
  }

  private line(text: string) {
    const at = Date.now();
    bus.publish({ type: "transcript", callId: this.opts.callId, speaker: "protected", text, final: true, at });
    addEvent(this.opts.callId, "transcript", { speaker: "protected", text }, at);
  }

  // ---------- assessment and risk ----------

  private applyAssessment(a: Assessment) {
    this.assessment = a;
    if (a.harmDone === "paid" || a.harmDone === "shared_details" || a.harmDone === "remote_access") this.harm = true;
    for (const id of a.tactics) {
      const t = TACTICS.find((x) => x.id === id);
      if (t && !this.tactics.has(t.id)) this.tactics.set(t.id, { id: t.id, label: t.label, explanation: t.explanation, weight: t.weight, match: "" });
    }
    addEvent(this.opts.callId, "analysis", { risk: a.risk, claim: a.claim, harmDone: a.harmDone });
    this.bumpRisk(Math.max(a.risk, scoreTactics(this.tactics.keys())), "model");
  }

  private bumpRisk(value: number, source: "rules" | "model" = "rules") {
    this.risk = Math.max(this.risk, value);
    this.riskMax = Math.max(this.riskMax, this.risk);
    this.publishRisk(source);
  }

  private publishRisk(source: "rules" | "model" = "rules") {
    const tactics = [...this.tactics.values()].map(({ id, label, explanation }) => ({ id, label, explanation }));
    const stage = this.tactics.size ? ruleStage(this.tactics.keys()) : "opening";
    bus.publish({ type: "risk", callId: this.opts.callId, risk: this.risk, stage, tactics, source, at: Date.now() });
    addEvent(this.opts.callId, "risk", { risk: this.risk, stage, tactics, source });
  }

  // ---------- ending ----------

  close() {
    this.finalize();
  }

  private finalize() {
    if (this.finalized) return;
    this.finalized = true;
    this.phase = "ended";
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    const flags = [...this.tactics.values()].sort((a, b) => b.weight - a.weight).map((t) => t.label);
    const who = this.offeredContact?.name;
    const headline =
      this.outcome === "verified_scam"
        ? `Asked about a suspicious call. ${who} confirmed it wasn't them: it was a scam.`
        : this.outcome === "verified_genuine"
          ? `Asked about a call from ${who}. ${who} confirmed it really was them.`
          : this.outcome === "unverified"
            ? `Asked about a call from someone claiming to be ${who}. ${who} couldn't be reached.`
            : flags.length
              ? "Asked for a second opinion on a call with clear signs of a scam."
              : "Asked for a second opinion on a call.";
    const summary = {
      headline,
      redFlags: flags,
      whatWentWell: ["Stopped to check before acting"],
      nextTime: ["Call people back on a number you already have", "Never pay with gift cards, wire transfers or crypto"],
    };
    const call = updateCall(this.opts.callId, { status: "completed", endedAt: Date.now(), riskMax: this.riskMax, outcome: this.outcome, summary });
    bus.publish({ type: "call.ended", callId: this.opts.callId, call });
    log.info(`second opinion ${this.opts.callId} finished: ${this.outcome}`);
    void this.alertFamily();
  }

  /**
   * When the protected person asked from their own phone and the call was a confirmed scam,
   * or money may already have gone, the family hears about it so someone can check in.
   */
  private async alertFamily() {
    if (this.opts.verificationMode !== "real" || !features.twilio) return;
    if (this.outcome !== "verified_scam" && !this.harm) return;
    const name = this.opts.household.protectedName;
    const who = this.offeredContact;
    const recipients = listContacts().filter((c) => c.notify);
    if (!recipients.length) return;
    const what =
      this.outcome === "verified_scam" && who
        ? `${name} asked Earshot about a call from someone claiming to be ${who.name}. ${who.name} said it wasn't them: it was a scam.`
        : `${name} asked Earshot about a call that looks like a scam.`;
    const harm = this.harm ? ` ${name} may already have paid or shared details. Please check in with them soon.` : " Nothing was sent. A quick call to say well done would help.";
    const link = config.PUBLIC_BASE_URL ? ` Details: ${new URL(`/app/calls/${this.opts.callId}`, config.PUBLIC_BASE_URL)}` : "";
    await Promise.all(recipients.map((c) => sendSms(c.phone, `Earshot: ${what}${harm}${link}`)));
    addEvent(this.opts.callId, "family.alerted", { recipients: recipients.map((c) => c.name), harm: this.harm });
    bus.publish({ type: "notice", callId: this.opts.callId, level: "info", text: `Family told by text: ${recipients.map((c) => c.name).join(", ")}`, at: Date.now() });
  }

  // ---------- helpers ----------

  private async withBusy(fn: () => Promise<void>) {
    this.busy = true;
    try {
      await fn();
    } finally {
      this.busy = false;
    }
  }

  private sleep(ms: number): Promise<null> {
    return new Promise((r) => this.timer(() => r(null), ms));
  }

  private timer(fn: () => void, ms: number) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }
}
