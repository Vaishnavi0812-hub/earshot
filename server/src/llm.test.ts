/**
 * Exercises the language-model path end to end against a local stand-in for the Messages API
 * (the SDK honours ANTHROPIC_BASE_URL). It checks what Earshot sends, and that streamed speech,
 * structured analysis and the call summary flow through a practice session correctly.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";

type Captured = { stream: boolean; body: Record<string, unknown> };
const captured: Captured[] = [];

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

function sse(text: string) {
  const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  const parts = text.match(/\S+\s*/g) ?? [text];
  return (
    ev("message_start", {
      type: "message_start",
      message: { id: "msg_test", type: "message", role: "assistant", model: "test-model", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 0 } },
    }) +
    ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
    parts.map((p) => ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: p } })).join("") +
    ev("content_block_stop", { type: "content_block_stop", index: 0 }) +
    ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: parts.length } }) +
    ev("message_stop", { type: "message_stop" })
  );
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
}

let fake: Server;
before(async () => {
  fake = createServer(async (req, res) => {
    const body = await readBody(req);
    const stream = body.stream === true;
    captured.push({ stream, body });
    if (stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(sse(PERSONA_LINE));
      return;
    }
    const schema = JSON.stringify((body.output_config as { format?: unknown } | undefined)?.format ?? {});
    const payload = schema.includes("headline") ? SUMMARY : ANALYSIS;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "test-model",
        content: [{ type: "text", text: JSON.stringify(payload) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 12, output_tokens: 40 },
      }),
    );
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", () => r()));
  const addr = fake.address();
  process.env.ANTHROPIC_BASE_URL = typeof addr === "object" && addr ? `http://127.0.0.1:${addr.port}` : "";
});

process.env.DATABASE_PATH = ":memory:";
process.env.TWILIO_SKIP_SIGNATURE = "true";
process.env.ANTHROPIC_API_KEY = "test-key";
process.env.LLM_MODEL = "test-model";
process.env.LLM_MODEL_FAST = "test-model-fast";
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

test("model path: streamed persona speech, structured analysis, verification and summary", async () => {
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

  // Persona speech streams from the model, token by token, with control tags stripped.
  const spoken = await waitFor(() => {
    const text = msgs.filter((m) => m.type === "relay" && m.message?.type === "text").map((m) => m.message!.token ?? "").join("");
    return text.includes("lawyer needs the money") ? text : undefined;
  });
  assert.match(spoken, /Grandma please/);

  // The model's analysis drives risk and the out-of-band check.
  await waitFor(() => events().find((e) => e.type === "risk" && (e.risk as number) >= 88));
  const v = await waitFor(() => events().find((e) => e.type === "verification" && (e.verification as { status: string }).status === "ringing"));
  assert.equal((v.verification as { contactName: string }).contactName, "Jake Rivera");

  ws.send(JSON.stringify({ type: "hangup" }));
  const ended = await waitFor(() => events().find((e) => e.type === "call.ended"));
  assert.equal((ended.call as { summary: { headline: string } }).summary.headline, SUMMARY.headline);
  ws.close();

  // What was sent: configured models, cached system prompt, effort, and a JSON schema for analysis.
  const streams = captured.filter((c) => c.stream);
  const parses = captured.filter((c) => !c.stream);
  assert.ok(streams.length >= 1 && parses.length >= 2);
  assert.equal(streams[0]!.body.model, "test-model");
  assert.equal(parses[0]!.body.model, "test-model-fast");
  const system = streams[0]!.body.system as { cache_control?: unknown }[];
  assert.deepEqual(system[0]!.cache_control, { type: "ephemeral" });
  assert.ok((streams[0]!.body.output_config as { effort?: string }).effort);
  assert.equal((parses[0]!.body.output_config as { format: { type: string } }).format.type, "json_schema");
  // Long digit runs never reach the model.
  assert.ok(!JSON.stringify(captured.map((c) => c.body.messages)).match(/\d{6,}/));
});
