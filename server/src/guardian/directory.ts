import type { Household } from "../db.js";

/**
 * Official callback channels for institution claims. Earshot cannot verify an institution
 * by calling it, so instead it gives the protected person a trusted channel that does not
 * depend on anything the caller said. Numbers here are public, well-known contact points;
 * the bank number comes from the household's own settings.
 */
export interface OfficialChannel {
  orgLabel: string;
  spoken: string;
  number: string | null;
}

export function officialChannel(organization: string, household: Household): OfficialChannel {
  switch (organization) {
    case "bank":
      return {
        orgLabel: household.bankName ? household.bankName : "your bank",
        spoken: household.bankPhone ? `${household.bankName ?? "your bank"} on the number we saved, ${spellNumber(household.bankPhone)}` : "the number printed on the back of your card",
        number: household.bankPhone,
      };
    case "tax":
      return { orgLabel: "the tax office", spoken: "the number on an official letter or the government website", number: null };
    case "social_security":
      return { orgLabel: "Social Security", spoken: "Social Security at 1-800-772-1213", number: "+18007721213" };
    case "medicare":
      return { orgLabel: "Medicare", spoken: "Medicare at 1-800-633-4227", number: "+18006334227" };
    case "police":
      return { orgLabel: "the police", spoken: "your local police on their non-emergency number", number: null };
    case "tech_support":
      return { orgLabel: "tech support", spoken: "someone you trust before touching your computer", number: null };
    case "utility":
      return { orgLabel: "your utility company", spoken: "the number on your bill", number: null };
    default:
      return { orgLabel: "that organization", spoken: "a number you look up yourself", number: null };
  }
}

/** Reads a phone number digit by digit so text to speech doesn't say "eight billion". */
export function spellNumber(e164: string): string {
  const digits = e164.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (digits.length === 10) return `${digits.slice(0, 3).split("").join(" ")}, ${digits.slice(3, 6).split("").join(" ")}, ${digits.slice(6).split("").join(" ")}`;
  return digits.split("").join(" ");
}
