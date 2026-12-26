import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import twilio from "twilio";
import { bus } from "../bus.js";
import { config, publicHttpUrl } from "../config.js";
import { addEvent, createCall, getCall, getHousehold, updateCall, type CallStatus } from "../db.js";
import { lines } from "../guardian/lines.js";
import { getScenario, PRACTICE_MENU } from "../scenarios.js";
import { handleVerificationSms, updateVerificationProgress } from "../guardian/verification.js";
import { onConferenceEvent, onParticipantStatus, routeInboundCall } from "../live/protection.js";
import { logger } from "../log.js";
import { closeRelaySession } from "../relay/server.js";
import { hangUp } from "./client.js";
import { conversationRelayTwiml, emptyTwiml, holdMusicTwiml } from "./twiml.js";

const log = logger("webhooks");

type Params = Record<string, string>;

function verifyTwilio(req: FastifyRequest, reply: FastifyReply, done: () => void) {
  if (config.TWILIO_SKIP_SIGNATURE) return done();
  const signature = req.headers["x-twilio-signature"];
  const ok =
    typeof signature === "string" &&
    Boolean(config.TWILIO_AUTH_TOKEN) &&
    twilio.validateRequest(config.TWILIO_AUTH_TOKEN!, signature, publicHttpUrl(req.url), (req.body as Params) ?? {});
  if (!ok) {
    log.warn(`rejected unsigned webhook ${req.url}`);
    void reply.code(403).send("invalid signature");
    return;
  }
  done();
}

const xml = (reply: FastifyReply, body: string) => reply.type("text/xml").send(body);

const TERMINAL: CallStatus[] = ["completed", "failed", "no-answer", "busy", "canceled"];

export async function registerTwilioRoutes(app: FastifyInstance) {
  app.register(async (scope) => {
    scope.addHook("preHandler", verifyTwilio);

    scope.post("/twilio/voice/inbound", async (req, reply) => xml(reply, await routeInboundCall(req.body as Params)));

    scope.post("/twilio/voice/hold-music", async (_req, reply) => xml(reply, holdMusicTwiml()));

    // Keypad choice on the phone practice line: run the drill on this very call.
    scope.post("/twilio/voice/practice-choice", async (req, reply) => {
      const p = req.body as Params;
      const q = req.query as Record<string, string | undefined>;
      const digit = p.Digits || q.default || "1";
      if (digit === "6") {
        // The second-opinion line: describe a worrying call and get a check.
        const household = getHousehold();
        const own = Boolean(household.protectedPhone && p.From === household.protectedPhone);
        const call = createCall({ mode: "advice", fromNumber: p.To ?? null, toNumber: p.From ?? null, twilioSid: p.CallSid ?? null, status: "in-progress" });
        addEvent(call.id, "practice-line", { digit });
        bus.publish({ type: "call.started", callId: call.id, call });
        return xml(
          reply,
          conversationRelayTwiml({
            role: "advice",
            params: { callId: call.id, ownPhone: own ? "1" : "0" },
            welcomeGreeting: lines.adviceGreeting(own ? household.protectedName : null),
            greetingVoice: "guardian",
            dtmf: true,
            hints: "gift card,grandson,granddaughter,social security,IRS,Medicare,bank,bail,lawyer,wire transfer",
          }),
        );
      }
      const scenario = getScenario(PRACTICE_MENU[digit] ?? PRACTICE_MENU["1"]!)!;
      const household = getHousehold();
      const call = createCall({ mode: "drill", scenarioId: scenario.id, fromNumber: p.To ?? null, toNumber: p.From ?? null, twilioSid: p.CallSid ?? null, status: "in-progress" });
      addEvent(call.id, "practice-line", { digit });
      bus.publish({ type: "call.started", callId: call.id, call });
      return xml(
        reply,
        conversationRelayTwiml({
          role: "drill",
          params: { callId: call.id, scenarioId: scenario.id, practiceLine: "1" },
          welcomeGreeting: lines.drillIntro(household.protectedName),
          greetingVoice: "guardian",
          partialPrompts: true,
          dtmf: true,
          hints: "guardian,earshot,gift card,social security",
        }),
      );
    });

    // <Connect action>: the Conversation Relay session ended. Returning empty TwiML hangs up.
    scope.post("/twilio/voice/relay-ended", async (req, reply) => {
      const p = req.body as Params;
      if (p.CallSid) closeRelaySession(p.CallSid);
      return xml(reply, emptyTwiml());
    });

    // Status of a practice call placed from the dashboard.
    scope.post("/twilio/call-status", async (req, reply) => {
      const p = req.body as Params;
      const callId = (req.query as Params).callId;
      const call = callId ? getCall(callId) : null;
      if (call) {
        const status = (p.CallStatus ?? "") as CallStatus;
        addEvent(call.id, "call.status", { status, answeredBy: p.AnsweredBy ?? null, duration: p.CallDuration ?? null });
        if (TERMINAL.includes(status)) {
          if (p.CallSid) closeRelaySession(p.CallSid);
          const fresh = getCall(call.id)!;
          if (fresh.status !== "completed" || status !== "completed") {
            const notAnswered = status !== "completed" && fresh.status !== "in-progress";
            updateCall(call.id, {
              status: notAnswered ? status : fresh.status,
              endedAt: fresh.endedAt ?? Date.now(),
              ...(notAnswered ? { outcome: status } : {}),
            });
            bus.publish({ type: notAnswered ? "call.ended" : "call.updated", callId: call.id, call: getCall(call.id) });
          }
        } else if (status === "ringing" || status === "in-progress") {
          if (getCall(call.id)!.status !== "completed") updateCall(call.id, { status });
          bus.publish({ type: "call.updated", callId: call.id, call: getCall(call.id) });
        }
      }
      return xml(reply, emptyTwiml());
    });

    // Status and answering-machine detection for out-of-band verification calls.
    scope.post("/twilio/verification-status", async (req, reply) => {
      const p = req.body as Params;
      const id = (req.query as Params).verificationId;
      if (id) {
        if (p.AnsweredBy && /^machine|fax/.test(p.AnsweredBy)) {
          if (p.CallSid) void hangUp(p.CallSid);
          updateVerificationProgress(id, "dialing", "Reached voicemail; waiting for a text reply");
        } else if (p.CallStatus === "ringing") updateVerificationProgress(id, "ringing");
        else if (["no-answer", "busy", "failed", "canceled"].includes(p.CallStatus ?? "")) {
          updateVerificationProgress(id, "dialing", "Call not answered; waiting for a text reply");
        }
      }
      return xml(reply, emptyTwiml());
    });

    scope.post("/twilio/participant-status", async (req, reply) => {
      const p = req.body as Params;
      const q = req.query as Params;
      if (q.callId && q.role) await onParticipantStatus(q.callId, q.role, p.CallStatus ?? p.StatusCallbackEvent ?? "", p.CallSid ?? "");
      return xml(reply, emptyTwiml());
    });

    scope.post("/twilio/conference-status", async (req, reply) => {
      onConferenceEvent(req.body as Params);
      return xml(reply, emptyTwiml());
    });

    // Inbound SMS: answers to out-of-band verification texts.
    scope.post("/twilio/sms", async (req, reply) => {
      const p = req.body as Params;
      const handled = handleVerificationSms(p.From ?? "", p.Body ?? "");
      const response = new twilio.twiml.MessagingResponse();
      if (!handled) response.message("This is Earshot, a call-protection service. Replies here aren't monitored.");
      return xml(reply, response.toString());
    });
  });
}
