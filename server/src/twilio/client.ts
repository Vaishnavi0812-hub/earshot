import twilio from "twilio";
import { config, features, isAllowedDestination, publicHttpUrl } from "../config.js";
import { logger } from "../log.js";

const log = logger("twilio");

type TwilioClient = ReturnType<typeof twilio>;
let client: TwilioClient | null = null;

export class TwilioNotConfigured extends Error {
  constructor(what = "Twilio") {
    super(`${what} is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER and PUBLIC_BASE_URL.`);
  }
}

export function twilioClient(): TwilioClient {
  if (!features.twilio) throw new TwilioNotConfigured();
  if (!client) {
    client =
      config.TWILIO_API_KEY_SID && config.TWILIO_API_KEY_SECRET
        ? twilio(config.TWILIO_API_KEY_SID, config.TWILIO_API_KEY_SECRET, { accountSid: config.TWILIO_ACCOUNT_SID })
        : twilio(config.TWILIO_ACCOUNT_SID, config.TWILIO_AUTH_TOKEN);
  }
  return client;
}

export function assertCallable(to: string) {
  if (!features.calls) throw new TwilioNotConfigured("Outbound calling");
  if (!/^\+[1-9]\d{6,14}$/.test(to)) throw new Error("Phone numbers must be in E.164 format, e.g. +14155550123");
  if (!isAllowedDestination(to)) throw new Error(`Calls to ${to.slice(0, 3)}… are not enabled. Adjust ALLOWED_COUNTRY_PREFIXES.`);
}

export async function placeCall(opts: {
  to: string;
  twiml: string;
  statusPath: string;
  machineDetection?: boolean;
  amdPath?: string;
  timeoutSeconds?: number;
}): Promise<string> {
  assertCallable(opts.to);
  const call = await twilioClient().calls.create({
    to: opts.to,
    from: config.TWILIO_PHONE_NUMBER!,
    twiml: opts.twiml,
    timeout: opts.timeoutSeconds ?? 30,
    statusCallback: publicHttpUrl(opts.statusPath),
    statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
    statusCallbackMethod: "POST",
    ...(opts.machineDetection
      ? { machineDetection: "Enable", asyncAmd: "true", asyncAmdStatusCallback: publicHttpUrl(opts.amdPath ?? opts.statusPath), asyncAmdStatusCallbackMethod: "POST" }
      : {}),
  });
  log.info(`placed call ${call.sid}`);
  return call.sid;
}

export async function hangUp(callSid: string) {
  try {
    await twilioClient().calls(callSid).update({ status: "completed" });
  } catch (err) {
    log.warn(`hang up ${callSid} failed`, err);
  }
}

export async function sendSms(to: string, body: string): Promise<string | null> {
  if (!features.twilio) return null;
  try {
    const msg = await twilioClient().messages.create({ to, from: config.TWILIO_PHONE_NUMBER!, body });
    return msg.sid;
  } catch (err) {
    log.warn("sms failed", err);
    return null;
  }
}

export interface LineInfo {
  lineType: string | null;
  carrier: string | null;
  callerName: string | null;
}

/** Lookup v2 line type intelligence + caller name. Bounded by a short timeout so it never delays answering. */
export async function lookupLine(phone: string, timeoutMs = 1500): Promise<LineInfo | null> {
  if (!features.twilio || !config.TWILIO_LOOKUP_ENABLED) return null;
  const work = twilioClient()
    .lookups.v2.phoneNumbers(phone)
    .fetch({ fields: "line_type_intelligence,caller_name" })
    .then((r) => {
      const lti = r.lineTypeIntelligence as { type?: string; carrier_name?: string } | null;
      const cn = r.callerName as { caller_name?: string } | null;
      return { lineType: lti?.type ?? null, carrier: lti?.carrier_name ?? null, callerName: cn?.caller_name ?? null };
    })
    .catch((err) => {
      log.warn("lookup failed", err);
      return null;
    });
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
  return Promise.race([work, timeout]);
}

export async function startVerification(phone: string): Promise<void> {
  if (!features.verify) throw new TwilioNotConfigured("Twilio Verify");
  await twilioClient().verify.v2.services(config.TWILIO_VERIFY_SERVICE_SID!).verifications.create({ to: phone, channel: "sms" });
}

export async function checkVerification(phone: string, code: string): Promise<boolean> {
  if (!features.verify) throw new TwilioNotConfigured("Twilio Verify");
  const res = await twilioClient().verify.v2.services(config.TWILIO_VERIFY_SERVICE_SID!).verificationChecks.create({ to: phone, code });
  return res.status === "approved";
}

// ---------- conferences ----------

export async function addConferenceParticipant(conferenceName: string, opts: {
  to: string;
  label: string;
  coachCallSid?: string;
  startConferenceOnEnter?: boolean;
  endConferenceOnExit?: boolean;
  statusPath: string;
}): Promise<string> {
  const participant = await twilioClient()
    .conferences(conferenceName)
    .participants.create({
      from: config.TWILIO_PHONE_NUMBER!,
      to: opts.to,
      label: opts.label,
      beep: "false",
      earlyMedia: true,
      startConferenceOnEnter: opts.startConferenceOnEnter ?? true,
      endConferenceOnExit: opts.endConferenceOnExit ?? false,
      ...(opts.coachCallSid ? { coaching: true, callSidToCoach: opts.coachCallSid } : {}),
      statusCallback: publicHttpUrl(opts.statusPath),
      statusCallbackEvent: ["ringing", "answered", "completed"],
    });
  return participant.callSid;
}

export async function setParticipantHold(conferenceSid: string, callSid: string, hold: boolean) {
  await twilioClient()
    .conferences(conferenceSid)
    .participants(callSid)
    .update(hold ? { hold: true, holdUrl: publicHttpUrl("/twilio/voice/hold-music"), holdMethod: "POST" } : { hold: false });
}

export async function removeParticipant(conferenceSid: string, callSid: string) {
  await twilioClient().conferences(conferenceSid).participants(callSid).remove();
}
