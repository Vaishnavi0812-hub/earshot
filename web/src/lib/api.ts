export type CallMode = "drill" | "live" | "sim" | "demo" | "advice";
export type CallStatus = "queued" | "ringing" | "in-progress" | "completed" | "failed" | "no-answer" | "busy" | "canceled";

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
  hasSafeWord: boolean;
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

export interface Scenario {
  id: string;
  title: string;
  summary: string;
  difficulty: "gentle" | "realistic" | "tough";
  isScam: boolean;
  claimKind: "family" | "institution";
  persona: string;
  /** drill: a practice scam call. advice: the second-opinion line. */
  mode?: "drill" | "advice";
}

export interface Status {
  features: { twilio: boolean; publicUrl: boolean; calls: boolean; verify: boolean; llm: boolean; auth: boolean };
  earshotNumber: string | null;
  publicUrl: string | null;
  allowedPrefixes: string;
  voices: { guardian: string; persona: string };
  inboundWebhook: string | null;
  smsWebhook: string | null;
}

export interface StoredEvent {
  at: number;
  type: string;
  payload: Record<string, unknown>;
}

export interface CallDetail {
  call: CallRecord;
  events: StoredEvent[];
  verifications: Verification[];
  live: boolean;
}

export type Speaker = "caller" | "protected" | "guardian" | "mixed" | "contact" | "system";

export interface TacticView {
  id: string;
  label: string;
  explanation: string;
}

export type LiveEvent =
  | { type: "hello"; at: number }
  | { type: "call.started" | "call.updated" | "call.ended"; callId: string; call: CallRecord }
  | { type: "transcript"; callId: string; speaker: Speaker; text: string; final: boolean; at: number; interrupted?: boolean }
  | { type: "risk"; callId: string; risk: number; stage: string; tactics: TacticView[]; source: "rules" | "model"; at: number }
  | { type: "guardian"; callId: string; kind: string; text: string; at: number }
  | { type: "verification"; callId: string; verification: Verification }
  | { type: "latency"; callId: string; metric: string; ms: number; at: number }
  | { type: "notice"; callId?: string; level: "info" | "warn" | "error"; text: string; at: number };

export class ApiError extends Error {
  readonly status: number;
  readonly body: Record<string, unknown>;
  constructor(message: string, status: number, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Can't reach the Earshot server. Check your connection.", 0);
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new CustomEvent("earshot:unauthorized"));
    throw new ApiError(typeof data.error === "string" ? data.error : `Request failed (${res.status})`, res.status, data);
  }
  return data as T;
}

export const api = {
  me: () => request<{ authenticated: boolean; authRequired: boolean }>("GET", "/api/me"),
  login: (code: string) => request<{ ok: true }>("POST", "/api/login", { code }),
  logout: () => request<{ ok: true }>("POST", "/api/logout"),
  status: () => request<Status>("GET", "/api/status"),

  household: () => request<Household>("GET", "/api/household"),
  saveHousehold: (patch: Partial<Omit<Household, "hasSafeWord">>) => request<Household>("PUT", "/api/household", patch),

  contacts: () => request<Contact[]>("GET", "/api/contacts"),
  addContact: (c: Omit<Contact, "id" | "createdAt">) => request<Contact>("POST", "/api/contacts", c),
  updateContact: (id: string, c: Omit<Contact, "id" | "createdAt">) => request<Contact>("PUT", `/api/contacts/${id}`, c),
  deleteContact: (id: string) => request<{ ok: true }>("DELETE", `/api/contacts/${id}`),

  scenarios: () => request<Scenario[]>("GET", "/api/scenarios"),
  seed: () => request<{ seed: string }>("GET", "/api/seed"),

  consent: (phone: string) => request<{ consented: boolean; method: "otp" | "operator" }>("GET", `/api/consent/${encodeURIComponent(phone)}`),
  consentStart: (phone: string) => request<{ method: "otp" | "operator"; consented: boolean }>("POST", "/api/consent/start", { phone }),
  consentCheck: (phone: string, code: string) => request<{ consented: true }>("POST", "/api/consent/check", { phone, code }),

  startDrill: (input: { phone: string; scenarioId: string; verifyContactId?: string | null }) => request<CallRecord>("POST", "/api/drills", input),

  calls: () => request<CallRecord[]>("GET", "/api/calls"),
  call: (id: string) => request<CallDetail>("GET", `/api/calls/${id}`),
  hangup: (id: string) => request<{ ok: true }>("POST", `/api/calls/${id}/hangup`),
  hold: (id: string, hold: boolean) => request<{ ok: boolean }>("POST", `/api/calls/${id}/hold`, { hold }),
  dropCaller: (id: string) => request<{ ok: boolean }>("POST", `/api/calls/${id}/drop-caller`),

  blocked: () => request<{ phone: string; reason: string | null; createdAt: number }[]>("GET", "/api/blocked"),
  block: (phone: string, reason?: string) => request<{ ok: true }>("POST", "/api/blocked", { phone, reason: reason ?? null }),
  unblock: (phone: string) => request<{ ok: true }>("DELETE", `/api/blocked/${encodeURIComponent(phone)}`),
};

export function wsUrl(path: string) {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}${path}`;
}
