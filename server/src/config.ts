import { z } from "zod";

const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined));

const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === "" ? fallback : ["1", "true", "yes", "on"].includes(v.toLowerCase())));

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(8080),
  HOST: z.string().default("0.0.0.0"),
  NODE_ENV: z.string().default("development"),

  /** Public https origin that Twilio can reach, e.g. https://abc.ngrok.app */
  PUBLIC_BASE_URL: optional,

  /** Dashboard access code. When unset the dashboard runs in open development mode. */
  ACCESS_CODE: optional,
  SESSION_SECRET: z.string().default("dev-only-session-secret-change-me-please"),

  TWILIO_ACCOUNT_SID: optional,
  TWILIO_AUTH_TOKEN: optional,
  TWILIO_API_KEY_SID: optional,
  TWILIO_API_KEY_SECRET: optional,
  /** The Earshot number: protected line for inbound calls and caller ID for outbound calls. */
  TWILIO_PHONE_NUMBER: optional,
  /** Number dialed to attach the guardian coach leg to a live conference. Defaults to TWILIO_PHONE_NUMBER. */
  TWILIO_GUARDIAN_NUMBER: optional,
  TWILIO_VERIFY_SERVICE_SID: optional,
  /** Skip X-Twilio-Signature validation. Only for local development behind a tunnel you control. */
  TWILIO_SKIP_SIGNATURE: bool(false),
  /** Comma separated E.164 country prefixes that outbound calls may reach. */
  ALLOWED_COUNTRY_PREFIXES: z.string().default("+1"),
  /** Use Lookup v2 line type intelligence for unknown inbound callers (billed per lookup). */
  TWILIO_LOOKUP_ENABLED: bool(true),

  ANTHROPIC_API_KEY: optional,
  /** Model used for spoken replies (personas, guardian consultations). */
  LLM_MODEL: optional,
  /** Model used for per-turn risk analysis and summaries. Defaults to LLM_MODEL. */
  LLM_MODEL_FAST: optional,
  LLM_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  /** Milliseconds to wait for the first spoken token before falling back to the scripted line. */
  LLM_FIRST_TOKEN_TIMEOUT_MS: z.coerce.number().int().positive().default(3500),

  /** Text to speech voice for the guardian; ElevenLabs voice id. Optional: language defaults are used otherwise. */
  GUARDIAN_VOICE: optional,
  GUARDIAN_LANGUAGE: z.string().default("en-GB"),
  PERSONA_VOICE: optional,
  PERSONA_LANGUAGE: z.string().default("en-US"),

  MAX_DRILL_SECONDS: z.coerce.number().int().positive().default(300),
  VERIFICATION_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(60),
  DATABASE_PATH: z.string().default("./data/earshot.db"),
  WEB_DIST_DIR: z.string().default("../web/dist"),
});

export type Config = z.infer<typeof schema>;

export const config: Config = schema.parse(process.env);

export const features = {
  get twilio(): boolean {
    return Boolean(config.TWILIO_ACCOUNT_SID && (config.TWILIO_AUTH_TOKEN || (config.TWILIO_API_KEY_SID && config.TWILIO_API_KEY_SECRET)) && config.TWILIO_PHONE_NUMBER);
  },
  get publicUrl(): boolean {
    return Boolean(config.PUBLIC_BASE_URL && config.PUBLIC_BASE_URL.startsWith("https://"));
  },
  get calls(): boolean {
    return this.twilio && this.publicUrl;
  },
  get verify(): boolean {
    return this.twilio && Boolean(config.TWILIO_VERIFY_SERVICE_SID);
  },
  get llm(): boolean {
    return Boolean(config.LLM_MODEL);
  },
  get auth(): boolean {
    return Boolean(config.ACCESS_CODE);
  },
};

export function publicHttpUrl(path: string): string {
  if (!config.PUBLIC_BASE_URL) throw new Error("PUBLIC_BASE_URL is not configured");
  return new URL(path, config.PUBLIC_BASE_URL).toString();
}

export function publicWsUrl(path: string): string {
  return publicHttpUrl(path).replace(/^http/, "ws");
}

export const guardianNumber = (): string | undefined => config.TWILIO_GUARDIAN_NUMBER ?? config.TWILIO_PHONE_NUMBER;

export function isAllowedDestination(e164: string): boolean {
  const prefixes = config.ALLOWED_COUNTRY_PREFIXES.split(",").map((p) => p.trim()).filter(Boolean);
  return prefixes.some((p) => e164.startsWith(p));
}
