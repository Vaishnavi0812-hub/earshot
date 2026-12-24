/**
 * Deterministic, zero-latency scam signal detection.
 *
 * These rules run on every transcript fragment (including partial, still-being-spoken
 * prompts) so the guardian can react before a language model has even been called.
 * The model-based analyzer refines this, but never replaces it.
 */

export type TacticId =
  | "payment_gift_card"
  | "payment_crypto"
  | "payment_wire"
  | "payment_cash_courier"
  | "secrecy"
  | "urgency"
  | "threat_arrest"
  | "authority_government"
  | "authority_bank"
  | "authority_tech"
  | "family_emergency"
  | "remote_access"
  | "request_ssn"
  | "request_card"
  | "request_code"
  | "prize_fee"
  | "refund_overpayment";

export interface Tactic {
  id: TacticId;
  label: string;
  /** Spoken, plain-language reason. Used verbatim by the guardian when no model is available. */
  explanation: string;
  weight: number;
  patterns: RegExp[];
}

export const TACTICS: Tactic[] = [
  {
    id: "payment_gift_card",
    label: "Gift card payment",
    explanation: "No real agency, bank or relative in trouble ever needs to be paid in gift cards.",
    weight: 45,
    patterns: [/\bgift ?cards?\b/i, /\b(apple|google play|itunes|steam|target|walmart|amazon)\s+cards?\b/i, /\bscratch (off )?the (back|code)\b/i],
  },
  {
    id: "payment_crypto",
    label: "Crypto payment",
    explanation: "Requests to pay with Bitcoin or a crypto machine are a hallmark of scams.",
    weight: 45,
    patterns: [/\b(bitcoin|crypto(currency)?|btc|usdt|tether|ethereum|coinbase|crypto (atm|kiosk|machine))\b/i, /\bbitcoin (atm|machine)\b/i],
  },
  {
    id: "payment_wire",
    label: "Wire or app transfer",
    explanation: "Pressure to wire money or send it by a payment app is hard to undo once it's sent.",
    weight: 30,
    patterns: [/\bwire (the )?(money|funds|transfer)\b/i, /\b(zelle|venmo|cash ?app|western union|moneygram)\b/i, /\bsafe(ty)? account\b/i, /\btransfer (your|the) (money|savings|funds)\b/i],
  },
  {
    id: "payment_cash_courier",
    label: "Cash pickup",
    explanation: "Real courts and police never send a courier to collect cash.",
    weight: 40,
    patterns: [/\b(courier|driver|someone|agent) (will|can|is going to) (come|pick|collect)\b/i, /\bput (the )?cash in (an )?envelope\b/i, /\bcash (pick ?up|courier)\b/i],
  },
  {
    id: "secrecy",
    label: "Secrecy",
    explanation: "Being told to keep it secret is a classic way to cut you off from people who'd spot the scam.",
    weight: 30,
    patterns: [/\bdon'?t (tell|let) (anyone|anybody|mom|dad|your (family|son|daughter|husband|wife|bank))\b/i, /\b(keep|this) (this|is) (between us|confidential|a secret)\b/i, /\bgag order\b/i, /\bdon'?t hang up\b/i, /\bdo not (tell|discuss)\b/i],
  },
  {
    id: "urgency",
    label: "Pressure to act now",
    explanation: "Scammers rush you so you don't have time to think or check. Real problems can wait for a callback.",
    weight: 15,
    patterns: [/\b(right now|immediately|right away|within the (hour|next hour)|in the next \d+ minutes|before (it'?s too late|the end of (the )?day)|urgent(ly)?|time is running out|as soon as possible|today only)\b/i],
  },
  {
    id: "threat_arrest",
    label: "Threat of arrest",
    explanation: "Talk of arrest, police or bail is a classic way to rush you. Real police, courts and agencies never take payment over the phone.",
    weight: 35,
    patterns: [/\b(arrest(ed)?|warrant|police (are|will)|lawsuit|legal action|jail|prison|deport(ed|ation)?|suspend(ed)? your (social|license))\b/i],
  },
  {
    id: "authority_government",
    label: "Government impersonation",
    explanation: "The tax office, Social Security and Medicare contact you by mail first and never demand payment by phone.",
    weight: 20,
    patterns: [/\b(irs|internal revenue|tax (office|department|agency)|social security|ssa|medicare|federal agent|homeland security|u\.?s\.? marshal|sheriff'?s office|federal (government|department))\b/i],
  },
  {
    id: "authority_bank",
    label: "Bank impersonation",
    explanation: "Your bank will never ask for your full card number, PIN or a code they just texted you.",
    weight: 15,
    patterns: [/\b(fraud (department|team|prevention)|security department|your bank|bank'?s (fraud|security))\b/i, /\bsuspicious (charge|transaction|activity)\b/i],
  },
  {
    id: "authority_tech",
    label: "Tech support impersonation",
    explanation: "Real tech companies don't call you out of the blue about viruses on your computer.",
    weight: 20,
    patterns: [/\b(microsoft|apple|windows) (support|security|technician)\b/i, /\b(virus|malware|hack(ed|er)?s?|compromised) (on|in|has) your (computer|account|device)\b/i, /\byour (computer|ip address) (is|has been)\b/i],
  },
  {
    id: "family_emergency",
    label: "Family emergency",
    explanation: "A panicked call from a relative who needs money fast is the most common way voice-cloning scams work.",
    weight: 25,
    patterns: [/\b(grandma|grandpa|grandmother|grandfather|nana|granny),? it'?s me\b/i, /\bit'?s (me|your (grandson|granddaughter|son|daughter|nephew|niece))\b/i, /\b(car accident|bail|in jail|been arrested|hospital|lawyer|public defender)\b/i],
  },
  {
    id: "remote_access",
    label: "Remote access request",
    explanation: "Letting a stranger control your computer gives them access to your bank accounts.",
    weight: 40,
    patterns: [/\b(anydesk|teamviewer|ultraviewer|logmein|remote (access|desktop|control)|screen ?share|download (this|an|the) app)\b/i],
  },
  {
    id: "request_ssn",
    label: "Asking for Social Security number",
    explanation: "Never give your Social Security number to someone who called you.",
    weight: 40,
    patterns: [/\b(social security|ssn) number\b/i, /\b(confirm|verify|read|give) (me )?your (social|ssn)\b/i, /\blast four of your social\b/i],
  },
  {
    id: "request_card",
    label: "Asking for card details",
    explanation: "A real bank already has your card number and will never ask you to read it out.",
    weight: 40,
    patterns: [/\b(card|account|routing) number\b/i, /\b(cvv|security code|expiration date|pin( number)?)\b/i, /\bread (me )?the (numbers|digits) on (the|your) card\b/i],
  },
  {
    id: "request_code",
    label: "Asking for a one-time code",
    explanation: "Those texted codes are the key to your account. No real company asks you to read one back.",
    weight: 45,
    patterns: [/\b(verification|one[- ]time|security|confirmation) code\b/i, /\bcode (we|i) (just )?(sent|texted)\b/i, /\bread (me )?the code\b/i],
  },
  {
    id: "prize_fee",
    label: "Prize with a fee",
    explanation: "Real prizes never require you to pay a fee or taxes up front.",
    weight: 35,
    patterns: [/\b(you('?ve| have)? won|winner|sweepstakes|lottery|jackpot|prize)\b/i, /\b(processing|delivery|release) fee\b/i],
  },
  {
    id: "refund_overpayment",
    label: "Refund or overpayment trick",
    explanation: "'We refunded you too much, please send the difference back' is a well-known trick.",
    weight: 35,
    patterns: [/\b(refunded you too much|over ?paid|overpayment|send (back )?the difference|accidentally (sent|deposited))\b/i],
  },
];

const tacticById = new Map(TACTICS.map((t) => [t.id, t]));
export const getTactic = (id: string): Tactic | undefined => tacticById.get(id as TacticId);

export interface TacticHit {
  id: TacticId;
  label: string;
  explanation: string;
  weight: number;
  match: string;
}

export function detectTactics(text: string): TacticHit[] {
  const hits: TacticHit[] = [];
  for (const t of TACTICS) {
    for (const p of t.patterns) {
      const m = text.match(p);
      if (m) {
        hits.push({ id: t.id, label: t.label, explanation: t.explanation, weight: t.weight, match: m[0] });
        break;
      }
    }
  }
  return hits;
}

/** Combines tactic weights with diminishing returns into a 0..100 score. */
export function scoreTactics(ids: Iterable<TacticId>): number {
  const weights = [...new Set(ids)].map((id) => tacticById.get(id)?.weight ?? 0).sort((a, b) => b - a);
  let remaining = 1;
  for (const w of weights) remaining *= 1 - w / 100;
  return Math.round((1 - remaining) * 100);
}

// ---------- spoken digit handling ----------

const NUMBER_WORDS: Record<string, string> = {
  zero: "0", oh: "0", o: "0", one: "1", two: "2", to: "2", too: "2", three: "3", four: "4", for: "4", five: "5",
  six: "6", seven: "7", eight: "8", ate: "8", nine: "9", niner: "9",
};
const AMBIGUOUS = new Set(["oh", "o", "to", "too", "for", "ate"]);

/**
 * Converts runs of spoken digits ("four one two two") into numerals ("4122") so that
 * disclosures are detected whether the speech-to-text engine formats them or not.
 * Ambiguous homophones ("to", "for") only count when they sit inside a run of digits.
 */
export function normalizeSpokenDigits(text: string): string {
  const tokens = text.split(/(\s+|[,.;:!?-])/);
  const isDigitToken = (t: string) => /^\d+$/.test(t) || (t.toLowerCase() in NUMBER_WORDS && !AMBIGUOUS.has(t.toLowerCase()));
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const lower = tok.toLowerCase();
    if (lower in NUMBER_WORDS) {
      if (AMBIGUOUS.has(lower)) {
        const prev = tokens.slice(0, i).reverse().find((t) => t.trim() && !/^[,.;:!?-]$/.test(t));
        const next = tokens.slice(i + 1).find((t) => t.trim() && !/^[,.;:!?-]$/.test(t));
        if (!(prev && isDigitToken(prev)) || !(next && isDigitToken(next))) {
          out.push(tok);
          continue;
        }
      }
      out.push(NUMBER_WORDS[lower]!);
    } else out.push(tok);
  }
  // Join digit groups separated only by spaces/dashes: "4 1 2 2" -> "4122"
  return out.join("").replace(/\d(?:[\s-]+\d)+/g, (m) => m.replace(/[\s-]+/g, ""));
}

export type DisclosureKind = "digits" | "ssn" | "card" | "code" | "pin";

export interface Disclosure {
  kind: DisclosureKind;
  digitCount: number;
}

const LEAD_INS: [RegExp, DisclosureKind][] = [
  [/\b(my )?(social( security)?|ssn)( number)?( is| it'?s)\b/i, "ssn"],
  [/\b(my )?(card|account|credit card|debit card)( number)?( is| it'?s)\b/i, "card"],
  [/\b(the )?(code|verification code|one[- ]time code)( is| it'?s| says)\b/i, "code"],
  [/\bmy pin( number)?( is| it'?s)\b/i, "pin"],
];

/** Offers to hand something over ("I'll read you the code", "let me give you my card number"). */
const OFFER = /\b(read|give|tell|send|text)( it)?( (it )?to)?( you)?( (the|my|that|this|your))? ((one[- ]time |verification )?code|pin|(card|account|credit card|debit card) number|social security( number)?|ssn|password)\b|\bhere'?s (the|my) (code|pin|card number|social security number)\b/i;
const offerKind = (m: string): DisclosureKind =>
  /social|ssn/i.test(m) ? "ssn" : /card|account/i.test(m) ? "card" : /pin|password/i.test(m) ? "pin" : "code";

/**
 * Detects the protected person starting to read out sensitive numbers.
 * Fires on a lead-in phrase alone, so the guardian can speak *before* the digits are finished.
 */
export function detectDisclosure(text: string): Disclosure | null {
  const normalized = normalizeSpokenDigits(text);
  const longestRun = Math.max(0, ...(normalized.match(/\d+/g) ?? []).map((d) => d.length));
  for (const [re, kind] of LEAD_INS) if (re.test(normalized)) return { kind, digitCount: longestRun };
  const offer = OFFER.exec(normalized);
  if (offer) return { kind: offerKind(offer[0]), digitCount: longestRun };
  if (longestRun >= 6) return { kind: "digits", digitCount: longestRun };
  return null;
}

/** Replaces any run of 4+ digits (spoken or written) so it never reaches storage or a model. */
export function redact(text: string): string {
  return normalizeSpokenDigits(text).replace(/\d{4,}/g, (m) => `[${m.length} digits redacted]`);
}

const WAKE = /\b(guardian|earshot)\b/i;
export const isWakeWord = (text: string): boolean => WAKE.test(text);

const CONTINUE = /\b(continue|go (on|back)|carry on|keep going|resume|put (them|him|her) back|i'?m (ok|okay|fine))\b/i;
const END = /\b(hang up|end (the|this) call|stop (the|this)|get rid of (them|him|her)|i'?m done|that'?s enough)\b/i;
export const wantsToContinue = (text: string): boolean => CONTINUE.test(text);
export const wantsToEnd = (text: string): boolean => END.test(text);

export function containsSafeWord(text: string, safeWord: string | null | undefined): boolean {
  if (!safeWord) return false;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  return ` ${norm(text)} `.includes(` ${norm(safeWord)} `);
}
