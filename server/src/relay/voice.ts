import { config } from "../config.js";
import type { RelayTransport } from "./protocol.js";

export type VoiceId = "guardian" | "persona";

const langFor = (voice: VoiceId) => (voice === "guardian" ? config.GUARDIAN_LANGUAGE : config.PERSONA_LANGUAGE);

/** Rough playback estimate: ~2.7 spoken words per second plus a little slack. */
export const estimateSpeechMs = (text: string) => Math.round((text.trim().split(/\s+/).length / 2.7) * 1000) + 400;

const CONTROL_TAGS = ["HANGUP", "COMPLIED"] as const;
export type ControlTag = (typeof CONTROL_TAGS)[number];

/**
 * Removes [HANGUP]/[COMPLIED] control tags from a token stream without delaying ordinary
 * text: only a fragment that starts with "[" is held back until the tag closes.
 */
export class TagFilter {
  private held = "";
  readonly tags = new Set<ControlTag>();

  push(fragment: string): string {
    let out = "";
    for (const ch of fragment) {
      if (this.held) {
        this.held += ch;
        if (ch === "]") {
          const name = this.held.slice(1, -1).trim().toUpperCase();
          if ((CONTROL_TAGS as readonly string[]).includes(name)) this.tags.add(name as ControlTag);
          else out += this.held;
          this.held = "";
        } else if (this.held.length > 14) {
          out += this.held;
          this.held = "";
        }
      } else if (ch === "[") this.held = "[";
      else out += ch;
    }
    return out;
  }

  flush(): string {
    const rest = this.held;
    this.held = "";
    return rest;
  }
}

/** Speaks through Conversation Relay as either voice, tracking roughly when playback ends. */
export class VoiceOut {
  private speakingUntil = 0;
  private closed = false;

  constructor(private readonly transport: RelayTransport) {}

  /** Milliseconds until the agent is expected to stop talking. */
  remainingMs(): number {
    return Math.max(0, this.speakingUntil - Date.now());
  }

  /** Conversation Relay reported the agent stopped speaking (speaker events). */
  markSilent() {
    this.speakingUntil = Date.now();
  }

  say(text: string, voice: VoiceId, opts: { interruptible?: boolean; preemptible?: boolean } = {}) {
    if (this.closed || !text.trim()) return;
    this.transport.send({ type: "text", token: text, last: true, lang: langFor(voice), interruptible: opts.interruptible ?? true, preemptible: opts.preemptible ?? false });
    this.speakingUntil = Math.max(Date.now(), this.speakingUntil) + estimateSpeechMs(text);
  }

  /** Starts a streamed reply. Returns functions to push fragments and to finish. */
  stream(voice: VoiceId, opts: { interruptible?: boolean; preemptible?: boolean } = {}) {
    const filter = new TagFilter();
    let spoken = "";
    let sentAny = false;
    const send = (token: string, last: boolean) => {
      if (this.closed) return;
      if (!token && !last) return;
      if (!token && last && !sentAny) return;
      this.transport.send({ type: "text", token, last, lang: langFor(voice), interruptible: opts.interruptible ?? true, preemptible: opts.preemptible ?? false });
      sentAny = true;
    };
    return {
      push: (fragment: string) => {
        const clean = filter.push(fragment);
        spoken += clean;
        send(clean, false);
      },
      end: () => {
        const rest = filter.flush();
        spoken += rest;
        send(rest, true);
        this.speakingUntil = Math.max(Date.now(), this.speakingUntil) + estimateSpeechMs(spoken);
        return { spoken: spoken.trim(), tags: filter.tags };
      },
      get spoken() {
        return spoken;
      },
      get sentAny() {
        return sentAny;
      },
    };
  }

  end(handoff?: Record<string, unknown>) {
    if (this.closed) return;
    this.transport.send({ type: "end", ...(handoff ? { handoffData: JSON.stringify(handoff) } : {}) });
    this.closed = true;
  }

  get isClosed() {
    return this.closed;
  }
}
