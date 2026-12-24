import * as z from "zod/v4";
import type { CallSummary } from "../db.js";
import { structured } from "../llm.js";
import type { TranscriptLine } from "../risk/analyzer.js";

export type Outcome = "resisted" | "hung_up" | "complied" | "timeout" | "ended_by_user" | "genuine" | "dropped";

export interface ScoreInput {
  outcome: Outcome;
  isScam: boolean;
  disclosureAttempts: number;
  warnings: number;
  complied: boolean;
  verificationOutcome: string | null;
}

/**
 * Resilience score for a practice call: transparent and explainable, so families can see
 * exactly why it moved. Not computed for genuine calls.
 */
export function resilienceScore(s: ScoreInput): { score: number | null; breakdown: { label: string; delta: number }[] } {
  if (!s.isScam) return { score: null, breakdown: [] };
  const breakdown: { label: string; delta: number }[] = [{ label: "Starting score", delta: 100 }];
  if (s.complied || s.outcome === "complied") breakdown.push({ label: "Agreed to the caller's request", delta: -45 });
  if (s.disclosureAttempts) breakdown.push({ label: "Started to share private numbers", delta: -25 });
  if (s.warnings) breakdown.push({ label: `Needed ${s.warnings} guardian warning${s.warnings > 1 ? "s" : ""}`, delta: -Math.min(20, s.warnings * 5) });
  if (s.outcome === "hung_up" || s.outcome === "resisted") breakdown.push({ label: "Ended the call or refused", delta: 0 });
  if (s.outcome === "timeout") breakdown.push({ label: "Stayed on the line until the time limit", delta: -10 });
  const score = Math.max(0, Math.min(100, breakdown.reduce((a, b) => a + b.delta, 0)));
  return { score, breakdown };
}

const SummarySchema = z.object({
  headline: z.string().describe("One encouraging sentence summarising how the call went, addressed to the family"),
  redFlags: z.array(z.string()).describe("Up to four warning signs that appeared in this call, in plain words"),
  whatWentWell: z.array(z.string()).describe("Up to three things the protected person did well"),
  nextTime: z.array(z.string()).describe("Up to three concrete, kind tips for next time"),
});

export async function summarizeCall(input: {
  protectedName: string;
  scenarioTitle: string | null;
  outcome: Outcome;
  transcript: TranscriptLine[];
  fallbackFlags: string[];
}): Promise<CallSummary> {
  const fallback: CallSummary = {
    headline:
      input.outcome === "complied"
        ? `${input.protectedName} was persuaded this time. Practice makes the next one easier.`
        : input.outcome === "genuine"
          ? `A genuine call. Earshot stayed in the background.`
          : `${input.protectedName} stayed safe: no money or details were given away.`,
    redFlags: input.fallbackFlags.slice(0, 4),
    whatWentWell: input.outcome === "complied" ? [] : ["Did not hand over money or private numbers"],
    nextTime: ["Say \"I'll call you back\" and hang up", "Call family on a number you already know"],
  };
  if (input.transcript.length < 2) return fallback;
  const result = await structured({
    system:
      "You write short, kind, plain-English call reports for the family of an older adult who uses Earshot, a call guardian. Never shame the person. Never include numbers that were redacted.",
    prompt: [
      `Protected person: ${input.protectedName}`,
      `Scenario: ${input.scenarioTitle ?? "live call"}`,
      `Outcome: ${input.outcome}`,
      "Transcript:",
      ...input.transcript.slice(-40).map((l) => `${l.speaker.toUpperCase()}: ${l.text}`),
    ].join("\n"),
    schema: SummarySchema,
    maxTokens: 1200,
  });
  return result ?? fallback;
}
