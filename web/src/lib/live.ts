import { useEffect, useSyncExternalStore } from "react";
import { wsUrl, type CallRecord, type LiveEvent, type Speaker, type StoredEvent, type TacticView, type Verification } from "./api";

export interface Line {
  id: string;
  speaker: Speaker;
  text: string;
  at: number;
  kind?: string;
  interrupted?: boolean;
}

export interface CallState {
  call: CallRecord | null;
  lines: Line[];
  partial: Partial<Record<Speaker, string>>;
  risk: number;
  riskHistory: { at: number; risk: number }[];
  stage: string;
  tactics: TacticView[];
  verifications: Record<string, Verification>;
  latency: Record<string, number>;
  notices: { level: string; text: string; at: number }[];
}

export type FeedStatus = "connecting" | "open" | "closed" | "unauthorized";

export const emptyCall = (): CallState => ({
  call: null,
  lines: [],
  partial: {},
  risk: 0,
  riskHistory: [],
  stage: "opening",
  tactics: [],
  verifications: {},
  latency: {},
  notices: [],
});

let seq = 0;

/** Applies one event to a call's state. Shared by the live feed and by history replay. */
export function reduceCall(state: CallState, e: LiveEvent): CallState {
  switch (e.type) {
    case "call.started":
    case "call.updated":
    case "call.ended":
      return { ...state, call: e.call };
    case "transcript": {
      if (!e.final) return { ...state, partial: { ...state.partial, [e.speaker]: e.text } };
      const partial = { ...state.partial };
      delete partial[e.speaker];
      const line: Line = { id: `l${++seq}`, speaker: e.speaker, text: e.text, at: e.at, interrupted: e.interrupted };
      return { ...state, partial, lines: [...state.lines, line].slice(-400) };
    }
    case "risk":
      return {
        ...state,
        risk: e.risk,
        stage: e.stage,
        tactics: e.tactics.length ? mergeTactics(state.tactics, e.tactics) : state.tactics,
        riskHistory: [...state.riskHistory, { at: e.at, risk: e.risk }].slice(-300),
      };
    case "guardian": {
      // Spoken guardian lines arrive as transcripts; this event carries the kind for styling.
      const last = [...state.lines].reverse().find((l) => l.speaker === "guardian" && l.text === e.text && !l.kind);
      if (last) return { ...state, lines: state.lines.map((l) => (l === last ? { ...l, kind: e.kind } : l)) };
      return { ...state, lines: [...state.lines, { id: `l${++seq}`, speaker: "guardian", text: e.text, at: e.at, kind: e.kind }] };
    }
    case "verification":
      return { ...state, verifications: { ...state.verifications, [e.verification.id]: e.verification } };
    case "latency":
      return { ...state, latency: { ...state.latency, [e.metric]: e.ms } };
    case "notice":
      return { ...state, notices: [...state.notices, { level: e.level, text: e.text, at: e.at }].slice(-20) };
    default:
      return state;
  }
}

function mergeTactics(prev: TacticView[], next: TacticView[]) {
  const map = new Map(prev.map((t) => [t.id, t]));
  for (const t of next) map.set(t.id, t);
  return [...map.values()];
}

/** Rebuilds call state from persisted events (history view). */
export function replayEvents(call: CallRecord, events: StoredEvent[], verifications: Verification[]): CallState {
  let state: CallState = { ...emptyCall(), call };
  for (const ev of events) {
    const p = ev.payload;
    if (ev.type === "transcript") {
      state = reduceCall(state, {
        type: "transcript",
        callId: call.id,
        speaker: p.speaker as Speaker,
        text: String(p.text ?? ""),
        final: true,
        at: ev.at,
        interrupted: Boolean(p.interrupted),
      });
    } else if (ev.type === "guardian") {
      state = reduceCall(state, { type: "guardian", callId: call.id, kind: String(p.kind ?? ""), text: String(p.text ?? ""), at: ev.at });
    } else if (ev.type === "risk") {
      const raw = Array.isArray(p.tactics) ? (p.tactics as (string | TacticView)[]) : [];
      state = reduceCall(state, {
        type: "risk",
        callId: call.id,
        risk: Number(p.risk ?? 0),
        stage: String(p.stage ?? ""),
        tactics: raw.map((t) => (typeof t === "string" ? { id: t, label: tacticLabel(t), explanation: "" } : t)),
        source: (p.source as "rules" | "model") ?? "rules",
        at: ev.at,
      });
    }
  }
  for (const v of verifications) state.verifications[v.id] = v;
  return state;
}

export function tacticLabel(id: string) {
  return id.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

// ---------- shared live feed ----------

type Snapshot = { status: FeedStatus; calls: Record<string, CallState>; order: string[]; version: number };

let snapshot: Snapshot = { status: "closed", calls: {}, order: [], version: 0 };
const listeners = new Set<() => void>();
let socket: WebSocket | null = null;
let retry = 0;
let refs = 0;
let reconnectTimer: number | undefined;

function emit(next: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...next, version: snapshot.version + 1 };
  listeners.forEach((l) => l());
}

function handle(e: LiveEvent) {
  if (e.type === "hello") return;
  const callId = "callId" in e ? e.callId : undefined;
  if (!callId) return;
  const prev = snapshot.calls[callId] ?? emptyCall();
  const next = reduceCall(prev, e);
  const order = snapshot.order.includes(callId) ? snapshot.order : [callId, ...snapshot.order].slice(0, 30);
  emit({ calls: { ...snapshot.calls, [callId]: next }, order });
}

function connect() {
  if (socket) return;
  emit({ status: "connecting" });
  const ws = new WebSocket(wsUrl("/ws/live"));
  socket = ws;
  ws.onopen = () => {
    retry = 0;
    emit({ status: "open" });
  };
  ws.onmessage = (m) => {
    try {
      handle(JSON.parse(String(m.data)) as LiveEvent);
    } catch {
      /* ignore malformed frames */
    }
  };
  ws.onclose = (ev) => {
    socket = null;
    if (ev.code === 4401) {
      emit({ status: "unauthorized" });
      return;
    }
    emit({ status: "closed" });
    if (refs > 0) {
      const delay = Math.min(15_000, 600 * 2 ** retry++);
      reconnectTimer = window.setTimeout(connect, delay);
    }
  };
}

export function seedCall(call: CallRecord) {
  const prev = snapshot.calls[call.id] ?? emptyCall();
  const order = snapshot.order.includes(call.id) ? snapshot.order : [call.id, ...snapshot.order];
  emit({ calls: { ...snapshot.calls, [call.id]: { ...prev, call } }, order });
}

export function useLiveFeed() {
  useEffect(() => {
    refs++;
    connect();
    return () => {
      refs--;
      if (refs === 0) {
        window.clearTimeout(reconnectTimer);
        socket?.close();
        socket = null;
      }
    };
  }, []);
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}

export const isActive = (c: CallRecord | null | undefined) => Boolean(c && !c.endedAt && ["queued", "ringing", "in-progress"].includes(c.status));
