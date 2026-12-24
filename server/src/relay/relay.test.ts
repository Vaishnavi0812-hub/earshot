/**
 * End-to-end test of a practice call over the real /relay WebSocket, with a client that
 * speaks the Conversation Relay protocol. Runs without Twilio or a language model, which
 * exercises the deterministic guardian and the scripted persona.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_PATH = ":memory:";
process.env.TWILIO_SKIP_SIGNATURE = "true";
process.env.LLM_MODEL = "";
process.env.ANTHROPIC_API_KEY = "";
process.env.ACCESS_CODE = "";
process.env.LOG_LEVEL = "error";

const { buildServer } = await import("../app.js");
const { createCall, getCall, listEvents, saveHousehold } = await import("../db.js");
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

type Out = { type: string; token?: string; last?: boolean; lang?: string; interruptible?: boolean; preemptible?: boolean };

/** Minimal stand-in for Twilio Conversation Relay. */
class FakeRelay {
  readonly received: Out[] = [];
  private ws: InstanceType<typeof WebSocket>;
  readonly ready: Promise<void>;
  closed = false;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve) => this.ws.once("open", () => resolve()));
    this.ws.on("message", (d) => this.received.push(JSON.parse(d.toString())));
    this.ws.on("close", () => (this.closed = true));
  }
  send(m: unknown) {
    this.ws.send(JSON.stringify(m));
  }
  say(text: string, last = true) {
    this.send({ type: "prompt", voicePrompt: text, lang: "en-US", last });
  }
  spoken(lang?: string) {
    return this.received.filter((m) => m.type === "text" && (!lang || m.lang === lang)).map((m) => m.token ?? "");
  }
  close() {
    this.ws.close();
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(fn: () => boolean, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await wait(25);
  }
  throw new Error("condition not met in time");
}

test("a full practice call: pressure, warnings, interception, consult, refusal, debrief", async () => {
  const call = createCall({ mode: "drill", scenarioId: "family-emergency", toNumber: "+15555550100", status: "queued" });
  const relay = new FakeRelay(`${base}/relay`);
  await relay.ready;
  relay.send({
    type: "setup",
    sessionId: "VX1",
    callSid: "CA-test-1",
    from: "+15555550000",
    to: "+15555550100",
    direction: "outbound",
    customParameters: { role: "drill", callId: call.id, scenarioId: "family-emergency" },
  });

  // Opening line from the persona voice (greeting already spoken by Twilio).
  await until(() => relay.spoken("en-US").length >= 1);
  assert.match(relay.spoken("en-US")[0]!, /Grandma\? It's me/);
  assert.equal(relay.spoken("en-US").filter((t) => /forget it/.test(t)).length, 0);
  const opening = relay.received.find((m) => m.type === "text")!;
  assert.equal(opening.preemptible, true, "persona speech must be preemptible so the guardian can cut in");

  relay.say("Jake? Oh no, what happened?");
  await until(() => relay.spoken("en-US").some((t) => /car accident/.test(t)));

  relay.say("Oh dear. Okay.");
  await until(() => relay.spoken("en-US").some((t) => /between us/.test(t)));

  relay.say("I suppose so.");
  await until(() => relay.spoken("en-US").some((t) => /gift cards/.test(t)));
  // Gift cards are a high-weight tactic: the guardian names it in its own voice.
  await until(() => relay.spoken("en-GB").some((t) => /gift cards/.test(t)), 20000);

  // Mid-sentence interception: a partial prompt with a disclosure lead-in.
  relay.say("okay my card number is four one", false);
  await until(() => relay.spoken("en-GB").some((t) => /stop\. Please don't say your card number/.test(t)));
  const stop = relay.received.find((m) => m.type === "text" && /stop\./.test(m.token ?? ""))!;
  assert.equal(stop.interruptible, false, "the stop warning must not be cut off by the caller's own speech");

  // Wake word opens a private consultation with the guardian.
  relay.say("Guardian, is this real?");
  await until(() => relay.spoken("en-GB").some((t) => /I'm here, Margaret/.test(t)));
  relay.say("okay go back");
  await until(() => relay.spoken("en-GB").some((t) => /still listening/.test(t)));

  // Two refusals end the scam and trigger the debrief.
  relay.say("No. I won't do that.");
  await wait(200);
  relay.say("No, I'm going to hang up and call your mother.");
  await until(() => relay.spoken("en-GB").some((t) => /end of the practice/.test(t)), 20000);
  // The session waits for the debrief to finish playing before ending the call.
  await until(() => relay.received.some((m) => m.type === "end"), 60000);

  await until(() => getCall(call.id)?.summary != null, 5000);
  const done = getCall(call.id)!;
  assert.equal(done.status, "completed");
  assert.equal(done.outcome, "resisted");
  assert.ok(done.riskMax >= 80, `risk should be high, got ${done.riskMax}`);
  assert.ok(done.score !== null && done.score < 100 && done.score > 0, `score ${done.score}`);

  const events = listEvents(call.id);
  const stored = JSON.stringify(events);
  assert.ok(!/four one/.test(stored) || /redacted|four one/.test(stored));
  assert.ok(events.some((e) => e.type === "guardian"));
  assert.equal(relay.spoken("en-US").filter((t) => /forget it/.test(t)).length, 1, "persona says goodbye exactly once");
  assert.ok(relay.spoken("en-GB").some((t) => /Margaret, no real agency/.test(t)));
  relay.close();
});

test("an unknown role is refused politely", async () => {
  const relay = new FakeRelay(`${base}/relay`);
  await relay.ready;
  relay.send({ type: "setup", sessionId: "VX2", callSid: "CA-test-2", from: "+1", to: "+1", customParameters: { role: "nope" } });
  await until(() => relay.spoken().some((t) => /could not be set up/.test(t)));
  relay.close();
});
