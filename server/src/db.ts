import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";

export type CallMode = "drill" | "live" | "sim" | "demo" | "advice";
export type CallStatus = "queued" | "ringing" | "in-progress" | "completed" | "failed" | "no-answer" | "busy" | "canceled";

export interface CallRecord {
  id: string;
  mode: CallMode;
  scenarioId: string | null;
  fromNumber: string | null;
  toNumber: string | null;
  twilioSid: string | null;
  status: CallStatus;
  startedAt: number;
  endedAt: number | null;
  riskMax: number;
  outcome: string | null;
  score: number | null;
  summary: CallSummary | null;
  signals: CallerSignals | null;
}

export interface CallSummary {
  headline: string;
  redFlags: string[];
  whatWentWell: string[];
  nextTime: string[];
  scoreBreakdown?: { label: string; delta: number }[];
}

export interface CallerSignals {
  stirVerstat?: string | null;
  attestation?: "A" | "B" | "C" | "failed" | "none";
  lineType?: string | null;
  carrier?: string | null;
  callerName?: string | null;
  trustedContact?: string | null;
  blocked?: boolean;
  preRisk: number;
  notes: string[];
}

export interface Contact {
  id: string;
  name: string;
  relationship: string;
  phone: string;
  notify: boolean;
  verifier: boolean;
  createdAt: number;
}

export interface Household {
  protectedName: string;
  protectedPhone: string | null;
  safeWord: string | null;
  bankName: string | null;
  bankPhone: string | null;
  announceProtection: boolean;
}

export type VerificationStatus = "pending" | "dialing" | "ringing" | "in-progress" | "confirmed" | "denied" | "unreachable" | "no-contact" | "failed";

export interface Verification {
  id: string;
  callId: string;
  claimKind: "family" | "institution";
  claimText: string;
  contactId: string | null;
  contactName: string | null;
  officialNumber: string | null;
  channels: string[];
  status: VerificationStatus;
  detail: string | null;
  twilioSid: string | null;
  startedAt: number;
  resolvedAt: number | null;
}

const DEFAULT_HOUSEHOLD: Household = {
  protectedName: "Margaret",
  protectedPhone: null,
  safeWord: null,
  bankName: null,
  bankPhone: null,
  announceProtection: true,
};

let db: DatabaseSync;

export function openDatabase(path = config.DATABASE_PATH): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, relationship TEXT NOT NULL, phone TEXT NOT NULL,
      notify INTEGER NOT NULL DEFAULT 1, verifier INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY, mode TEXT NOT NULL, scenario_id TEXT, from_number TEXT, to_number TEXT,
      twilio_sid TEXT, status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER,
      risk_max INTEGER NOT NULL DEFAULT 0, outcome TEXT, score INTEGER, summary_json TEXT, signals_json TEXT
    );
    CREATE INDEX IF NOT EXISTS calls_started ON calls(started_at DESC);
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
      at INTEGER NOT NULL, type TEXT NOT NULL, payload_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_call ON events(call_id, id);
    CREATE TABLE IF NOT EXISTS verifications (
      id TEXT PRIMARY KEY, call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE, claim_kind TEXT NOT NULL,
      claim_text TEXT NOT NULL, contact_id TEXT, contact_name TEXT, official_number TEXT, channels_json TEXT NOT NULL,
      status TEXT NOT NULL, detail TEXT, twilio_sid TEXT, started_at INTEGER NOT NULL, resolved_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS consented_numbers (phone TEXT PRIMARY KEY, method TEXT NOT NULL, verified_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS blocked_numbers (phone TEXT PRIMARY KEY, reason TEXT, created_at INTEGER NOT NULL);
  `);
  return db;
}

function database(): DatabaseSync {
  if (!db) openDatabase();
  return db;
}

type Row = Record<string, unknown>;
const json = <T>(v: unknown): T | null => (typeof v === "string" && v.length ? (JSON.parse(v) as T) : null);

// ---------- settings ----------

export function getHousehold(): Household {
  const row = database().prepare("SELECT value FROM settings WHERE key = 'household'").get() as Row | undefined;
  return { ...DEFAULT_HOUSEHOLD, ...(json<Partial<Household>>(row?.value) ?? {}) };
}

/** Whether a household has ever been saved (as opposed to the defaults). */
export function hasSavedHousehold(): boolean {
  return Boolean(database().prepare("SELECT 1 FROM settings WHERE key = 'household'").get());
}

export function saveHousehold(patch: Partial<Household>): Household {
  const next = { ...getHousehold(), ...patch };
  database()
    .prepare("INSERT INTO settings (key, value) VALUES ('household', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(next));
  return next;
}

// ---------- contacts ----------

const toContact = (r: Row): Contact => ({
  id: String(r.id),
  name: String(r.name),
  relationship: String(r.relationship),
  phone: String(r.phone),
  notify: Boolean(r.notify),
  verifier: Boolean(r.verifier),
  createdAt: Number(r.created_at),
});

export function listContacts(): Contact[] {
  return (database().prepare("SELECT * FROM contacts ORDER BY created_at").all() as Row[]).map(toContact);
}

export function getContact(id: string): Contact | null {
  const r = database().prepare("SELECT * FROM contacts WHERE id = ?").get(id) as Row | undefined;
  return r ? toContact(r) : null;
}

export function findContactByPhone(phone: string): Contact | null {
  const r = database().prepare("SELECT * FROM contacts WHERE phone = ?").get(phone) as Row | undefined;
  return r ? toContact(r) : null;
}

export function upsertContact(input: Omit<Contact, "id" | "createdAt"> & { id?: string }): Contact {
  const id = input.id ?? randomUUID();
  const existing = input.id ? getContact(input.id) : null;
  database()
    .prepare(
      `INSERT INTO contacts (id, name, relationship, phone, notify, verifier, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, relationship = excluded.relationship, phone = excluded.phone,
       notify = excluded.notify, verifier = excluded.verifier`,
    )
    .run(id, input.name, input.relationship, input.phone, input.notify ? 1 : 0, input.verifier ? 1 : 0, existing?.createdAt ?? Date.now());
  return getContact(id)!;
}

export function deleteContact(id: string): boolean {
  return Number(database().prepare("DELETE FROM contacts WHERE id = ?").run(id).changes) > 0;
}

// ---------- calls ----------

const toCall = (r: Row): CallRecord => ({
  id: String(r.id),
  mode: r.mode as CallMode,
  scenarioId: (r.scenario_id as string) ?? null,
  fromNumber: (r.from_number as string) ?? null,
  toNumber: (r.to_number as string) ?? null,
  twilioSid: (r.twilio_sid as string) ?? null,
  status: r.status as CallStatus,
  startedAt: Number(r.started_at),
  endedAt: r.ended_at == null ? null : Number(r.ended_at),
  riskMax: Number(r.risk_max),
  outcome: (r.outcome as string) ?? null,
  score: r.score == null ? null : Number(r.score),
  summary: json<CallSummary>(r.summary_json),
  signals: json<CallerSignals>(r.signals_json),
});

export function createCall(input: { mode: CallMode; scenarioId?: string | null; fromNumber?: string | null; toNumber?: string | null; twilioSid?: string | null; signals?: CallerSignals | null; status?: CallStatus }): CallRecord {
  const id = randomUUID();
  database()
    .prepare(
      "INSERT INTO calls (id, mode, scenario_id, from_number, to_number, twilio_sid, status, started_at, signals_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(id, input.mode, input.scenarioId ?? null, input.fromNumber ?? null, input.toNumber ?? null, input.twilioSid ?? null, input.status ?? "queued", Date.now(), input.signals ? JSON.stringify(input.signals) : null);
  return getCall(id)!;
}

export function getCall(id: string): CallRecord | null {
  const r = database().prepare("SELECT * FROM calls WHERE id = ?").get(id) as Row | undefined;
  return r ? toCall(r) : null;
}

export function findCallByTwilioSid(sid: string): CallRecord | null {
  const r = database().prepare("SELECT * FROM calls WHERE twilio_sid = ?").get(sid) as Row | undefined;
  return r ? toCall(r) : null;
}

export function listCalls(limit = 50): CallRecord[] {
  return (database().prepare("SELECT * FROM calls WHERE mode != 'demo' ORDER BY started_at DESC LIMIT ?").all(limit) as Row[]).map(toCall);
}

/** Public demo calls are throwaway: delete them, with their events and checks, once they're old. */
export function pruneDemoCalls(olderThanMs: number): number {
  const cutoff = Date.now() - olderThanMs;
  const db = database();
  const where = "SELECT id FROM calls WHERE mode = 'demo' AND started_at < ?";
  db.prepare(`DELETE FROM events WHERE call_id IN (${where})`).run(cutoff);
  db.prepare(`DELETE FROM verifications WHERE call_id IN (${where})`).run(cutoff);
  return Number(db.prepare("DELETE FROM calls WHERE mode = 'demo' AND started_at < ?").run(cutoff).changes);
}

export function updateCall(id: string, patch: Partial<Omit<CallRecord, "id">>): CallRecord | null {
  const map: Record<string, [string, (v: unknown) => unknown]> = {
    status: ["status", (v) => v],
    twilioSid: ["twilio_sid", (v) => v],
    endedAt: ["ended_at", (v) => v],
    riskMax: ["risk_max", (v) => Math.round(Number(v))],
    outcome: ["outcome", (v) => v],
    score: ["score", (v) => (v == null ? null : Math.round(Number(v)))],
    summary: ["summary_json", (v) => (v == null ? null : JSON.stringify(v))],
    signals: ["signals_json", (v) => (v == null ? null : JSON.stringify(v))],
    fromNumber: ["from_number", (v) => v],
    toNumber: ["to_number", (v) => v],
  };
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const m = map[key];
    if (!m) continue;
    sets.push(`${m[0]} = ?`);
    values.push(m[1](value) as string | number | null);
  }
  if (sets.length) database().prepare(`UPDATE calls SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
  return getCall(id);
}

export function addEvent(callId: string, type: string, payload: unknown, at = Date.now()) {
  database().prepare("INSERT INTO events (call_id, at, type, payload_json) VALUES (?, ?, ?, ?)").run(callId, at, type, JSON.stringify(payload));
}

export function listEvents(callId: string): { at: number; type: string; payload: unknown }[] {
  return (database().prepare("SELECT at, type, payload_json FROM events WHERE call_id = ? ORDER BY id").all(callId) as Row[]).map((r) => ({
    at: Number(r.at),
    type: String(r.type),
    payload: json(r.payload_json),
  }));
}

// ---------- verifications ----------

const toVerification = (r: Row): Verification => ({
  id: String(r.id),
  callId: String(r.call_id),
  claimKind: r.claim_kind as Verification["claimKind"],
  claimText: String(r.claim_text),
  contactId: (r.contact_id as string) ?? null,
  contactName: (r.contact_name as string) ?? null,
  officialNumber: (r.official_number as string) ?? null,
  channels: json<string[]>(r.channels_json) ?? [],
  status: r.status as VerificationStatus,
  detail: (r.detail as string) ?? null,
  twilioSid: (r.twilio_sid as string) ?? null,
  startedAt: Number(r.started_at),
  resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at),
});

export function createVerification(input: Omit<Verification, "id" | "startedAt" | "resolvedAt" | "twilioSid" | "detail"> & { detail?: string | null }): Verification {
  const id = randomUUID();
  database()
    .prepare(
      `INSERT INTO verifications (id, call_id, claim_kind, claim_text, contact_id, contact_name, official_number, channels_json, status, detail, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, input.callId, input.claimKind, input.claimText, input.contactId, input.contactName, input.officialNumber, JSON.stringify(input.channels), input.status, input.detail ?? null, Date.now());
  return getVerification(id)!;
}

export function getVerification(id: string): Verification | null {
  const r = database().prepare("SELECT * FROM verifications WHERE id = ?").get(id) as Row | undefined;
  return r ? toVerification(r) : null;
}

export function listVerifications(callId: string): Verification[] {
  return (database().prepare("SELECT * FROM verifications WHERE call_id = ? ORDER BY started_at").all(callId) as Row[]).map(toVerification);
}

export function updateVerification(id: string, patch: Partial<Pick<Verification, "status" | "detail" | "twilioSid" | "channels" | "resolvedAt">>): Verification | null {
  const v = getVerification(id);
  if (!v) return null;
  const next = { ...v, ...patch };
  database()
    .prepare("UPDATE verifications SET status = ?, detail = ?, twilio_sid = ?, channels_json = ?, resolved_at = ? WHERE id = ?")
    .run(next.status, next.detail, next.twilioSid, JSON.stringify(next.channels), next.resolvedAt, id);
  return getVerification(id);
}

// ---------- consent & blocking ----------

export function markConsented(phone: string, method: string) {
  database()
    .prepare("INSERT INTO consented_numbers (phone, method, verified_at) VALUES (?, ?, ?) ON CONFLICT(phone) DO UPDATE SET method = excluded.method, verified_at = excluded.verified_at")
    .run(phone, method, Date.now());
}

export function isConsented(phone: string): boolean {
  return Boolean(database().prepare("SELECT 1 FROM consented_numbers WHERE phone = ?").get(phone));
}

export function blockNumber(phone: string, reason: string | null) {
  database()
    .prepare("INSERT INTO blocked_numbers (phone, reason, created_at) VALUES (?, ?, ?) ON CONFLICT(phone) DO UPDATE SET reason = excluded.reason")
    .run(phone, reason, Date.now());
}

export function unblockNumber(phone: string) {
  database().prepare("DELETE FROM blocked_numbers WHERE phone = ?").run(phone);
}

export function isBlocked(phone: string): boolean {
  return Boolean(database().prepare("SELECT 1 FROM blocked_numbers WHERE phone = ?").get(phone));
}

export function listBlocked(): { phone: string; reason: string | null; createdAt: number }[] {
  return (database().prepare("SELECT * FROM blocked_numbers ORDER BY created_at DESC").all() as Row[]).map((r) => ({
    phone: String(r.phone),
    reason: (r.reason as string) ?? null,
    createdAt: Number(r.created_at),
  }));
}
