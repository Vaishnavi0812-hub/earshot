import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import twilio from "twilio";
import { config, publicWsUrl } from "../config.js";
import { getCall, getContact, getHousehold } from "../db.js";
import { logger } from "../log.js";
import { getScenario, STAND_IN_CONTACT } from "../scenarios.js";
import { AdviceSession } from "../sessions/advice.js";
import { DrillSession } from "../sessions/drill.js";
import { LiveGuardianSession } from "../sessions/live-guardian.js";
import { VerifierSession } from "../sessions/verifier.js";
import { releaseVerificationCall } from "../guardian/verification.js";
import { parseInbound, type InboundMessage, type OutboundMessage, type RelayTransport, type SetupMessage } from "./protocol.js";

const log = logger("relay");

interface Session {
  handle(msg: InboundMessage): void;
  close(): void;
}

/**
 * A transport bound to whichever socket currently carries the call. Conversation Relay
 * reconnects after a network drop (applicationReconnect), so the socket can be swapped
 * without losing the session; messages sent while detached are buffered.
 */
class TwilioTransport implements RelayTransport {
  readonly kind = "twilio" as const;
  private socket: WebSocket | null;
  private buffer: OutboundMessage[] = [];
  private closed = false;

  constructor(socket: WebSocket) {
    this.socket = socket;
  }

  attach(socket: WebSocket) {
    this.socket = socket;
    for (const m of this.buffer.splice(0)) this.send(m);
  }

  detach() {
    this.socket = null;
  }

  get attached() {
    return this.socket !== null;
  }

  send(message: OutboundMessage) {
    if (this.closed) return;
    if (this.socket && this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify(message));
    else if (this.buffer.length < 100) this.buffer.push(message);
  }

  close() {
    this.closed = true;
    try {
      this.socket?.close();
    } catch {
      /* already closed */
    }
  }
}

interface Entry {
  transport: TwilioTransport;
  session: Session;
  graceTimer: NodeJS.Timeout | null;
}

/** Sessions by Twilio CallSid. */
const sessions = new Map<string, Entry>();

/** Ends the session for a call whose status callback reports it finished. */
export function closeRelaySession(callSid: string) {
  const entry = sessions.get(callSid);
  if (!entry) return;
  if (entry.graceTimer) clearTimeout(entry.graceTimer);
  sessions.delete(callSid);
  entry.session.close();
}

function validSignature(req: FastifyRequest): boolean {
  if (config.TWILIO_SKIP_SIGNATURE) return true;
  if (!config.TWILIO_AUTH_TOKEN) {
    log.warn("TWILIO_AUTH_TOKEN missing: cannot validate WebSocket signature");
    return false;
  }
  const signature = req.headers["x-twilio-signature"];
  if (typeof signature !== "string") return false;
  return twilio.validateRequest(config.TWILIO_AUTH_TOKEN, signature, publicWsUrl(req.url), {});
}

function createSession(setup: SetupMessage, transport: RelayTransport): Session | null {
  const p = setup.customParameters ?? {};
  switch (p.role) {
    case "drill": {
      const call = p.callId ? getCall(p.callId) : null;
      const scenario = getScenario(p.scenarioId ?? "");
      if (!call || !scenario) return null;
      // The phone practice line never involves real contacts: a stand-in answers checks.
      const practiceLine = p.practiceLine === "1";
      const s = new DrillSession({
        callId: call.id,
        scenario,
        household: getHousehold(),
        verifyContact: practiceLine ? (scenario.claim.kind === "family" ? STAND_IN_CONTACT : null) : p.verifyContactId ? getContact(p.verifyContactId) : null,
        transport,
        phone: call.toNumber,
        greetingSpoken: true,
        verificationMode: practiceLine ? "practice" : "real",
      });
      s.start();
      return s;
    }
    case "advice": {
      const call = p.callId ? getCall(p.callId) : null;
      if (!call) return null;
      const household = getHousehold();
      // Only the protected person, calling from their own phone, gets real checks with the family.
      const own = p.ownPhone === "1";
      const s = new AdviceSession({
        callId: call.id,
        household,
        transport,
        addressName: own ? household.protectedName : null,
        verificationMode: own ? "real" : "practice",
        useSavedContacts: own,
        phone: call.toNumber,
        greetingSpoken: true,
      });
      s.start();
      return s;
    }
    case "guardian": {
      if (!p.callId || !getCall(p.callId)) return null;
      const s = new LiveGuardianSession(p.callId, transport);
      s.start();
      return s;
    }
    case "verifier": {
      if (!p.verificationId) return null;
      const s = new VerifierSession(p.verificationId, transport);
      s.start();
      const original = s.close.bind(s);
      s.close = () => {
        original();
        releaseVerificationCall(p.verificationId!);
      };
      return s;
    }
    default:
      return null;
  }
}

export async function registerRelay(app: FastifyInstance) {
  app.get("/relay", { websocket: true }, (socket, req) => {
    if (!validSignature(req)) {
      log.warn("rejected relay connection with invalid signature");
      socket.close(1008, "invalid signature");
      return;
    }
    let callSid: string | null = null;

    socket.on("message", (data) => {
      const msg = parseInbound(data.toString());
      if (!msg) return;
      if (msg.type === "setup") {
        callSid = msg.callSid;
        const existing = sessions.get(msg.callSid);
        if (existing && msg.connectionType === "reconnect") {
          if (existing.graceTimer) clearTimeout(existing.graceTimer);
          existing.graceTimer = null;
          existing.transport.attach(socket);
          log.info(`relay reconnected for ${msg.callSid} (attempt ${msg.reconnectAttempt ?? 1})`);
          return;
        }
        const transport = new TwilioTransport(socket);
        const session = createSession(msg, transport);
        if (!session) {
          log.warn(`no session for role ${msg.customParameters?.role ?? "?"}`);
          transport.send({ type: "text", token: "Sorry, this call could not be set up. Goodbye.", last: true });
          setTimeout(() => transport.send({ type: "end" }), 3000);
          return;
        }
        sessions.set(msg.callSid, { transport, session, graceTimer: null });
        return;
      }
      if (callSid) sessions.get(callSid)?.session.handle(msg);
    });

    socket.on("close", () => {
      if (!callSid) return;
      const entry = sessions.get(callSid);
      if (!entry) return;
      entry.transport.detach();
      // Wait briefly for a Conversation Relay reconnect before treating the call as over.
      entry.graceTimer = setTimeout(() => closeRelaySession(callSid!), 6000);
    });
  });
}

// ---------- simulator ----------

/** Carries Conversation Relay messages to a browser instead of Twilio, for testing without a phone. */
export class SimulatorTransport implements RelayTransport {
  readonly kind = "simulator" as const;
  private closed = false;
  constructor(private readonly socket: WebSocket) {}
  send(message: OutboundMessage) {
    if (this.closed || this.socket.readyState !== this.socket.OPEN) return;
    this.socket.send(JSON.stringify({ type: "relay", message }));
    if (message.type === "end") this.close();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify({ type: "ended" }));
  }
}
