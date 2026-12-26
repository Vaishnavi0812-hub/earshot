import { bus, type Speaker, type TacticView } from "../bus.js";
import { features } from "../config.js";
import { addEvent, createVerification, listContacts, type Contact, type Household, type Verification } from "../db.js";
import { logger } from "../log.js";
import { analyzeConversation, type Analysis, type TranscriptLine } from "../risk/analyzer.js";
import { containsSafeWord, detectDisclosure, detectTactics, getTactic, redact, scoreTactics, type TacticHit, type TacticId } from "../risk/rules.js";
import { officialChannel } from "./directory.js";
import { lines } from "./lines.js";
import { verifyFamilyClaim, type VerificationOutcome } from "./verification.js";

const log = logger("brain");

export type Urgency = "critical" | "normal";

export interface Claim {
  kind: "family" | "institution";
  who: string;
  relationship?: string;
  organization?: string;
}

export interface BrainOptions {
  callId: string;
  mode: "drill" | "live";
  household: Household;
  /** Speak privately to the protected person. */
  say: (text: string, urgency: Urgency, kind: string) => void;
  /** Live mode: ask the call controller to hold or drop the caller. */
  onAction?: (action: "timeout" | "end_call") => void;
  /** Drill mode: contact explicitly chosen for out-of-band verification. */
  verifyContact?: Contact | null;
  /** Claim to assume when no model is available to extract one (drills only). */
  fallbackClaim?: Claim | null;
  /**
   * How family claims are checked.
   * real: call and text the saved contact (the default).
   * dashboard: no call; the dashboard user answers for the contact (public demo).
   * dashboard-if-offline: real when telephony is configured, otherwise dashboard (family simulator).
   * practice: no call; a clearly announced stand-in answers (phone demo line).
   */
  verificationMode?: "real" | "dashboard" | "dashboard-if-offline" | "practice";
}

const WHISPER_COOLDOWN_MS = 6000;
const HIGH_WEIGHT = 35;

/**
 * The guardian's reasoning core, shared by practice drills and live protection.
 * Fast path: deterministic rules on every fragment. Slow path: model analysis per turn.
 * Identity claims are verified out of band rather than judged by the voice.
 */
export class GuardianBrain {
  readonly transcript: TranscriptLine[] = [];
  readonly tactics = new Map<string, TacticView>();
  private ruleTacticIds = new Set<TacticId>();
  private analysis: Analysis | null = null;
  risk = 0;
  riskMax = 0;
  stage = "opening";
  disclosureAttempts = 0;
  warnings = 0;
  complied = false;
  resisted = false;
  verificationOutcome: VerificationOutcome | null = null;
  verificationContactName: string | null = null;

  private whisperedKeys = new Set<string>();
  private lastWhisperAt = 0;
  private lastWhisperRisk = 0;
  private claimHandled = false;
  private safeWordHeard = false;
  private interceptedTurn = -1;
  private turn = 0;
  private analysisCtl: AbortController | null = null;
  private analysisQueued = false;
  private disposed = false;

  constructor(private readonly opts: BrainOptions) {}

  // ---------- transcript ingestion ----------

  addLine(speaker: Speaker & TranscriptLine["speaker"], raw: string, extra: { interrupted?: boolean } = {}) {
    const text = redact(raw).trim();
    if (!text) return;
    this.transcript.push({ speaker, text });
    const at = Date.now();
    bus.publish({ type: "transcript", callId: this.opts.callId, speaker, text, final: true, at, ...extra });
    addEvent(this.opts.callId, "transcript", { speaker, text, ...extra }, at);

    if (speaker === "protected") {
      this.turn++;
      this.checkDisclosure(raw);
    } else {
      this.onCallerText(text);
    }
    this.scheduleAnalysis();
  }

  /** Still-being-spoken text from the protected person. Returns true when the guardian intervened. */
  onPartial(raw: string): boolean {
    bus.publish({ type: "transcript", callId: this.opts.callId, speaker: this.opts.mode === "live" ? "mixed" : "protected", text: redact(raw), final: false, at: Date.now() });
    return this.checkDisclosure(raw);
  }

  private checkDisclosure(raw: string): boolean {
    if (this.interceptedTurn === this.turn) return false;
    const d = detectDisclosure(raw);
    if (!d) return false;
    this.interceptedTurn = this.turn;
    this.disclosureAttempts++;
    // Being asked for (or offering) a code or number is the extraction stage, whatever was heard before.
    if (!this.analysis && STAGE_ORDER.indexOf(this.stage) < STAGE_ORDER.indexOf("extraction")) this.stage = "extraction";
    this.bumpRisk(Math.max(this.risk, 80), "rules");
    this.whisper(lines.stopDisclosure(this.opts.household.protectedName, d.kind), "critical", "stop-disclosure");
    return true;
  }

  private onCallerText(text: string) {
    const hits = detectTactics(text);
    const fresh: TacticHit[] = [];
    for (const h of hits) {
      if (!this.ruleTacticIds.has(h.id)) fresh.push(h);
      this.ruleTacticIds.add(h.id);
      this.tactics.set(h.id, { id: h.id, label: h.label, explanation: h.explanation });
    }
    if (hits.length) this.recomputeRisk("rules");

    if (this.opts.household.safeWord && !this.safeWordHeard && containsSafeWord(text, this.opts.household.safeWord)) {
      this.safeWordHeard = true;
      this.whisper(lines.safeWordHeard(this.opts.household.protectedName), "normal", "safe-word");
    }

    // Fast path: name a high-weight tactic the moment it appears, or as soon as the
    // cooldown allows. A dangerous tactic is never silently dropped.
    const urgent = fresh.filter((h) => h.weight >= HIGH_WEIGHT).sort((a, b) => b.weight - a.weight)[0];
    if (urgent) this.warnAboutTactic(urgent);

    // Without a model analysis, infer the script stage from the tactics heard so far.
    if (!this.analysis) {
      const next = ruleStage(this.ruleTacticIds);
      if (STAGE_ORDER.indexOf(next) > STAGE_ORDER.indexOf(this.stage)) {
        this.stage = next;
        this.publishRisk("rules");
      }
    }

    // Without a model, fall back to the scenario's known claim once pressure appears.
    if (!features.llm && this.opts.fallbackClaim && scoreTactics(this.ruleTacticIds) >= 25) this.handleClaim(this.opts.fallbackClaim);
  }

  private pendingTactic: TacticHit | null = null;
  private pendingTacticTimer: NodeJS.Timeout | null = null;

  private warnAboutTactic(hit: TacticHit) {
    if (this.canWhisper("normal")) {
      this.warnings++;
      this.whisper(lines.tactic(this.opts.household.protectedName, hit), "normal", `tactic:${hit.id}`);
      return;
    }
    if (this.pendingTactic && this.pendingTactic.weight >= hit.weight) return;
    this.pendingTactic = hit;
    if (this.pendingTacticTimer) clearTimeout(this.pendingTacticTimer);
    this.pendingTacticTimer = setTimeout(() => {
      this.pendingTacticTimer = null;
      const next = this.pendingTactic;
      this.pendingTactic = null;
      if (next && !this.disposed) this.warnAboutTactic(next);
    }, WHISPER_COOLDOWN_MS - (Date.now() - this.lastWhisperAt) + 50);
  }

  // ---------- model analysis ----------

  private scheduleAnalysis() {
    if (!features.llm || this.disposed) return;
    if (this.analysisCtl) {
      this.analysisQueued = true;
      return;
    }
    const ctl = new AbortController();
    this.analysisCtl = ctl;
    const started = performance.now();
    void analyzeConversation({
      protectedName: this.opts.household.protectedName,
      transcript: this.transcript,
      ruleHits: [...this.ruleTacticIds].map((id) => getTactic(id)).filter(Boolean).map((t) => ({ id: t!.id, label: t!.label, explanation: t!.explanation, weight: t!.weight, match: "" })),
      verificationNotes: this.verificationOutcome ? [`${this.verificationContactName ?? "contact"}: ${this.verificationOutcome}`] : [],
      signal: ctl.signal,
    })
      .then((a) => {
        if (a && !this.disposed) {
          bus.publish({ type: "latency", callId: this.opts.callId, metric: "analysis", ms: Math.round(performance.now() - started), at: Date.now() });
          this.applyAnalysis(a);
        }
      })
      .catch((err) => log.warn("analysis failed", err))
      .finally(() => {
        this.analysisCtl = null;
        if (this.analysisQueued && !this.disposed) {
          this.analysisQueued = false;
          this.scheduleAnalysis();
        }
      });
  }

  private applyAnalysis(a: Analysis) {
    this.analysis = a;
    this.stage = a.stage;
    this.complied ||= a.complied;
    this.resisted ||= a.resisted;
    for (const id of a.tactics) {
      const t = getTactic(id);
      if (t) this.tactics.set(t.id, { id: t.id, label: t.label, explanation: t.explanation });
    }
    this.recomputeRisk("model");
    addEvent(this.opts.callId, "analysis", { risk: a.risk, stage: a.stage, action: a.action, claim: a.claim, rationale: a.rationale });

    if (a.claim.kind !== "none" && (a.action === "verify" || this.risk >= 30)) {
      this.handleClaim({ kind: a.claim.kind, who: a.claim.who || (a.claim.kind === "family" ? `your ${a.claim.relationship || "relative"}` : "an organization"), relationship: a.claim.relationship, organization: a.claim.organization });
    }

    const escalation = a.action === "warn" || a.action === "timeout" || a.action === "end_call" || (a.action === "nudge" && this.risk >= 40);
    if (escalation && a.whisper.trim() && this.risk >= this.lastWhisperRisk + 10 && this.canWhisper("normal")) {
      if (a.action !== "nudge") this.warnings++;
      this.whisper(redact(a.whisper), "normal", `model:${a.action}`);
    }
    if ((a.action === "timeout" || a.action === "end_call") && this.opts.onAction) this.opts.onAction(a.action);
  }

  // ---------- out-of-band verification ----------

  /** Accepts a claim from any source; only the first claim per call is verified. */
  handleClaim(claim: Claim) {
    if (this.claimHandled || this.disposed) return;
    this.claimHandled = true;
    const name = this.opts.household.protectedName;
    addEvent(this.opts.callId, "claim", claim);

    if (claim.kind === "institution") {
      const ch = officialChannel(claim.organization ?? "other", this.opts.household);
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
      this.whisper(lines.institution(name, ch.orgLabel, ch.spoken), "normal", "verify-institution", true);
      return;
    }

    const contact = this.opts.verifyContact ?? findFamilyContact(claim);
    if (!contact) {
      bus.publish({ type: "notice", callId: this.opts.callId, level: "warn", text: "Add a family contact so Earshot can verify family claims live.", at: Date.now() });
      this.whisper(lines.noContactForFamily(name, claim.who), "normal", "verify-no-contact", true);
      return;
    }
    const mode = this.opts.verificationMode ?? "real";
    const simulate =
      mode === "practice" ? "practice" : mode === "dashboard" || (mode === "dashboard-if-offline" && !features.calls) ? "dashboard" : undefined;
    if (!features.calls && !simulate) {
      bus.publish({ type: "notice", callId: this.opts.callId, level: "warn", text: "Telephony isn't configured, so live verification is unavailable.", at: Date.now() });
      this.whisper(lines.noContactForFamily(name, claim.who), "normal", "verify-no-contact", true);
      return;
    }
    this.verificationContactName = contact.name;
    this.whisper(
      simulate === "practice" ? lines.verifyingFamilyPractice(name, claim.who, firstName(contact.name)) : lines.verifyingFamily(name, claim.who, firstName(contact.name)),
      "normal",
      "verify-started",
      true,
    );
    void verifyFamilyClaim({
      callId: this.opts.callId,
      contact,
      claimText: claim.who,
      protectedName: name,
      simulate,
      onResult: (v, outcome) => this.onVerificationResult(v, outcome, contact),
    }).catch((err) => log.error("verification failed to start", err));
  }

  private onVerificationResult(v: Verification, outcome: VerificationOutcome, contact: Contact) {
    if (this.disposed) return;
    this.verificationOutcome = outcome;
    const name = this.opts.household.protectedName;
    const first = firstName(contact.name);
    if (outcome === "denied") {
      this.bumpRisk(97, "rules");
      this.whisper(v.channels.includes("practice") ? lines.familyDeniedPractice(name, first) : lines.familyDenied(name, first), "critical", "verify-denied", true);
      if (this.opts.onAction) this.opts.onAction("timeout");
    } else if (outcome === "confirmed") {
      this.risk = Math.min(this.risk, 10);
      this.publishRisk("rules");
      this.whisper(lines.familyConfirmed(name, first), "normal", "verify-confirmed", true);
    } else {
      this.whisper(lines.familyUnreachable(name, first, Boolean(this.opts.household.safeWord)), "normal", "verify-unreachable", true);
    }
    this.scheduleAnalysis();
  }

  // ---------- whispering & risk ----------

  private canWhisper(urgency: Urgency): boolean {
    return urgency === "critical" || Date.now() - this.lastWhisperAt >= WHISPER_COOLDOWN_MS;
  }

  /** Speak to the protected person. Verification results bypass the cooldown: they are the point. */
  whisper(text: string, urgency: Urgency, kind: string, force = false) {
    if (this.disposed) return;
    if (!force && !this.canWhisper(urgency)) return;
    if (this.whisperedKeys.has(kind) && !kind.startsWith("model:") && kind !== "stop-disclosure") return;
    this.whisperedKeys.add(kind);
    this.lastWhisperAt = Date.now();
    this.lastWhisperRisk = this.risk;
    this.record(text, kind, urgency);
    this.opts.say(text, urgency, kind);
  }

  /** Records a guardian line that was spoken by other means (for example a streamed consultation). */
  record(text: string, kind: string, urgency: Urgency = "normal") {
    this.transcript.push({ speaker: "guardian", text });
    bus.publish({ type: "guardian", callId: this.opts.callId, kind, text, at: Date.now() });
    addEvent(this.opts.callId, "guardian", { kind, text, urgency });
  }

  get hasModelAnalysis() {
    return this.analysis !== null;
  }

  private recomputeRisk(source: "rules" | "model") {
    const rules = scoreTactics(this.ruleTacticIds);
    let next = this.analysis ? Math.max(this.analysis.risk, Math.round(rules * 0.7)) : rules;
    if (this.verificationOutcome === "denied") next = Math.max(next, 97);
    if (this.verificationOutcome === "confirmed") next = Math.min(next, 15);
    if (this.disclosureAttempts) next = Math.max(next, 80);
    this.risk = next;
    this.riskMax = Math.max(this.riskMax, next);
    this.publishRisk(source);
  }

  private bumpRisk(value: number, source: "rules" | "model") {
    this.risk = Math.max(this.risk, value);
    this.riskMax = Math.max(this.riskMax, this.risk);
    this.publishRisk(source);
  }

  private publishRisk(source: "rules" | "model") {
    bus.publish({ type: "risk", callId: this.opts.callId, risk: this.risk, stage: this.stage, tactics: [...this.tactics.values()], source, at: Date.now() });
    addEvent(this.opts.callId, "risk", { risk: this.risk, stage: this.stage, tactics: [...this.tactics.values()], source });
  }

  summaryForConsult(): string {
    const t = [...this.tactics.values()].slice(0, 3).map((x) => x.label.toLowerCase());
    if (this.verificationOutcome === "denied") return `I reached the real ${this.verificationContactName ?? "family member"}, and it isn't them calling.`;
    if (!t.length) return "So far I haven't heard anything alarming.";
    return `So far I've noticed: ${t.join(", ")}.`;
  }

  dispose() {
    this.disposed = true;
    if (this.pendingTacticTimer) clearTimeout(this.pendingTacticTimer);
    this.analysisCtl?.abort();
  }
}

const firstName = (name: string) => name.split(" ")[0] ?? name;

export function findFamilyContact(claim: Claim): Contact | null {
  const contacts = listContacts().filter((c) => c.verifier);
  if (!contacts.length) return null;
  const who = `${claim.who} ${claim.relationship ?? ""}`.toLowerCase();
  const byName = contacts.find((c) => who.includes(firstName(c.name).toLowerCase()));
  if (byName) return byName;
  const rel = (claim.relationship ?? "").toLowerCase();
  const byRelation = contacts.find((c) => rel && (c.relationship.toLowerCase().includes(rel) || rel.includes(c.relationship.toLowerCase())));
  if (byRelation) return byRelation;
  const grand = /grand/.test(who) ? contacts.find((c) => /grand/.test(c.relationship.toLowerCase())) : null;
  return grand ?? null;
}

const STAGE_ORDER = ["opening", "trust_building", "pressure", "request", "extraction", "resolved"];

/** Rough scam-script stage from rule hits, used only when no model analysis exists. */
export function ruleStage(ids: Iterable<string>): string {
  const set = new Set(ids);
  const has = (...xs: string[]) => xs.some((x) => set.has(x));
  if (has("request_ssn", "request_card", "request_code", "remote_access")) return "extraction";
  if (has("payment_gift_card", "payment_crypto", "payment_wire", "payment_cash_courier", "prize_fee", "refund_overpayment")) return "request";
  if (has("urgency", "threat_arrest", "secrecy")) return "pressure";
  if (has("family_emergency", "authority_government", "authority_bank", "authority_tech")) return "trust_building";
  return "opening";
}
