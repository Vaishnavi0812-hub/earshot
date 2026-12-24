/** Messages exchanged with Twilio Conversation Relay over its WebSocket. */

export interface SetupMessage {
  type: "setup";
  sessionId: string;
  callSid: string;
  accountSid?: string;
  from: string;
  to: string;
  direction?: string;
  callType?: string;
  callStatus?: string;
  customParameters?: Record<string, string>;
  connectionType?: "initial" | "reconnect";
  reconnectAttempt?: number;
}

export interface PromptMessage {
  type: "prompt";
  voicePrompt: string;
  lang?: string;
  last: boolean;
  turnState?: "start" | "interim" | "end";
}

export interface InterruptMessage {
  type: "interrupt";
  utteranceUntilInterrupt: string;
  durationUntilInterruptMs: number;
}

export interface DtmfMessage {
  type: "dtmf";
  digit: string;
}

export interface InfoMessage {
  type: "info";
  name: string;
  value?: unknown;
}

export interface ErrorMessage {
  type: "error";
  description: string;
}

export type InboundMessage = SetupMessage | PromptMessage | InterruptMessage | DtmfMessage | InfoMessage | ErrorMessage;

export interface TextToken {
  type: "text";
  token: string;
  last: boolean;
  lang?: string;
  interruptible?: boolean;
  preemptible?: boolean;
}

export type OutboundMessage =
  | TextToken
  | { type: "play"; source: string; loop?: number; preemptible?: boolean; interruptible?: boolean }
  | { type: "sendDigits"; digits: string }
  | { type: "language"; ttsLanguage?: string; transcriptionLanguage?: string }
  | { type: "config"; language?: unknown; session?: Record<string, unknown> }
  | { type: "end"; handoffData?: string };

/** Anything that can carry Conversation Relay messages: the real Twilio socket or the simulator. */
export interface RelayTransport {
  readonly kind: "twilio" | "simulator";
  send(message: OutboundMessage): void;
  close(): void;
}

export function parseInbound(raw: string): InboundMessage | null {
  try {
    const msg = JSON.parse(raw) as { type?: unknown };
    if (typeof msg?.type !== "string") return null;
    return msg as InboundMessage;
  } catch {
    return null;
  }
}
