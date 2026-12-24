import { bus } from "../bus.js";
import { config, guardianNumber } from "../config.js";
import { addEvent, createCall, findContactByPhone, getCall, getHousehold, isBlocked, listContacts, updateCall, type CallerSignals } from "../db.js";
import { logger } from "../log.js";
import { addConferenceParticipant, lookupLine, removeParticipant, sendSms, setParticipantHold, twilioClient } from "../twilio/client.js";
import { conversationRelayTwiml, directDialTwiml, holdCallerInConferenceTwiml, practiceMenuTwiml, rejectTwiml, sayTwiml } from "../twilio/twiml.js";

const log = logger("live");

export interface GuardianHooks {
  onCallerHeld(held: boolean): void;
  onCallerLeft(removedByUs: boolean): void;
  close(): void;
}

interface LiveCall {
  callId: string;
  conferenceName: string;
  conferenceSid: string | null;
  callerCallSid: string;
  callerNumber: string;
  protectedCallSid: string | null;
  guardianCallSid: string | null;
  callerHeld: boolean;
  callerRemovedByUs: boolean;
  guardian: GuardianHooks | null;
  familyAlerted: boolean;
  signals: CallerSignals;
}

const calls = new Map<string, LiveCall>();
const pendingGuardianJoins: { callId: string; at: number }[] = [];

export const getLiveCall = (callId: string) => calls.get(callId) ?? null;

export function attachGuardianSession(callId: string, hooks: GuardianHooks): CallerSignals | null {
  const live = calls.get(callId);
  if (!live) return null;
  live.guardian = hooks;
  return live.signals;
}

// ---------- trust signals ----------

function attestationFrom(stirVerstat: string | undefined): CallerSignals["attestation"] {
  if (!stirVerstat) return "none";
  if (/Failed/i.test(stirVerstat)) return "failed";
  const m = stirVerstat.match(/Passed-([ABC])/i);
  return (m?.[1]?.toUpperCase() as "A" | "B" | "C" | undefined) ?? "none";
}

export async function assessCaller(from: string, stirVerstat: string | undefined): Promise<CallerSignals> {
  const notes: string[] = [];
  let preRisk = 0;
  const attestation = attestationFrom(stirVerstat);
  if (attestation === "failed") {
    preRisk += 35;
    notes.push("the caller ID failed carrier verification.");
  } else if (attestation === "none") {
    preRisk += 20;
    notes.push("the caller ID couldn't be verified by the phone network.");
  } else if (attestation === "C") {
    preRisk += 15;
    notes.push("the phone network can't vouch for this caller ID.");
  }
  const line = await lookupLine(from);
  if (line?.lineType === "nonFixedVoip") {
    preRisk += 20;
    notes.push("it's an internet phone number, which scammers often use.");
  }
  return {
    stirVerstat: stirVerstat ?? null,
    attestation,
    lineType: line?.lineType ?? null,
    carrier: line?.carrier ?? null,
    callerName: line?.callerName ?? null,
    preRisk: Math.min(60, preRisk),
    notes,
  };
}

// ---------- inbound routing ----------

/** Decides what happens to a call arriving on the Earshot number. Returns TwiML. */
export async function routeInboundCall(params: Record<string, string>): Promise<string> {
  const from = params.From ?? "";
  const to = params.To ?? "";
  const callSid = params.CallSid ?? "";

  // Our own guardian leg dialing in to attach to a conference as a coach.
  if (from === config.TWILIO_PHONE_NUMBER && to === guardianNumber()) {
    const now = Date.now();
    while (pendingGuardianJoins.length && now - pendingGuardianJoins[0]!.at > 60_000) pendingGuardianJoins.shift();
    const join = pendingGuardianJoins.shift();
    if (!join) return rejectTwiml();
    const live = calls.get(join.callId);
    if (live) live.guardianCallSid = callSid;
    return conversationRelayTwiml({ role: "guardian", params: { callId: join.callId }, partialPrompts: true });
  }

  const household = getHousehold();
  // The practice line: for judges and demos, for the protected person dialling in to practise,
  // and for anyone before the line has been set up to protect someone.
  const practice =
    config.INBOUND_MODE === "demo" || (config.INBOUND_MODE === "auto" && (!household.protectedPhone || from === household.protectedPhone));
  if (practice) return practiceMenuTwiml(from === household.protectedPhone ? household.protectedName : null);
  if (!household.protectedPhone) return sayTwiml("This Earshot line has not been set up yet. Goodbye.");

  if (isBlocked(from)) {
    const call = createCall({ mode: "live", fromNumber: from, toNumber: to, twilioSid: callSid, status: "canceled", signals: { preRisk: 100, notes: ["Blocked number"], blocked: true } });
    updateCall(call.id, { outcome: "blocked", endedAt: Date.now(), riskMax: 100 });
    bus.publish({ type: "call.ended", callId: call.id, call: getCall(call.id) });
    return rejectTwiml();
  }

  const trusted = findContactByPhone(from);
  if (trusted) {
    const call = createCall({ mode: "live", fromNumber: from, toNumber: to, twilioSid: callSid, status: "in-progress", signals: { preRisk: 0, notes: [], trustedContact: trusted.name } });
    updateCall(call.id, { outcome: "trusted" });
    bus.publish({ type: "call.started", callId: call.id, call: getCall(call.id) });
    return directDialTwiml(household.protectedPhone, from);
  }

  const signals = await assessCaller(from, params.StirVerstat);
  const call = createCall({ mode: "live", fromNumber: from, toNumber: to, twilioSid: callSid, status: "ringing", signals });
  const conferenceName = `earshot-${call.id}`;
  calls.set(call.id, {
    callId: call.id,
    conferenceName,
    conferenceSid: null,
    callerCallSid: callSid,
    callerNumber: from,
    protectedCallSid: null,
    guardianCallSid: null,
    callerHeld: false,
    callerRemovedByUs: false,
    guardian: null,
    familyAlerted: false,
    signals,
  });
  addEvent(call.id, "signals", signals);
  bus.publish({ type: "call.started", callId: call.id, call: getCall(call.id) });
  updateCall(call.id, { riskMax: signals.preRisk });

  // Ring the protected person into the conference once the caller is parked there.
  setTimeout(() => {
    addConferenceParticipant(conferenceName, {
      to: household.protectedPhone!,
      label: "protected",
      startConferenceOnEnter: true,
      endConferenceOnExit: true,
      statusPath: `/twilio/participant-status?callId=${call.id}&role=protected`,
    })
      .then((sid) => {
        const live = calls.get(call.id);
        if (live) live.protectedCallSid = sid;
      })
      .catch((err) => {
        log.error("could not ring protected person", err);
        void apologizeToCaller(call.id);
      });
  }, 300);

  return holdCallerInConferenceTwiml(conferenceName, household.announceProtection);
}

async function apologizeToCaller(callId: string) {
  const live = calls.get(callId);
  if (!live) return;
  try {
    await twilioClient().calls(live.callerCallSid).update({ twiml: sayTwiml("Sorry, they're not available right now. Please try again later.") });
  } catch (err) {
    log.warn("could not update caller leg", err);
  }
  updateCall(callId, { status: "no-answer", endedAt: Date.now(), outcome: "unanswered" });
  bus.publish({ type: "call.ended", callId, call: getCall(callId) });
  calls.delete(callId);
}

// ---------- callbacks ----------

export async function onParticipantStatus(callId: string, role: string, status: string, callSid: string) {
  const live = calls.get(callId);
  if (!live) return;
  addEvent(callId, "participant", { role, status });
  if (role === "protected") {
    if (status === "in-progress" || status === "answered") {
      live.protectedCallSid = callSid;
      updateCall(callId, { status: "in-progress" });
      bus.publish({ type: "call.updated", callId, call: getCall(callId) });
      await attachGuardian(live);
    } else if (["no-answer", "busy", "failed", "canceled"].includes(status) && !live.guardian) {
      await apologizeToCaller(callId);
    }
  }
}

async function attachGuardian(live: LiveCall) {
  const target = guardianNumber();
  if (!target || !live.protectedCallSid) return;
  pendingGuardianJoins.push({ callId: live.callId, at: Date.now() });
  try {
    await addConferenceParticipant(live.conferenceName, {
      to: target,
      label: "guardian",
      coachCallSid: live.protectedCallSid,
      startConferenceOnEnter: false,
      endConferenceOnExit: false,
      statusPath: `/twilio/participant-status?callId=${live.callId}&role=guardian`,
    });
  } catch (err) {
    log.error("could not attach guardian coach leg", err);
    bus.publish({ type: "notice", callId: live.callId, level: "error", text: "The guardian could not join this call.", at: Date.now() });
  }
}

export function onConferenceEvent(params: Record<string, string>) {
  const name = params.FriendlyName ?? "";
  const callId = name.startsWith("earshot-") ? name.slice("earshot-".length) : null;
  const live = callId ? calls.get(callId) : null;
  if (!live) return;
  if (params.ConferenceSid) live.conferenceSid = params.ConferenceSid;
  const event = params.StatusCallbackEvent;
  if (event === "participant-leave" && params.CallSid === live.callerCallSid) {
    live.guardian?.onCallerLeft(live.callerRemovedByUs);
    // Give the guardian a moment to reassure, then close the conference.
    setTimeout(() => void endConference(live.callId), 9000);
  }
  if (event === "conference-end") {
    live.guardian?.close();
    if (!live.guardian) {
      updateCall(live.callId, { status: "completed", endedAt: Date.now() });
      bus.publish({ type: "call.ended", callId: live.callId, call: getCall(live.callId) });
    }
    calls.delete(live.callId);
  }
}

// ---------- actions (guardian or family dashboard) ----------

export async function holdCaller(callId: string, hold: boolean): Promise<boolean> {
  const live = calls.get(callId);
  if (!live?.conferenceSid || live.callerHeld === hold) return false;
  await setParticipantHold(live.conferenceSid, live.callerCallSid, hold);
  live.callerHeld = hold;
  addEvent(callId, hold ? "caller.held" : "caller.resumed", {});
  live.guardian?.onCallerHeld(hold);
  return true;
}

export async function dropCaller(callId: string): Promise<boolean> {
  const live = calls.get(callId);
  if (!live?.conferenceSid) return false;
  live.callerRemovedByUs = true;
  await removeParticipant(live.conferenceSid, live.callerCallSid);
  addEvent(callId, "caller.removed", {});
  return true;
}

export async function endConference(callId: string) {
  const live = calls.get(callId);
  if (!live?.conferenceSid) return;
  try {
    await twilioClient().conferences(live.conferenceSid).update({ status: "completed" });
  } catch (err) {
    log.warn("could not end conference", err);
  }
}

export async function alertFamily(callId: string, reason: string) {
  const live = calls.get(callId);
  if (!live || live.familyAlerted) return;
  live.familyAlerted = true;
  const household = getHousehold();
  const recipients = listContacts().filter((c) => c.notify);
  const link = config.PUBLIC_BASE_URL ? ` Live view: ${new URL(`/app/calls/${callId}`, config.PUBLIC_BASE_URL)}` : "";
  await Promise.all(recipients.map((c) => sendSms(c.phone, `Earshot alert: ${household.protectedName} is on a call that looks like a scam (${reason}). The guardian is with them.${link}`)));
  addEvent(callId, "family.alerted", { recipients: recipients.map((c) => c.name), reason });
  bus.publish({ type: "notice", callId, level: "warn", text: `Family alerted by text: ${recipients.map((c) => c.name).join(", ") || "no contacts set to notify"}`, at: Date.now() });
}
