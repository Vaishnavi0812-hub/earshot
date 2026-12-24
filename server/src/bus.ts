import { EventEmitter } from "node:events";

/** Events streamed to the dashboard. Every payload is already redacted. */
export type LiveEvent =
  | { type: "call.started"; callId: string; call: unknown }
  | { type: "call.updated"; callId: string; call: unknown }
  | { type: "call.ended"; callId: string; call: unknown }
  | { type: "transcript"; callId: string; speaker: Speaker; text: string; final: boolean; at: number; interrupted?: boolean }
  | { type: "risk"; callId: string; risk: number; stage: string; tactics: TacticView[]; source: "rules" | "model"; at: number }
  | { type: "guardian"; callId: string; kind: string; text: string; at: number }
  | { type: "verification"; callId: string; verification: unknown }
  | { type: "latency"; callId: string; metric: string; ms: number; at: number }
  | { type: "notice"; callId?: string; level: "info" | "warn" | "error"; text: string; at: number };

export type Speaker = "caller" | "protected" | "guardian" | "mixed" | "contact" | "system";

export interface TacticView {
  id: string;
  label: string;
  explanation: string;
}

class Bus extends EventEmitter {
  publish(event: LiveEvent) {
    this.emit("event", event);
  }
  subscribe(fn: (event: LiveEvent) => void): () => void {
    this.on("event", fn);
    return () => this.off("event", fn);
  }
}

export const bus = new Bus();
bus.setMaxListeners(200);
