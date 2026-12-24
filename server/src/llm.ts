import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { ApiError as GeminiApiError, GoogleGenAI, ThinkingLevel, type Content, type GenerateContentConfig } from "@google/genai";
import * as z from "zod/v4";
import { config, features } from "./config.js";
import { logger } from "./log.js";

/**
 * One interface over two model providers:
 * - anthropic: the Messages API.
 * - gemini: the Gemini Developer API, which has a free tier with tight rate limits.
 *
 * Callers never see provider details. Every failure surfaces as an exception (speech) or null
 * (structured), and the sessions fall back to scripted lines and rules, so a phone call never
 * goes silent because a model is slow, declined or out of quota.
 */

const log = logger("llm");

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export class LlmUnavailable extends Error {}
export class FirstTokenTimeout extends Error {}
export class ModelDeclined extends Error {}

// ---------- rate-limit cool-down ----------
// Free tiers allow only a few requests a minute. After a 429 every model call is skipped for a
// short while, so calls fall straight to scripts and rules instead of waiting on errors.
const COOLDOWN_MS = 60_000;
let coolingUntil = 0;
const coolingDown = () => Date.now() < coolingUntil;
function startCooldown() {
  if (!coolingDown()) log.warn(`model rate limited: using scripts and rules for ${COOLDOWN_MS / 1000}s`);
  coolingUntil = Date.now() + COOLDOWN_MS;
}
/** Testing only. */
export const resetCooldown = () => {
  coolingUntil = 0;
};

// ---------- clients ----------
let anthropic: Anthropic | null = null;
function anthropicClient(): Anthropic {
  // The SDK resolves credentials from ANTHROPIC_API_KEY or a local CLI login profile.
  // Token limits include any reasoning the model does, so spoken replies get generous caps
  // and are kept short by their prompts instead.
  anthropic ??= new Anthropic({ maxRetries: 1, timeout: 20_000 });
  return anthropic;
}

let gemini: GoogleGenAI | null = null;
function geminiClient(): GoogleGenAI {
  gemini ??= new GoogleGenAI({
    apiKey: config.GEMINI_API_KEY,
    // No automatic retries: on a phone call a fast fallback beats a slow retry.
    httpOptions: { timeout: 20_000, retryOptions: { attempts: 1 }, ...(config.GEMINI_BASE_URL ? { baseUrl: config.GEMINI_BASE_URL } : {}) },
  });
  return gemini;
}

const toGemini = (messages: ChatMessage[]): Content[] =>
  messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));

const GEMINI_THINKING: Record<"low" | "medium" | "high", ThinkingLevel> = {
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};
// Some models reject thinking settings. The first such rejection turns them off for that model.
const noThinking = new Set<string>();
const DECLINED = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"]);

function geminiConfig(model: string, extra: GenerateContentConfig, effort: "low" | "medium" | "high"): GenerateContentConfig {
  return noThinking.has(model) ? extra : { ...extra, thinkingConfig: { thinkingLevel: GEMINI_THINKING[effort] } };
}

/** Runs a Gemini request, retrying once without thinking settings if the model rejects them. */
async function withThinkingFallback<T>(model: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof GeminiApiError && err.status === 400 && /think/i.test(err.message) && !noThinking.has(model)) {
      log.warn(`${model} does not accept thinking settings; continuing without them`);
      noThinking.add(model);
      return run();
    }
    throw err;
  }
}

function noteFailure(err: unknown, what: string) {
  if (err instanceof Anthropic.RateLimitError || (err instanceof GeminiApiError && err.status === 429)) startCooldown();
  else if (err instanceof Anthropic.AuthenticationError) log.error("authentication failed: check ANTHROPIC_API_KEY");
  else if (err instanceof GeminiApiError && (err.status === 401 || err.status === 403)) log.error("authentication failed: check GEMINI_API_KEY");
  else if (err instanceof GeminiApiError && err.status === 404) log.error(`model not found: check LLM_MODEL / LLM_MODEL_FAST (${err.message.slice(0, 160)})`);
  else if (err instanceof Anthropic.APIError || err instanceof GeminiApiError) log.warn(`${what} failed ${err.status}`, err.message.slice(0, 300));
  else log.warn(`${what} failed`, err);
}

// ---------- spoken replies ----------

export interface SpeechRequest {
  system: string;
  messages: ChatMessage[];
  signal?: AbortSignal;
  maxTokens?: number;
  /** Called for every text fragment as it streams. */
  onText: (fragment: string) => void;
  firstTokenTimeoutMs?: number;
}

/**
 * Streams a short spoken reply. Text fragments are forwarded as soon as they arrive so
 * text-to-speech can start before the model has finished.
 *
 * Throws FirstTokenTimeout when nothing arrives in time so callers can fall back to a
 * scripted line instead of leaving dead air on the phone.
 */
export async function streamSpeech(req: SpeechRequest): Promise<{ text: string; firstTokenMs: number; totalMs: number }> {
  if (!features.llm) throw new LlmUnavailable("LLM_MODEL is not configured");
  if (coolingDown()) throw new LlmUnavailable("model is rate limited");
  const started = performance.now();
  const local = new AbortController();
  const onOuterAbort = () => local.abort();
  req.signal?.addEventListener("abort", onOuterAbort, { once: true });

  let firstTokenMs = -1;
  let text = "";
  const emit = (fragment: string) => {
    if (!fragment) return;
    if (firstTokenMs < 0) firstTokenMs = performance.now() - started;
    text += fragment;
    req.onText(fragment);
  };
  const timeoutMs = req.firstTokenTimeoutMs ?? config.LLM_FIRST_TOKEN_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    if (firstTokenMs < 0) {
      timedOut = true;
      local.abort();
    }
  }, timeoutMs);

  try {
    if (features.llmProvider === "gemini") await geminiSpeech(req, local.signal, emit, () => firstTokenMs >= 0);
    else await anthropicSpeech(req, local.signal, emit);
    return { text, firstTokenMs, totalMs: performance.now() - started };
  } catch (err) {
    if (timedOut) throw new FirstTokenTimeout(`no speech within ${timeoutMs}ms`);
    if (req.signal?.aborted) throw err;
    if (err instanceof ModelDeclined) throw err;
    noteFailure(err, "speech");
    throw err;
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", onOuterAbort);
  }
}

async function anthropicSpeech(req: SpeechRequest, signal: AbortSignal, emit: (t: string) => void) {
  const stream = anthropicClient().messages.stream(
    {
      model: config.LLM_MODEL!,
      max_tokens: req.maxTokens ?? 1024,
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: req.messages,
      output_config: { effort: config.LLM_EFFORT },
    },
    { signal },
  );
  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") emit(event.delta.text);
  }
  const final = await stream.finalMessage();
  if (final.stop_reason === "refusal") throw new ModelDeclined("model declined to continue");
}

async function geminiSpeech(req: SpeechRequest, signal: AbortSignal, emit: (t: string) => void, started: () => boolean) {
  const model = config.LLM_MODEL!;
  const stream = await withThinkingFallback(model, () =>
    geminiClient().models.generateContentStream({
      model,
      contents: toGemini(req.messages),
      config: geminiConfig(model, { systemInstruction: req.system, maxOutputTokens: req.maxTokens ?? 1024, abortSignal: signal }, config.LLM_EFFORT),
    }),
  );
  let declined = false;
  for await (const chunk of stream) {
    if (signal.aborted) throw new Error("aborted");
    const reason = chunk.candidates?.[0]?.finishReason ?? chunk.promptFeedback?.blockReason;
    if (reason && DECLINED.has(String(reason))) declined = true;
    emit(chunk.text ?? "");
  }
  if (declined && !started()) throw new ModelDeclined("model declined to continue");
}

// ---------- structured output ----------

/** Single structured call validated against a Zod schema. Returns null on any failure. */
export async function structured<S extends z.ZodType>(opts: {
  system: string;
  prompt: string;
  schema: S;
  maxTokens?: number;
  signal?: AbortSignal;
  model?: string;
}): Promise<z.infer<S> | null> {
  if (!features.llm || coolingDown()) return null;
  const model = opts.model ?? config.LLM_MODEL_FAST ?? config.LLM_MODEL!;
  try {
    if (features.llmProvider === "gemini") return await geminiStructured(model, opts);
    const response = await anthropicClient().messages.parse(
      {
        model,
        max_tokens: opts.maxTokens ?? 4000,
        system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: opts.prompt }],
        output_config: { effort: "low", format: zodOutputFormat(opts.schema) },
      },
      { signal: opts.signal },
    );
    if (response.stop_reason === "refusal") {
      log.warn("structured call declined");
      return null;
    }
    return (response.parsed_output as z.infer<S> | null) ?? null;
  } catch (err) {
    if (opts.signal?.aborted) return null;
    noteFailure(err, "structured call");
    return null;
  }
}

/** Zod schema as the JSON Schema subset Gemini accepts. */
function geminiSchema(schema: z.ZodType): unknown {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

async function geminiStructured<S extends z.ZodType>(
  model: string,
  opts: { system: string; prompt: string; schema: S; maxTokens?: number; signal?: AbortSignal },
): Promise<z.infer<S> | null> {
  const response = await withThinkingFallback(model, () =>
    geminiClient().models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ text: opts.prompt }] }],
      config: geminiConfig(
        model,
        {
          systemInstruction: opts.system,
          maxOutputTokens: opts.maxTokens ?? 4000,
          responseMimeType: "application/json",
          responseJsonSchema: geminiSchema(opts.schema),
          abortSignal: opts.signal,
        },
        "low",
      ),
    }),
  );
  const reason = response.candidates?.[0]?.finishReason ?? response.promptFeedback?.blockReason;
  if (reason && DECLINED.has(String(reason))) {
    log.warn("structured call declined");
    return null;
  }
  const raw = response.text;
  if (!raw) return null;
  try {
    const parsed = opts.schema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data as z.infer<S>;
    log.warn("structured output did not match the schema", parsed.error.issues.slice(0, 3));
  } catch {
    log.warn("structured output was not valid JSON");
  }
  return null;
}
