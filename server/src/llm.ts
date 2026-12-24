import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type * as z from "zod/v4";
import { config, features } from "./config.js";
import { logger } from "./log.js";

const log = logger("llm");

let client: Anthropic | null = null;
function getClient(): Anthropic {
  // The SDK resolves credentials from ANTHROPIC_API_KEY or a local CLI login profile.
  // Token limits include any reasoning the model does, so spoken replies get generous caps
  // and are kept short by their prompts instead.
  client ??= new Anthropic({ maxRetries: 1, timeout: 20_000 });
  return client;
}

export class LlmUnavailable extends Error {}
export class FirstTokenTimeout extends Error {}
export class ModelDeclined extends Error {}

export interface SpeechRequest {
  system: string;
  messages: Anthropic.MessageParam[];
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
  const started = performance.now();
  const local = new AbortController();
  const onOuterAbort = () => local.abort();
  req.signal?.addEventListener("abort", onOuterAbort, { once: true });

  let firstTokenMs = -1;
  let text = "";
  const timeoutMs = req.firstTokenTimeoutMs ?? config.LLM_FIRST_TOKEN_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    if (firstTokenMs < 0) {
      timedOut = true;
      local.abort();
    }
  }, timeoutMs);

  try {
    const stream = getClient().messages.stream(
      {
        model: config.LLM_MODEL!,
        max_tokens: req.maxTokens ?? 1024,
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        messages: req.messages,
        output_config: { effort: config.LLM_EFFORT },
      },
      { signal: local.signal },
    );
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        if (firstTokenMs < 0) firstTokenMs = performance.now() - started;
        text += event.delta.text;
        req.onText(event.delta.text);
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") throw new ModelDeclined("model declined to continue");
    return { text, firstTokenMs, totalMs: performance.now() - started };
  } catch (err) {
    if (timedOut) throw new FirstTokenTimeout(`no speech within ${timeoutMs}ms`);
    if (req.signal?.aborted) throw err;
    if (err instanceof ModelDeclined) throw err;
    if (err instanceof Anthropic.RateLimitError) log.warn("rate limited");
    else if (err instanceof Anthropic.AuthenticationError) log.error("authentication failed: check ANTHROPIC_API_KEY");
    else if (err instanceof Anthropic.APIError) log.warn(`api error ${err.status}`, err.message);
    else log.warn("stream failed", err);
    throw err;
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", onOuterAbort);
  }
}

/** Single structured call validated against a Zod schema. Returns null on any failure. */
export async function structured<S extends z.ZodType>(opts: {
  system: string;
  prompt: string;
  schema: S;
  maxTokens?: number;
  signal?: AbortSignal;
  model?: string;
}): Promise<z.infer<S> | null> {
  if (!features.llm) return null;
  try {
    const response = await getClient().messages.parse(
      {
        model: opts.model ?? config.LLM_MODEL_FAST ?? config.LLM_MODEL!,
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
    if (err instanceof Anthropic.APIError) log.warn(`structured call failed ${err.status}`, err.message);
    else log.warn("structured call failed", err);
    return null;
  }
}
