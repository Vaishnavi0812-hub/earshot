import { timingSafeEqual, createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { config, features } from "../config.js";

export const SESSION_COOKIE = "earshot_session";

const digest = (s: string) => createHash("sha256").update(s).digest();

export function codeMatches(input: string): boolean {
  if (!config.ACCESS_CODE) return true;
  return timingSafeEqual(digest(input), digest(config.ACCESS_CODE));
}

export function isAuthenticated(req: FastifyRequest): boolean {
  if (!features.auth) return true;
  const raw = req.cookies[SESSION_COOKIE];
  if (!raw) return false;
  const unsigned = req.unsignCookie(raw);
  return unsigned.valid && unsigned.value === "ok";
}

export function requireAuth(req: FastifyRequest, reply: FastifyReply, done: () => void) {
  if (isAuthenticated(req)) return done();
  void reply.code(401).send({ error: "Sign in with the access code first." });
}

/** Small fixed-window limiter; enough to stop brute force and accidental call storms. */
export function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (key: string): boolean => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.reset < now) {
      hits.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    h.count++;
    return h.count <= limit;
  };
}
