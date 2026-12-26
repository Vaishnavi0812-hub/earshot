/**
 * Twilio webhooks and the phone practice line, driven the way Twilio drives them:
 * form-encoded webhooks in, TwiML out, then a Conversation Relay session on /relay.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_PATH = ":memory:";
process.env.TWILIO_SKIP_SIGNATURE = "true";
process.env.PUBLIC_BASE_URL = "https://earshot.example";
process.env.LLM_MODEL = "";
process.env.ANTHROPIC_API_KEY = "";
process.env.ACCESS_CODE = "";
process.env.TWILIO_ACCOUNT_SID = "";
process.env.TWILIO_PHONE_NUMBER = "+15550009999";
process.env.INBOUND_MODE = "auto";
process.env.TWILIO_LOOKUP_ENABLED = "false";
process.env.LOG_LEVEL = "error";

const { buildServer } = await import("../app.js");
const { blockNumber, createCall, getCall, saveHousehold, upsertContact, listVerifications } = await import("../db.js");
const { default: WebSocket } = await import("ws");

let app: Awaited<ReturnType<typeof buildServer>>;
let base = "";

before(async () => {
  app = await buildServer();
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  base = typeof addr === "object" && addr ? `ws://127.0.0.1:${addr.port}` : "";
  saveHousehold({ protectedName: "Margaret", protectedPhone: null });
});

after(async () => {
  await app.close();
});

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
async function webhook(path: string, body: Record<string, string>) {
  const res = await app.inject({ method: "POST", url: path, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: form(body) });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"] as string, /xml/);
  return res.body;
}

type Out = { type: string; token?: string; lang?: string };
function relay(customParameters: Record<string, string>, callSid: string) {
  const ws = new WebSocket(`${base}/relay`);
  const received: Out[] = [];
  ws.on("message", (d) => received.push(JSON.parse(d.toString())));
  const ready = new Promise<void>((r) =>
    ws.once("open", () => {
      ws.send(JSON.stringify({ type: "setup", sessionId: `VX-${callSid}`, callSid, from: "+15550001111", to: "+15550009999", direction: "inbound", customParameters }));
      r();
    }),
  );
  const spoken = (lang?: string) => received.filter((m) => m.type === "text" && (!lang || m.lang === lang)).map((m) => m.token ?? "").join(" ");
  const say = (text: string) => ws.send(JSON.stringify({ type: "prompt", voicePrompt: text, lang: "en-US", last: true }));
  return { ws, ready, spoken, say, received };
}

async function until(fn: () => boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("condition not met in time");
}

test("before setup, the Earshot number answers with the practice menu", async () => {
  const twiml = await webhook("/twilio/voice/inbound", { From: "+15550001111", To: "+15550009999", CallSid: "CA-menu" });
  assert.match(twiml, /<Gather[^>]+action="https:\/\/earshot\.example\/twilio\/voice\/practice-choice"/);
  assert.match(twiml, /Press 1 for a grandchild in trouble/);
});

test("the practice line runs a drill on the same call, with an announced stand-in check", async () => {
  const twiml = await webhook("/twilio/voice/practice-choice", { Digits: "1", From: "+15550001111", To: "+15550009999", CallSid: "CA-practice" });
  assert.match(twiml, /<ConversationRelay[^>]+url="wss:\/\/earshot\.example\/relay"/);
  assert.match(twiml, /name="practiceLine" value="1"/);
  const callId = /name="callId" value="([^"]+)"/.exec(twiml)?.[1];
  assert.ok(callId);

  const r = relay({ role: "drill", callId: callId!, scenarioId: "family-emergency", practiceLine: "1" }, "CA-practice");
  await r.ready;
  await until(() => /Grandma/.test(r.spoken("en-US")));
  r.say("Jake? Oh no, what happened?");
  await until(() => /accident/.test(r.spoken("en-US")));
  r.say("Oh dear. Okay, I won't tell anyone.");
  await until(() => /stand-in/.test(r.spoken("en-GB")), 20_000);
  // Honest wording: the practice line never claims to have reached a real person.
  assert.doesNotMatch(r.spoken("en-GB"), /calling the real Jake on their own phone/);
  await until(() => /my stand-in for Jake says it isn't them/.test(r.spoken("en-GB")), 15_000);
  const v = listVerifications(callId!)[0]!;
  assert.deepEqual(v.channels, ["practice"]);
  assert.equal(v.status, "denied");
  r.ws.close();
});

test("press 6: the second-opinion line names the warning signs and checks with a stand-in", async () => {
  const menu = await webhook("/twilio/voice/inbound", { From: "+15550001111", To: "+15550009999", CallSid: "CA-menu-6" });
  assert.match(menu, /press 6/);
  const twiml = await webhook("/twilio/voice/practice-choice", { Digits: "6", From: "+15550001111", To: "+15550009999", CallSid: "CA-advice" });
  assert.match(twiml, /name="role" value="advice"/);
  assert.match(twiml, /name="ownPhone" value="0"/);
  assert.match(twiml, /Did a call just worry you/);
  const callId = /name="callId" value="([^"]+)"/.exec(twiml)?.[1];
  assert.ok(callId);

  const r = relay({ role: "advice", callId: callId!, ownPhone: "0" }, "CA-advice");
  await r.ready;
  r.say("My grandson just called. He's in jail and needs bail money in gift cards, and said not to tell anyone.");
  await until(() => /signs of a scam/.test(r.spoken("en-GB")));
  await until(() => /Would you like me to check/.test(r.spoken("en-GB")), 10_000);
  // A caller who isn't the protected person never reaches the household's real contacts.
  assert.match(r.spoken("en-GB"), /stand-in/);
  r.say("Yes please.");
  await until(() => /My stand-in for Jake says that wasn't them/.test(r.spoken("en-GB")), 15_000);
  r.say("No, that's all, thank you.");
  await until(() => /You did the right thing by checking/.test(r.spoken("en-GB")));
  const v = listVerifications(callId!)[0]!;
  assert.deepEqual(v.channels, ["practice"]);
  assert.equal(v.status, "denied");
  await until(() => getCall(callId!)?.outcome === "verified_scam", 5_000);
  assert.equal(getCall(callId!)?.mode, "advice");
  r.ws.close();
});

test("once set up, callers are routed by who they are", async () => {
  saveHousehold({ protectedPhone: "+15550001000" });
  upsertContact({ name: "Jake Rivera", relationship: "grandson", phone: "+15550002000", notify: true, verifier: true });
  blockNumber("+15550003000", "test");

  const trusted = await webhook("/twilio/voice/inbound", { From: "+15550002000", To: "+15550009999", CallSid: "CA-t" });
  assert.match(trusted, /<Dial[^>]*>(<Number>)?\+15550001000/);

  const blocked = await webhook("/twilio/voice/inbound", { From: "+15550003000", To: "+15550009999", CallSid: "CA-b" });
  assert.match(blocked, /<Reject/);

  const self = await webhook("/twilio/voice/inbound", { From: "+15550001000", To: "+15550009999", CallSid: "CA-s" });
  assert.match(self, /Hello Margaret, this is Earshot/);

  const unknown = await webhook("/twilio/voice/inbound", { From: "+15550004000", To: "+15550009999", CallSid: "CA-u", StirVerstat: "TN-Validation-Passed-C" });
  assert.match(unknown, /This call is protected by Earshot/);
  assert.match(unknown, /<Conference[^>]*>earshot-[0-9a-f-]+<\/Conference>/);
});

test("the live coach leg warns the protected person in the guardian's voice", async () => {
  const call = createCall({ mode: "live", fromNumber: "+15550005000", toNumber: "+15550009999", status: "in-progress" });
  const r = relay({ role: "guardian", callId: call.id }, "CA-coach");
  await r.ready;
  r.say("This is the IRS. There is a warrant for your arrest unless you pay today with gift cards.");
  await until(() => /gift cards/.test(r.spoken("en-GB")), 15_000);
  assert.equal(r.spoken("en-US"), "", "the coach leg only ever speaks as the guardian");
  r.ws.close();
});
