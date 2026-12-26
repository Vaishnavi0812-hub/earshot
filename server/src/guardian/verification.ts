import { bus } from "../bus.js";
import { config, features } from "../config.js";
import { addEvent, createVerification, getVerification, updateVerification, type Contact, type Verification, type VerificationStatus } from "../db.js";
import { logger } from "../log.js";
import { hangUp, placeCall, sendSms } from "../twilio/client.js";
import { conversationRelayTwiml } from "../twilio/twiml.js";

const log = logger("verify");

export type VerificationOutcome = "confirmed" | "denied" | "unreachable";

interface Pending {
  verificationId: string;
  callId: string;
  contact: Contact;
  protectedName: string;
  callSid: string | null;
  timer: NodeJS.Timeout;
  timing: Timing;
  onResult: (v: Verification, outcome: VerificationOutcome) => void;
}

const pending = new Map<string, Pending>();
const PRACTICE_ANSWER_MS = 6000;

const firstName = (name: string) => name.split(" ")[0] ?? name;

/** live: the claimed caller is on the line now. recent: the call already ended and the person asked Earshot about it. */
export type Timing = "live" | "recent";

export function verifierGreeting(contactName: string, protectedName: string, timing: Timing = "live"): string {
  return timing === "recent"
    ? `Hi ${firstName(contactName)}, this is Earshot, the call guardian for ${protectedName}. ${protectedName} just had a phone call from someone who said they were you. Was that you? Please say yes or no, or press 1 for yes, 2 for no.`
    : `Hi ${firstName(contactName)}, this is Earshot, the call guardian for ${protectedName}. Someone saying they're you is on the phone with ${protectedName} right now. Is that you? Please say yes or no, or press 1 for yes, 2 for no.`;
}

/** The repeat question when an answer was unclear. */
export function verifierRepeat(protectedName: string, timing: Timing): string {
  return timing === "recent"
    ? `Sorry, was that a yes or a no? Did you just call ${protectedName}? You can also press 1 for yes, 2 for no.`
    : `Sorry, was that a yes or a no? Are you on the phone with ${protectedName} right now? You can also press 1 for yes, 2 for no.`;
}

function publish(v: Verification) {
  bus.publish({ type: "verification", callId: v.callId, verification: v });
}

/**
 * Starts out-of-band verification of a family identity claim. The claimed person is
 * reached on the number the family saved, never on anything the caller provided, by a
 * voice call and an SMS in parallel. The first answer wins.
 */
export async function verifyFamilyClaim(opts: {
  callId: string;
  contact: Contact;
  claimText: string;
  protectedName: string;
  /**
   * dashboard: place no call or text; the dashboard user answers for the contact.
   * practice: place no call or text; a stand-in answers "not me" after a short pause (phone demo line).
   */
  simulate?: "dashboard" | "practice";
  timing?: Timing;
  onResult: (v: Verification, outcome: VerificationOutcome) => void;
}): Promise<Verification> {
  const channels: string[] = [];
  let v = createVerification({
    callId: opts.callId,
    claimKind: "family",
    claimText: opts.claimText,
    contactId: opts.contact.id,
    contactName: opts.contact.name,
    officialNumber: null,
    channels,
    status: "pending",
  });
  addEvent(opts.callId, "verification.started", { verificationId: v.id, contact: opts.contact.name, claim: opts.claimText });

  const timer = setTimeout(() => resolveVerification(v.id, "unreachable", "No answer by voice or text in time"), config.VERIFICATION_TIMEOUT_SECONDS * 1000);
  timer.unref();
  const entry: Pending = { verificationId: v.id, callId: opts.callId, contact: opts.contact, protectedName: opts.protectedName, callSid: null, timer, timing: opts.timing ?? "live", onResult: opts.onResult };
  pending.set(v.id, entry);

  if (opts.simulate === "dashboard") {
    v = updateVerification(v.id, {
      status: "ringing",
      channels: ["simulator"],
      detail: `Simulator: no call or text was sent. Answer for ${firstName(opts.contact.name)} from the dashboard.`,
    })!;
    publish(v);
    return v;
  }
  if (opts.simulate === "practice") {
    v = updateVerification(v.id, {
      status: "ringing",
      channels: ["practice"],
      detail: "Practice line: a stand-in answers for the contact. No real person was called.",
    })!;
    publish(v);
    const id = v.id;
    setTimeout(() => resolveVerification(id, "denied", "Practice stand-in: not them"), PRACTICE_ANSWER_MS).unref();
    return v;
  }

  if (!features.calls) {
    clearTimeout(timer);
    pending.delete(v.id);
    v = updateVerification(v.id, { status: "failed", detail: "Telephony is not configured, so Earshot could not reach the contact.", resolvedAt: Date.now() })!;
    publish(v);
    opts.onResult(v, "unreachable");
    return v;
  }

  const [callResult, smsResult] = await Promise.allSettled([
    placeCall({
      to: opts.contact.phone,
      twiml: conversationRelayTwiml({
        role: "verifier",
        params: { verificationId: v.id, callId: opts.callId },
        welcomeGreeting: verifierGreeting(opts.contact.name, opts.protectedName, entry.timing),
        greetingVoice: "guardian",
        dtmf: true,
        hints: "yes,no,it's me,not me",
      }),
      statusPath: `/twilio/verification-status?verificationId=${v.id}`,
      machineDetection: true,
      timeoutSeconds: 25,
    }),
    sendSms(
      opts.contact.phone,
      entry.timing === "recent"
        ? `Earshot: ${opts.protectedName} just had a call from someone saying they were you. Was it you? Reply YES or NO.`
        : `Earshot: someone claiming to be you is on a call with ${opts.protectedName} right now. Is it you? Reply YES or NO.`,
    ),
  ]);

  if (callResult.status === "fulfilled") {
    entry.callSid = callResult.value;
    channels.push("voice");
  } else log.warn("verification call failed", callResult.reason);
  if (smsResult.status === "fulfilled" && smsResult.value) channels.push("sms");

  if (!channels.length) {
    resolveVerification(v.id, "unreachable", "Could not place a call or send a text to the contact");
    return getVerification(v.id)!;
  }
  v = updateVerification(v.id, { status: "dialing", channels, twilioSid: entry.callSid })!;
  publish(v);
  return v;
}

export function resolveVerification(verificationId: string, outcome: VerificationOutcome, detail: string) {
  const entry = pending.get(verificationId);
  if (!entry) return; // already resolved: first answer wins
  pending.delete(verificationId);
  clearTimeout(entry.timer);
  const v = updateVerification(verificationId, { status: outcome, detail, resolvedAt: Date.now() });
  if (!v) return;
  addEvent(v.callId, "verification.resolved", { verificationId, outcome, detail });
  publish(v);
  log.info(`verification ${verificationId} -> ${outcome}`);
  entry.onResult(v, outcome);
}

/** Called when the verifier's voice session finishes, so a resolved call does not linger. */
export function releaseVerificationCall(verificationId: string) {
  const v = getVerification(verificationId);
  if (v?.twilioSid && v.status !== "pending" && v.status !== "dialing" && v.status !== "ringing" && v.status !== "in-progress") void hangUp(v.twilioSid);
}

export function updateVerificationProgress(verificationId: string, status: VerificationStatus, detail?: string) {
  if (!pending.has(verificationId)) return;
  const v = updateVerification(verificationId, { status, ...(detail ? { detail } : {}) });
  if (v) publish(v);
}

/** Inbound SMS from a contact. Returns true when it answered a pending verification. */
export function handleVerificationSms(from: string, body: string): boolean {
  const entry = [...pending.values()].find((p) => p.contact.phone === from);
  if (!entry) return false;
  const answer = classifyAnswer(body);
  if (answer === "unclear") {
    void sendSms(from, "Earshot: sorry, please reply YES if you are on the call, or NO if you are not.");
    return true;
  }
  resolveVerification(entry.verificationId, answer === "yes" ? "confirmed" : "denied", `${entry.contact.name} replied by text`);
  if (entry.callSid) void hangUp(entry.callSid);
  return true;
}

export function getPendingVerification(verificationId: string) {
  return pending.get(verificationId) ?? null;
}

/** Interprets a yes/no answer. Negations are checked first so "no, it's not me" is a no. */
export function classifyAnswer(text: string): "yes" | "no" | "unclear" {
  const t = text.toLowerCase().trim();
  if (/^\s*2\s*$/.test(t)) return "no";
  if (/^\s*1\s*$/.test(t)) return "yes";
  if (/\b(no|nope|nah|not me|it'?s not|i'?m not|that'?s not|wasn'?t me|isn'?t me|never)\b/.test(t)) return "no";
  if (/\b(yes|yeah|yep|yup|ya|it'?s me|that'?s me|i am|correct|that'?s right|sure is|of course)\b/.test(t)) return "yes";
  return "unclear";
}
