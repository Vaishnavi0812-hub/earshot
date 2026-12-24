import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { bus } from "../bus.js";
import { createCall, getContact, getHousehold, getVerification } from "../db.js";
import { resolveVerification } from "../guardian/verification.js";
import { logger } from "../log.js";
import { SimulatorTransport } from "../relay/server.js";
import { getScenario } from "../scenarios.js";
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

export async function registerSockets(app: FastifyInstance) {
  /** Dashboard live feed of every call event (already redacted). */
  app.get("/ws/live", { websocket: true }, (socket, req) => {
    if (!isAuthenticated(req)) {
      socket.close(4401, "unauthorized");
      return;
    }
    socket.send(JSON.stringify({ type: "hello", at: Date.now() }));
    const unsubscribe = bus.subscribe((event) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
    });
    const ping = setInterval(() => socket.readyState === socket.OPEN && socket.ping(), 25_000);
    socket.on("close", () => {
      unsubscribe();
      clearInterval(ping);
    });
  });

  /**
   * Text simulator: runs the exact same drill session as a phone call, with the browser
   * standing in for Twilio Conversation Relay. No phone call is placed.
   */
  app.get("/ws/sim", { websocket: true }, (socket, req) => {
    if (!isAuthenticated(req)) {
      socket.close(4401, "unauthorized");
      return;
    }
    let session: DrillSession | null = null;
    let callId: string | null = null;
    let transport: SimulatorTransport | null = null;

    socket.on("message", (data) => {
      const parsed = SimMessage.safeParse(safeJson(data.toString()));
      if (!parsed.success) return;
      const msg = parsed.data;
      if (msg.type === "start") {
        if (session) return;
        if (!simLimiter(req.ip)) {
          socket.send(JSON.stringify({ type: "error", error: "Too many simulations. Try again in a few minutes." }));
          return;
        }
        const scenario = getScenario(msg.scenarioId);
        if (!scenario) {
          socket.send(JSON.stringify({ type: "error", error: "Unknown scenario" }));
          return;
        }
        const call = createCall({ mode: "sim", scenarioId: scenario.id, status: "in-progress" });
        transport = new SimulatorTransport(socket);
        session = new DrillSession({
          callId: call.id,
          scenario,
          household: getHousehold(),
          verifyContact: msg.verifyContactId ? getContact(msg.verifyContactId) : null,
          transport,
          phone: null,
          greetingSpoken: false,
          simulateVerification: true,
        });
        callId = call.id;
        socket.send(JSON.stringify({ type: "started", callId: call.id }));
        bus.publish({ type: "call.started", callId: call.id, call });
        session.start();
        return;
      }
      if (!session) return;
      if (msg.type === "say") session.handle({ type: "prompt", voicePrompt: msg.text, last: msg.final, lang: "en-US" });
      else if (msg.type === "dtmf") session.handle({ type: "dtmf", digit: msg.digit });
      else if (msg.type === "interrupt") session.handle({ type: "interrupt", utteranceUntilInterrupt: msg.heard, durationUntilInterruptMs: 0 });
      else if (msg.type === "verify") {
        // Only simulator checks that belong to this session can be answered here.
        const v = getVerification(msg.verificationId);
        if (v && v.callId === callId && v.channels.includes("simulator")) {
          const contact = v.contactName?.split(" ")[0] ?? "the contact";
          resolveVerification(v.id, msg.answer, msg.answer === "confirmed" ? `${contact} confirmed it's them (answered in the simulator)` : `${contact} said it isn't them (answered in the simulator)`);
        }
      } else if (msg.type === "hangup") {
        session.close();
        transport?.close();
      }
    });

    socket.on("close", () => {
      session?.close();
      log.debug("simulator closed");
    });
  });
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
