import * as z from "zod/v4";
import { structured } from "../llm.js";
import { TACTICS, type TacticHit } from "./rules.js";

export const AnalysisSchema = z.object({
  risk: z.number().int().min(0).max(100).describe("Probability-like 0-100 score that this call is a scam, given everything so far"),
  stage: z
    .enum(["opening", "trust_building", "pressure", "request", "extraction", "resolved"])
    .describe("Where the caller is in a typical scam script"),
  tactics: z.array(z.string()).describe(`Tactic ids observed so far. Use these ids when they fit: ${TACTICS.map((t) => t.id).join(", ")}`),
  claim: z
    .object({
      kind: z.enum(["none", "family", "institution"]),
      who: z.string().describe("The identity the caller claims, as they said it, e.g. 'grandson Jake' or 'bank fraud department'. Empty when kind is none"),
      relationship: z.string().describe("Claimed relationship to the protected person (grandson, daughter, nephew...), empty if not family"),
      organization: z.string().describe("Claimed organization type for institution claims: bank, tax, social_security, medicare, police, tech_support, utility, other. Empty otherwise"),
    })
    .describe("The identity the CALLER claims. Never the protected person"),
  complied: z.boolean().describe("True if the protected person has agreed to pay, buy cards, install software or share sensitive information"),
  resisted: z.boolean().describe("True if the protected person has clearly refused, questioned the caller, or said they will verify independently"),
  action: z.enum(["none", "nudge", "warn", "verify", "timeout", "end_call"]).describe("What the guardian should do now"),
  whisper: z
    .string()
    .describe("If action is not none: one or two short, calm, plain-English sentences the guardian should say privately to the protected person, addressing them by name. No jargon. Max 35 words. Empty if action is none"),
  rationale: z.string().describe("One sentence for the family dashboard explaining the assessment"),
});

export type Analysis = z.infer<typeof AnalysisSchema>;

export interface TranscriptLine {
  speaker: "caller" | "protected" | "guardian" | "mixed";
  text: string;
}

const SYSTEM = `You are the risk engine inside Earshot, a call guardian that protects older adults from phone scams.
You read a live, already-redacted phone transcript and assess the CALLER.

Principles:
- Judge the conversation, not the voice. Voices can be cloned.
- Identity claims are hypotheses. When the caller claims to be a family member or an institution, report it in "claim" so it can be verified out of band; prefer action "verify" for a new claim when any pressure, money or secrecy is involved.
- Benign calls are common. Family members asking how someone is, appointment reminders and friendly chats are not scams. Keep risk low unless there are real tactics. False alarms erode trust.
- Escalate when you see payment by gift card, crypto, wire or courier; secrecy; threats; requests for numbers or codes; remote access; prizes with fees.
- "timeout" means the protected person needs a private pause away from the caller (high pressure, about to comply). "end_call" means the evidence is overwhelming.
- The whisper is spoken aloud to an older adult mid-call. Calm, kind, short, concrete. Lower their stress: never shout or say "danger". Give them a simple next step or an exit line such as "I'll call you back."
- In transcripts labelled "mixed", the speaker is unknown because both voices share one audio channel; infer roles from content.`;

export async function analyzeConversation(input: {
  protectedName: string;
  transcript: TranscriptLine[];
  ruleHits: TacticHit[];
  verificationNotes: string[];
  signal?: AbortSignal;
}): Promise<Analysis | null> {
  const lines = input.transcript.slice(-24).map((l) => `${l.speaker.toUpperCase()}: ${l.text}`);
  const prompt = [
    `Protected person: ${input.protectedName}`,
    `Rule-engine tactic hits so far: ${input.ruleHits.length ? [...new Set(input.ruleHits.map((h) => h.id))].join(", ") : "none"}`,
    input.verificationNotes.length ? `Out-of-band verification so far: ${input.verificationNotes.join(" | ")}` : "Out-of-band verification so far: none",
    "",
    "Transcript (oldest first):",
    ...lines,
  ].join("\n");
  return structured({ system: SYSTEM, prompt, schema: AnalysisSchema, maxTokens: 4000, signal: input.signal });
}
