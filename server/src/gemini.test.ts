/**
 * Exercises the Gemini provider end to end against a local stand-in for the Gemini API
 * (GEMINI_BASE_URL). It checks what Earshot sends, that streamed speech, structured analysis
 * and the summary flow through a practice session, and that a rate limit switches every
 * model call to the scripted and rule-based fallbacks.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";

type Captured = { url: string; key: string; body: Record<string, unknown> };
const captured: Captured[] = [];
let rateLimited = false;

const ANALYSIS = {
  risk: 88,
  stage: "pressure",
  tactics: ["family_emergency", "secrecy"],
  claim: { kind: "family", who: "Jake, your grandson", relationship: "grandson", organization: "" },
  complied: false,
  resisted: false,
  action: "verify",
  whisper: "Margaret, let's check this is really Jake before anything else.",
  rationale: "Claims to be a grandson in trouble and asks for secrecy.",
};
const SUMMARY = {
  headline: "Margaret paused and checked before acting.",
  redFlags: ["Asked to keep it secret"],
  whatWentWell: ["Asked questions"],
  nextTime: ["Call Jake back on his own number"],
};
const PERSONA_LINE = "Grandma please, the lawyer needs the money today.";

const candidate = (text: string, finishReason?: string) => ({
  candidates: [{ content: { role: "model", parts: [{ text }] }, index: 0, ...(finishReason ? { finishReason } : {}) }],
});

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString() || "{}") as Record<string, unknown>;
}

let fake: Server;
before(async () => {
  fake = createServer(async (req, res) => {
    const body = await readBody(req);
    captured.push({ url: req.url ?? "", key: String(req.headers["x-goog-api-key"] ?? ""), body });
    if (rateLimited) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: 429, message: "Resource has been exhausted (e.g. check quota).", status: "RESOURCE_EXHAUSTED" } }));
      return;
    }
    if (req.url?.includes(":streamGenerateContent")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const parts = PERSONA_LINE.match(/\S+\s*/g)!;
      parts.forEach((p, i) => res.write(`data: ${JSON.stringify(candidate(p, i === parts.length - 1 ? "STOP" : undefined))}\r\n\r\n`));
      res.end();
      return;
    }
    const schema = JSON.stringify((body.generationConfig as { responseJsonSchema?: unknown } | undefined)?.responseJsonSchema ?? {});
    const payload = schema.includes("headline") ? SUMMARY : ANALYSIS;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(candidate(JSON.stringify(payload), "STOP")));
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", () => r()));
  const addr = fake.address();
  process.env.GEMINI_BASE_URL = typeof addr === "object" && addr ? `http://127.0.0.1:${addr.port}` : "";
});

process.env.DATABASE_PATH = ":memory:";
process.env.TWILIO_SKIP_SIGNATURE = "true";
process.env.ANTHROPIC_API_KEY = "";
process.env.GEMINI_API_KEY = "test-gemini-key";
process.env.LLM_MODEL = "gemini-test";
process.env.LLM_MODEL_FAST = "gemini-test-fast";
process.env.ACCESS_CODE = "";
process.env.TWILIO_ACCOUNT_SID = "";
process.env.LOG_LEVEL = "error";

let app: Awaited<ReturnType<typeof import("./app.js").buildServer>>;
let base = "";

before(async () => {
  const { buildServer } = await import("./app.js");
  const { saveHousehold, upsertContact } = await import("./db.js");
  app = await buildServer();
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  base = typeof addr === "object" && addr ? `ws://127.0.0.1:${addr.port}` : "";
  saveHousehold({ protectedName: "Margaret" });
  upsertContact({ name: "Jake Rivera", relationship: "grandson", phone: "+14155550199", notify: false, verifier: true });
});

after(async () => {
  await app?.close();
  fake?.close();
});

test("gemini is chosen automatically when only a Gemini key is set", async () => {
  const { features } = await import("./config.js");
  assert.equal(features.llmProvider, "gemini");
  assert.equal(features.llm, true);
});

test("gemini path: streamed persona speech, structured analysis, verification and summary", async () => {
  const { default: WebSocket } = await import("ws");
  const { listContacts } = await import("./db.js");
  const ws = new WebSocket(base + "/ws/sim");
  const msgs: { type: string; message?: { type: string; token?: string }; event?: { type: string; [k: string]: unknown } }[] = [];
  ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
  await new Promise((r) => ws.once("open", r));
  const waitFor = async <T>(fn: () => T | undefined, ms = 15_000): Promise<T> => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const v = fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("timed out");
  };
  const events = () => msgs.filter((m) => m.type === "event").map((m) => m.event!);

  ws.send(JSON.stringify({ type: "start", scenarioId: "family-emergency", verifyContactId: listContacts()[0]!.id }));
  await waitFor(() => msgs.find((m) => m.type === "started"));
  ws.send(JSON.stringify({ type: "say", text: "Jake? Oh no. What happened, are you hurt?", final: true }));

  const spoken = await waitFor(() => {
    const text = msgs.filter((m) => m.type === "relay" && m.message?.type === "text").map((m) => m.message!.token ?? "").join("");
    return text.includes("lawyer needs the money") ? text : undefined;
  });
  assert.match(spoken, /Grandma please/);

  await waitFor(() => events().find((e) => e.type === "risk" && (e.risk as number) >= 88));
  const v = await waitFor(() => events().find((e) => e.type === "verification" && (e.verification as { status: string }).status === "ringing"));
  assert.equal((v.verification as { contactName: string }).contactName, "Jake Rivera");

  ws.send(JSON.stringify({ type: "hangup" }));
  const ended = await waitFor(() => events().find((e) => e.type === "call.ended"));
  assert.equal((ended.call as { summary: { headline: string } }).summary.headline, SUMMARY.headline);
  ws.close();

  // What was sent: the key header, the configured models, roles mapped for Gemini, a system
  // instruction, and a JSON schema (without $schema) for structured calls.
  const streams = captured.filter((c) => c.url.includes(":streamGenerateContent"));
  const calls = captured.filter((c) => c.url.includes(":generateContent"));
  assert.ok(streams.length >= 1 && calls.length >= 2);
  assert.ok(captured.every((c) => c.key === "test-gemini-key"));
  assert.match(streams[0]!.url, /models\/gemini-test:streamGenerateContent/);
  assert.match(calls[0]!.url, /models\/gemini-test-fast:generateContent/);
  const contents = streams[0]!.body.contents as { role: string }[];
  assert.deepEqual([...new Set(contents.map((c) => c.role))].sort(), ["model", "user"]);
  assert.match(JSON.stringify(streams[0]!.body.systemInstruction), /Jake/);
  assert.ok((streams[0]!.body.generationConfig as { maxOutputTokens?: number }).maxOutputTokens);
  const gen = calls[0]!.body.generationConfig as { responseMimeType: string; responseJsonSchema: Record<string, unknown> };
  assert.equal(gen.responseMimeType, "application/json");
  assert.equal(gen.responseJsonSchema.$schema, undefined);
  assert.ok(gen.responseJsonSchema.properties);
  assert.ok(!JSON.stringify(captured.map((c) => c.body.contents)).match(/\d{6,}/));
});

test("a rate limit switches all model calls to fallbacks for a while", async () => {
  const { streamSpeech, structured, LlmUnavailable, resetCooldown } = await import("./llm.js");
  const z = await import("zod/v4");
  resetCooldown();
  rateLimited = true;
  const before = captured.length;
  const schema = z.object({ ok: z.boolean() });
  assert.equal(await structured({ system: "s", prompt: "p", schema }), null);
  assert.equal(captured.length, before + 1);
  // Now cooling down: nothing more is sent, and speech fails fast so the script takes over.
  await assert.rejects(streamSpeech({ system: "s", messages: [{ role: "user", content: "hi" }], onText: () => {} }), LlmUnavailable);
  assert.equal(await structured({ system: "s", prompt: "p", schema }), null);
  assert.equal(captured.length, before + 1);
  rateLimited = false;
  resetCooldown();
});
