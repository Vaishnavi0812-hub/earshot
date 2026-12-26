import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { bus } from "../bus.js";
import { config, features, isAllowedDestination } from "../config.js";
import {
  blockNumber,
  createCall,
  deleteContact,
  findContactByPhone,
  getCall,
  getContact,
  getHousehold,
  isConsented,
  listBlocked,
  listCalls,
  listContacts,
  listEvents,
  listVerifications,
  markConsented,
  saveHousehold,
  unblockNumber,
  updateCall,
  upsertContact,
} from "../db.js";
import { findFamilyContact } from "../guardian/brain.js";
import { lines } from "../guardian/lines.js";
import { dropCaller, endConference, getLiveCall, holdCaller } from "../live/protection.js";
import { logger } from "../log.js";
import { exportSeed } from "../seed.js";
import { getScenario, SCENARIOS, SECOND_OPINION_VIEW, scenarioView, STAND_IN_CONTACT } from "../scenarios.js";
import { checkVerification, hangUp, placeCall, startVerification } from "../twilio/client.js";
import { conversationRelayTwiml } from "../twilio/twiml.js";
import { codeMatches, isAuthenticated, rateLimiter, requireAuth, SESSION_COOKIE } from "./auth.js";

const log = logger("api");

const phone = z.string().trim().regex(/^\+[1-9]\d{6,14}$/, "Use international format, e.g. +14155550123");

const HouseholdInput = z.object({
  protectedName: z.string().trim().min(1).max(40).optional(),
  protectedPhone: phone.nullable().optional(),
  safeWord: z.string().trim().max(60).nullable().optional(),
  bankName: z.string().trim().max(60).nullable().optional(),
  bankPhone: phone.nullable().optional(),
  announceProtection: z.boolean().optional(),
});

const ContactInput = z.object({
  name: z.string().trim().min(1).max(60),
  relationship: z.string().trim().min(1).max(40),
  phone,
  notify: z.boolean().default(true),
  verifier: z.boolean().default(true),
});

const DrillInput = z.object({
  phone,
  scenarioId: z.string(),
  verifyContactId: z.string().nullable().optional(),
});

const loginLimiter = rateLimiter(8, 10 * 60_000);
const drillLimiter = rateLimiter(6, 10 * 60_000);
const otpLimiter = rateLimiter(5, 10 * 60_000);

function bad(reply: FastifyReply, error: unknown, status = 400) {
  const message = error instanceof z.ZodError ? (error.issues[0]?.message ?? "Invalid input") : error instanceof Error ? error.message : String(error);
  return reply.code(status).send({ error: message });
}

export async function registerApi(app: FastifyInstance) {
  // ---------- public ----------

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/me", async (req) => ({ authenticated: isAuthenticated(req), authRequired: features.auth }));

  // Public try-it page: what the demo offers. Never reveals anything about the real household.
  app.get("/api/demo", async () => {
    const household = getHousehold();
    const practiceLine = features.calls && (config.INBOUND_MODE === "demo" || (config.INBOUND_MODE === "auto" && !household.protectedPhone));
    return {
      enabled: config.PUBLIC_DEMO,
      llm: features.llm,
      practiceNumber: practiceLine ? (config.TWILIO_PHONE_NUMBER ?? null) : null,
      scenarios: config.PUBLIC_DEMO ? [SECOND_OPINION_VIEW, ...SCENARIOS.map((s) => scenarioView(s, { protectedName: "Margaret", familyContact: STAND_IN_CONTACT }))] : [],
    };
  });

  app.post("/api/login", async (req, reply) => {
    if (!loginLimiter(req.ip)) return reply.code(429).send({ error: "Too many attempts. Try again in a few minutes." });
    const parsed = z.object({ code: z.string().max(200) }).safeParse(req.body);
    if (!parsed.success || !codeMatches(parsed.data.code)) return reply.code(401).send({ error: "That access code isn't right." });
    reply.setCookie(SESSION_COOKIE, "ok", {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: Boolean(config.PUBLIC_BASE_URL?.startsWith("https://")) && req.protocol === "https",
      signed: true,
      maxAge: 60 * 60 * 24 * 7,
    });
    return { ok: true };
  });

  app.post("/api/logout", async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  // ---------- authenticated ----------

  app.register(async (scope) => {
    scope.addHook("preHandler", requireAuth);

    scope.get("/api/status", async () => ({
      features: { twilio: features.twilio, publicUrl: features.publicUrl, calls: features.calls, verify: features.verify, llm: features.llm, auth: features.auth },
      earshotNumber: config.TWILIO_PHONE_NUMBER ?? null,
      publicUrl: config.PUBLIC_BASE_URL ?? null,
      allowedPrefixes: config.ALLOWED_COUNTRY_PREFIXES,
      voices: { guardian: config.GUARDIAN_LANGUAGE, persona: config.PERSONA_LANGUAGE },
      inboundWebhook: config.PUBLIC_BASE_URL ? new URL("/twilio/voice/inbound", config.PUBLIC_BASE_URL).toString() : null,
      smsWebhook: config.PUBLIC_BASE_URL ? new URL("/twilio/sms", config.PUBLIC_BASE_URL).toString() : null,
    }));

    // household
    scope.get("/api/household", async () => {
      const h = getHousehold();
      return { ...h, safeWord: h.safeWord ? "•".repeat(Math.min(12, h.safeWord.length)) : null, hasSafeWord: Boolean(h.safeWord) };
    });
    scope.put("/api/household", async (req, reply) => {
      const parsed = HouseholdInput.safeParse(req.body);
      if (!parsed.success) return bad(reply, parsed.error);
      const patch = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
      if (typeof patch.safeWord === "string" && /^•+$/.test(patch.safeWord)) delete patch.safeWord;
      const h = saveHousehold(patch);
      return { ...h, safeWord: h.safeWord ? "•".repeat(Math.min(12, h.safeWord.length)) : null, hasSafeWord: Boolean(h.safeWord) };
    });

    // contacts
    scope.get("/api/contacts", async () => listContacts());
    scope.post("/api/contacts", async (req, reply) => {
      const parsed = ContactInput.safeParse(req.body);
      if (!parsed.success) return bad(reply, parsed.error);
      const existing = findContactByPhone(parsed.data.phone);
      if (existing) return reply.code(409).send({ error: `${existing.name} already has that number.` });
      return upsertContact(parsed.data);
    });
    scope.put("/api/contacts/:id", async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!getContact(id)) return reply.code(404).send({ error: "Contact not found" });
      const parsed = ContactInput.safeParse(req.body);
      if (!parsed.success) return bad(reply, parsed.error);
      return upsertContact({ ...parsed.data, id });
    });
    scope.delete("/api/contacts/:id", async (req, reply) => {
      const { id } = req.params as { id: string };
      return deleteContact(id) ? { ok: true } : reply.code(404).send({ error: "Contact not found" });
    });

    // scenarios
    // The setup as JSON, for hosts that wipe the disk on restart (see EARSHOT_SEED).
    scope.get("/api/seed", async () => ({ seed: JSON.stringify(exportSeed()) }));

    scope.get("/api/scenarios", async () => {
      const ctx = { protectedName: getHousehold().protectedName, familyContact: findFamilyContact({ kind: "family", who: "grandson", relationship: "grandson" }) };
      return [...SCENARIOS.map((s) => scenarioView(s, ctx)), SECOND_OPINION_VIEW];
    });

    // consent for practice calls
    scope.get("/api/consent/:phone", async (req) => ({ consented: isConsented((req.params as { phone: string }).phone), method: features.verify ? "otp" : "operator" }));
    scope.post("/api/consent/start", async (req, reply) => {
      const parsed = z.object({ phone }).safeParse(req.body);
      if (!parsed.success) return bad(reply, parsed.error);
      if (!isAllowedDestination(parsed.data.phone)) return bad(reply, "That country isn't enabled for practice calls.");
      if (!features.verify) {
        // Without Verify, the signed-in family operator vouches for consent.
        markConsented(parsed.data.phone, "operator");
        return { method: "operator", consented: true };
      }
      if (!otpLimiter(parsed.data.phone)) return reply.code(429).send({ error: "Too many codes requested. Try again later." });
      try {
        await startVerification(parsed.data.phone);
        return { method: "otp", consented: false };
      } catch (err) {
        log.warn("verify start failed", err);
        return bad(reply, "Could not send a verification code to that number.", 502);
      }
    });
    scope.post("/api/consent/check", async (req, reply) => {
      const parsed = z.object({ phone, code: z.string().trim().regex(/^\d{4,10}$/) }).safeParse(req.body);
      if (!parsed.success) return bad(reply, parsed.error);
      try {
        const ok = await checkVerification(parsed.data.phone, parsed.data.code);
        if (!ok) return bad(reply, "That code didn't match. Check the text message and try again.");
        markConsented(parsed.data.phone, "otp");
        return { consented: true };
      } catch (err) {
        log.warn("verify check failed", err);
        return bad(reply, "Could not check the code. Request a new one.", 502);
      }
    });

    // practice calls
    scope.post("/api/drills", async (req, reply) => {
      const parsed = DrillInput.safeParse(req.body);
      if (!parsed.success) return bad(reply, parsed.error);
      const { phone: to, scenarioId, verifyContactId } = parsed.data;
      const scenario = getScenario(scenarioId);
      if (!scenario) return bad(reply, "Unknown scenario");
      if (!features.calls) return bad(reply, "Phone calls aren't configured on this server yet. Use the text simulator instead.", 503);
      if (!isConsented(to)) return reply.code(403).send({ error: "Verify this phone number before sending it a practice call.", needsConsent: true });
      if (!drillLimiter(to) || !drillLimiter(`ip:${req.ip}`)) return reply.code(429).send({ error: "That's a lot of practice calls. Try again in a few minutes." });
      const verifyContact = verifyContactId ? getContact(verifyContactId) : null;
      if (verifyContactId && !verifyContact) return bad(reply, "Verification contact not found");

      const household = getHousehold();
      const call = createCall({ mode: "drill", scenarioId, fromNumber: config.TWILIO_PHONE_NUMBER ?? null, toNumber: to, status: "queued" });
      try {
        const sid = await placeCall({
          to,
          twiml: conversationRelayTwiml({
            role: "drill",
            params: { callId: call.id, scenarioId, ...(verifyContact ? { verifyContactId: verifyContact.id } : {}) },
            welcomeGreeting: lines.drillIntro(household.protectedName),
            greetingVoice: "guardian",
            partialPrompts: true,
            dtmf: true,
            hints: "guardian,earshot,gift card,social security",
          }),
          statusPath: `/twilio/call-status?callId=${call.id}`,
        });
        const updated = updateCall(call.id, { twilioSid: sid, status: "queued" });
        bus.publish({ type: "call.started", callId: call.id, call: updated });
        return updated;
      } catch (err) {
        updateCall(call.id, { status: "failed", endedAt: Date.now(), outcome: "failed" });
        log.error("drill call failed", err);
        return bad(reply, err instanceof Error ? err.message : "Could not place the call", 502);
      }
    });

    // call history and control
    scope.get("/api/calls", async () => listCalls(100));
    scope.get("/api/calls/:id", async (req, reply) => {
      const { id } = req.params as { id: string };
      const call = getCall(id);
      if (!call) return reply.code(404).send({ error: "Call not found" });
      return { call, events: listEvents(id), verifications: listVerifications(id), live: Boolean(getLiveCall(id)) };
    });
    scope.post("/api/calls/:id/hangup", async (req, reply) => {
      const call = getCall((req.params as { id: string }).id);
      if (!call) return reply.code(404).send({ error: "Call not found" });
      if (call.mode === "live" && getLiveCall(call.id)) await endConference(call.id);
      else if (call.twilioSid) await hangUp(call.twilioSid);
      return { ok: true };
    });
    scope.post("/api/calls/:id/hold", async (req, reply) => {
      const { id } = req.params as { id: string };
      const { hold } = z.object({ hold: z.boolean() }).parse(req.body ?? { hold: true });
      try {
        return { ok: await holdCaller(id, hold) };
      } catch (err) {
        return bad(reply, err, 502);
      }
    });
    scope.post("/api/calls/:id/drop-caller", async (req, reply) => {
      try {
        return { ok: await dropCaller((req.params as { id: string }).id) };
      } catch (err) {
        return bad(reply, err, 502);
      }
    });

    // blocking
    scope.get("/api/blocked", async () => listBlocked());
    scope.post("/api/blocked", async (req, reply) => {
      const parsed = z.object({ phone, reason: z.string().max(200).nullable().optional() }).safeParse(req.body);
      if (!parsed.success) return bad(reply, parsed.error);
      blockNumber(parsed.data.phone, parsed.data.reason ?? null);
      return { ok: true };
    });
    scope.delete("/api/blocked/:phone", async (req) => {
      unblockNumber(decodeURIComponent((req.params as { phone: string }).phone));
      return { ok: true };
    });
  });
}
