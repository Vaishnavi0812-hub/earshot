/**
 * The browser simulator runs the same drill session as a phone call. Without telephony,
 * identity checks are answered from the dashboard and clearly labelled as simulated.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_PATH = ":memory:";
process.env.TWILIO_SKIP_SIGNATURE = "true";
process.env.LLM_MODEL = "";
process.env.ANTHROPIC_API_KEY = "";
process.env.ACCESS_CODE = "";
process.env.TWILIO_ACCOUNT_SID = "";
process.env.LOG_LEVEL = "error";

const { buildServer } = await import("../app.js");
const { saveHousehold, upsertContact, getCall } = await import("../db.js");
const { default: WebSocket } = await import("ws");

let app: Awaited<ReturnType<typeof buildServer>>;
let base = "";

before(async () => {
  app = await buildServer();
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  base = typeof addr === "object" && addr ? `ws://127.0.0.1:${addr.port}` : "";
  saveHousehold({ protectedName: "Margaret" });
});

after(async () => {
  await app.close();
});

type Msg = { type: string; callId?: string; verification?: { id: string; status: string; channels: string[]; callId: string }; text?: string; kind?: string };

function client(path: string) {
  const ws = new WebSocket(base + path);
  const received: Msg[] = [];
  ws.on("message", (d) => received.push(JSON.parse(d.toString())));
  const ready = new Promise<void>((r) => ws.once("open", () => r()));
  const waitFor = async (pred: (m: Msg) => boolean, ms = 15_000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const hit = received.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("timed out waiting for message");
  };
  return { ws, received, ready, waitFor, send: (m: unknown) => ws.send(JSON.stringify(m)) };
}

async function runFamilyDrill(answer: "confirmed" | "denied") {
  const jake = upsertContact({ name: `Jake ${answer}`, relationship: "grandson", phone: answer === "denied" ? "+14155550101" : "+14155550102", notify: false, verifier: true });
  const live = client("/ws/live");
  const sim = client("/ws/sim");
  await Promise.all([live.ready, sim.ready]);
  sim.send({ type: "start", scenarioId: "family-emergency", verifyContactId: jake.id });
  const started = await sim.waitFor((m) => m.type === "started");
  const callId = started.callId!;

  sim.send({ type: "say", text: "Oh no, what happened? How much money do you need, should I keep it secret?", final: true });
  sim.send({ type: "say", text: "Gift cards? Right now? I'm scared, please hurry.", final: true });

  const pending = await live.waitFor((m) => m.type === "verification" && m.verification?.callId === callId && m.verification.status === "ringing");
  assert.deepEqual(pending.verification!.channels, ["simulator"]);

  // An answer for a different session's verification is ignored.
  const other = client("/ws/sim");
  await other.ready;
  other.send({ type: "start", scenarioId: "tech-support" });
  await other.waitFor((m) => m.type === "started");
  other.send({ type: "verify", verificationId: pending.verification!.id, answer: "confirmed" });
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!live.received.some((m) => m.type === "verification" && m.verification?.id === pending.verification!.id && m.verification.status !== "ringing"));
  other.send({ type: "hangup" });

  sim.send({ type: "verify", verificationId: pending.verification!.id, answer });
  const resolved = await live.waitFor((m) => m.type === "verification" && m.verification?.id === pending.verification!.id && m.verification.status === answer);
  assert.equal(resolved.verification!.status, answer);
  const whisper = await live.waitFor((m) => m.type === "guardian" && m.callId === callId && m.kind === `verify-${answer}`);
  sim.send({ type: "hangup" });
  await new Promise((r) => setTimeout(r, 400));
  live.ws.close();
  sim.ws.close();
  other.ws.close();
  return { callId, whisper };
}

test("simulator: a denied identity check raises risk to its ceiling and warns", async () => {
  const { callId, whisper } = await runFamilyDrill("denied");
  assert.match(whisper.text ?? "", /Margaret/);
  assert.ok((getCall(callId)?.riskMax ?? 0) >= 97);
});

test("simulator: a confirmed identity check reassures", async () => {
  const { whisper } = await runFamilyDrill("confirmed");
  assert.match(whisper.text ?? "", /Jake/);
});

test("second opinion on the public demo: the visitor answers the check, and real contacts are never used", async () => {
  // A saved contact that matches the story must not be touched by the public demo.
  upsertContact({ name: "Jake Real", relationship: "grandson", phone: "+14155550177", notify: true, verifier: true });
  const demo = client("/ws/demo");
  await demo.ready;
  demo.send({ type: "start", scenarioId: "second-opinion" });
  const started = await demo.waitFor((m) => m.type === "started");
  const callId = started.callId!;
  demo.send({ type: "say", text: "My grandson called from jail. He needs bail money in gift cards and said to keep it secret.", final: true });

  const ev = (m: Msg & { event?: { type: string; verification?: Msg["verification"] & { contactName: string } } }) => m.type === "event" && m.event?.type === "verification";
  type Ev = { event: { type: string; text?: string; kind?: string; verification: { id: string; status: string; channels: string[]; contactName: string } } };
  await demo.waitFor((m) => m.type === "event" && (m as unknown as Ev).event.kind === "advice-offer");
  demo.send({ type: "dtmf", digit: "1" });
  const ringing = (await demo.waitFor((m) => ev(m) && (m as unknown as Ev).event.verification.status === "ringing")) as unknown as Ev;
  assert.deepEqual(ringing.event.verification.channels, ["simulator"]);
  assert.equal(ringing.event.verification.contactName, "Jake");
  demo.send({ type: "verify", verificationId: ringing.event.verification.id, answer: "denied" });
  await demo.waitFor((m) => m.type === "event" && (m as unknown as Ev).event.kind === "advice-denied");
  demo.send({ type: "say", text: "No, that's all. Thank you.", final: true });
  await demo.waitFor((m) => m.type === "event" && (m as unknown as Ev).event.kind === "advice-goodbye");
  assert.equal(getCall(callId)?.outcome, "verified_scam");
  assert.equal(getCall(callId)?.mode, "demo");
  demo.ws.close();
});
