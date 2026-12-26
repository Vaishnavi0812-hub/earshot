import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import { z } from "zod";
import { bus, type LiveEvent } from "../bus.js";
import { config, features } from "../config.js";
import { createCall, getContact, getHousehold, getVerification, type Contact, type Household } from "../db.js";
import { resolveVerification } from "../guardian/verification.js";
import { logger } from "../log.js";
import { SimulatorTransport } from "../relay/server.js";
import { getScenario, SECOND_OPINION_ID, STAND_IN_CONTACT } from "../scenarios.js";
import { AdviceSession } from "../sessions/advice.js";
import { DrillSession } from "../sessions/drill.js";
import { isAuthenticated, rateLimiter } from "./auth.js";

const log = logger("sockets");

const SimMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start"), scenarioId: z.string(), verifyContactId: z.string().nullable().optional() }),
  z.object({ type: z.literal("say"), text: z.string().max(1000), final: z.boolean().default(true) }),
  z.object({ type: z.literal("dtmf"), digit: z.string().regex(/^[0-9*#]$/) }),
  z.object({ type: z.literal("interrupt"), heard: z.string().max(1000) }),
  z.object({ type: z.literal("hangup") }),
  z.object({ type: z.literal("verify"), verificationId: z.string(), answer: z.enum(["confirmed", "denied"]) }),
]);

const simLimiter = rateLimiter(30, 10 * 60_000);
const demoIpLimiter = rateLimiter(6, 60 * 60_000);
const demoGlobalLimiter = rateLimiter(config.PUBLIC_DEMO_PER_HOUR, 60 * 60_000);
/** Most messages one simulator session may send, so a socket can't be used as a model proxy. */
const MAX_MESSAGES = 120;
const DEMO_MAX_SECONDS = 240;

/** Calls from the public demo. Their events never reach the family's live feed. */
const demoCalls = new Set<string>();

/** Stand-ins for the public demo, which must never see or reach the real household. */
const DEMO_HOUSEHOLD: Household = {
  protectedName: "Margaret",
  protectedPhone: null,
  safeWord: null,
  bankName: null,
  bankPhone: null,
  announceProtection: true,
};
const DEMO_CONTACT: Contact = STAND_IN_CONTACT;

export async function registerSockets(app: FastifyInstance) {
  /** Dashboard live feed of every household call event (already redacted). */
  app.get("/ws/live", { websocket: true }, (socket, req) => {
    if (!isAuthenticated(req)) {
      socket.close(4401, "unauthorized");
      return;
    }
    socket.send(JSON.stringify({ type: "hello", at: Date.now() }));
    const unsubscribe = bus.subscribe((event) => {
      if ("callId" in event && event.callId && demoCalls.has(event.callId)) return;
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
    });
    const ping = setInterval(() => socket.readyState === socket.OPEN && socket.ping(), 25_000);
    socket.on("close", () => {
      unsubscribe();
      clearInterval(ping);
    });
  });

  /**
   * Simulator for the family: runs the exact drill session a phone call runs, with the
   * browser standing in for Twilio Conversation Relay. No practice call is placed.
   */
  app.get("/ws/sim", { websocket: true }, (socket, req) => {
    if (!isAuthenticated(req)) {
      socket.close(4401, "unauthorized");
      return;
    }
    runSimulator(socket, req, { demo: false });
  });

  /** Public try-it simulator: no sign-in, a fictional household, simulated checks only. */
  app.get("/ws/demo", { websocket: true }, (socket, req) => {
    if (!config.PUBLIC_DEMO) {
      socket.close(4403, "demo disabled");
      return;
    }
    runSimulator(socket, req, { demo: true });
  });
}

function runSimulator(socket: WebSocket, req: FastifyRequest, opts: { demo: boolean }) {
  let session: DrillSession | AdviceSession | null = null;
  let transport: SimulatorTransport | null = null;
  let callId: string | null = null;
  let unsubscribe: (() => void) | null = null;
  let messages = 0;
  const send = (m: unknown) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
  };

  socket.on("message", (data) => {
    const parsed = SimMessage.safeParse(safeJson(data.toString()));
    if (!parsed.success) return;
    const msg = parsed.data;
    if (++messages > MAX_MESSAGES) {
      if (messages === MAX_MESSAGES + 1) send({ type: "error", error: "This session has reached its limit. Start a new one." });
      session?.close();
      transport?.close();
      return;
    }

    if (msg.type === "start") {
      if (session) return;
      const allowed = opts.demo ? demoIpLimiter(req.ip) && demoGlobalLimiter("all") : simLimiter(req.ip);
      if (!allowed) {
        send({ type: "error", error: opts.demo ? "The public demo is busy right now. Please try again a little later." : "Too many simulations. Try again in a few minutes." });
        return;
      }
      if (msg.scenarioId === SECOND_OPINION_ID) {
        const household = opts.demo ? DEMO_HOUSEHOLD : getHousehold();
        const call = createCall({ mode: opts.demo ? "demo" : "sim", scenarioId: SECOND_OPINION_ID, status: "in-progress" });
        callId = call.id;
        if (opts.demo) demoCalls.add(call.id);
        unsubscribe = bus.subscribe((event: LiveEvent) => {
          if ("callId" in event && event.callId === call.id) send({ type: "event", event });
        });
        transport = new SimulatorTransport(socket);
        session = new AdviceSession({
          callId: call.id,
          household,
          transport,
          addressName: household.protectedName,
          // The family's simulator may reach real contacts when telephony is set up; the public demo never does.
          verificationMode: !opts.demo && features.calls ? "real" : "dashboard",
          useSavedContacts: !opts.demo,
          phone: null,
          greetingSpoken: false,
          maxSeconds: opts.demo ? DEMO_MAX_SECONDS : undefined,
        });
        send({ type: "started", callId: call.id, protectedName: household.protectedName, contactName: null });
        bus.publish({ type: "call.started", callId: call.id, call });
        session.start();
        return;
      }
      const scenario = getScenario(msg.scenarioId);
      if (!scenario) {
        send({ type: "error", error: "Unknown scenario" });
        return;
      }
      const household = opts.demo ? DEMO_HOUSEHOLD : getHousehold();
      const verifyContact = opts.demo ? (scenario.claim.kind === "family" ? DEMO_CONTACT : null) : msg.verifyContactId ? getContact(msg.verifyContactId) : null;
      const call = createCall({ mode: opts.demo ? "demo" : "sim", scenarioId: scenario.id, status: "in-progress" });
      callId = call.id;
      if (opts.demo) demoCalls.add(call.id);

      // Stream this call's own events to the browser, so the simulator needs no other feed.
      unsubscribe = bus.subscribe((event: LiveEvent) => {
        if ("callId" in event && event.callId === call.id) send({ type: "event", event });
      });

      transport = new SimulatorTransport(socket);
      session = new DrillSession({
        callId: call.id,
        scenario,
        household,
        verifyContact,
        transport,
        phone: null,
        greetingSpoken: false,
        verificationMode: opts.demo ? "dashboard" : "dashboard-if-offline",
        maxSeconds: opts.demo ? DEMO_MAX_SECONDS : undefined,
      });
      send({ type: "started", callId: call.id, protectedName: household.protectedName, contactName: verifyContact?.name ?? null });
      bus.publish({ type: "call.started", callId: call.id, call });
      session.start();
      return;
    }

    if (!session) return;
    if (msg.type === "say") session.handle({ type: "prompt", voicePrompt: msg.text, last: msg.final, lang: "en-US" });
    else if (msg.type === "dtmf") session.handle({ type: "dtmf", digit: msg.digit });
    else if (msg.type === "interrupt") session.handle({ type: "interrupt", utteranceUntilInterrupt: msg.heard, durationUntilInterruptMs: 0 });
    else if (msg.type === "verify") {
      // Only simulated checks that belong to this session can be answered here.
      const v = getVerification(msg.verificationId);
      if (v && v.callId === callId && v.channels.includes("simulator")) {
        const contact = v.contactName?.split(" ")[0] ?? "the contact";
        resolveVerification(
          v.id,
          msg.answer,
          msg.answer === "confirmed" ? `${contact} confirmed it's them (answered in the simulator)` : `${contact} said it isn't them (answered in the simulator)`,
        );
      }
    } else if (msg.type === "hangup") {
      // The socket stays open so the debrief, written after hang-up, still arrives.
      session.close();
      transport?.close();
    }
  });

  socket.on("close", () => {
    session?.close();
    unsubscribe?.();
    log.debug(`${opts.demo ? "demo" : "simulator"} socket closed`);
  });
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
