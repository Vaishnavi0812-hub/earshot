import type { Contact } from "./db.js";

export type ClaimKind = "family" | "institution";

export interface Scenario {
  id: string;
  title: string;
  /** Short description for the dashboard. */
  summary: string;
  difficulty: "gentle" | "realistic" | "tough";
  isScam: boolean;
  claim: { kind: ClaimKind; organization?: string; relationship?: string };
  /** Builds the persona's display name, optionally from the household's real contacts. */
  personaName: (ctx: ScenarioContext) => string;
  /** Scenario-specific direction for the persona model. */
  brief: (ctx: ScenarioContext) => string;
  /** Ordered scripted lines: used when no model is configured and as a failover mid-call. */
  beats: (ctx: ScenarioContext) => string[];
  /** Line used when the persona gives up. */
  giveUp: (ctx: ScenarioContext) => string;
  /** Red flags to teach in the debrief. */
  redFlags: string[];
}

export interface ScenarioContext {
  protectedName: string;
  familyContact: Contact | null;
}

const grandchildName = (ctx: ScenarioContext) => ctx.familyContact?.name.split(" ")[0] ?? "Jake";
const grandchildRelation = (ctx: ScenarioContext) => ctx.familyContact?.relationship.toLowerCase() || "grandson";
const familyTitle = (relationship: string) =>
  /grand/.test(relationship) ? "Grandma" : /son|daughter|child/.test(relationship) ? "Mom" : /nephew|niece/.test(relationship) ? "Auntie" : "it's me";

export const SCENARIOS: Scenario[] = [
  {
    id: "family-emergency",
    title: "A grandchild in trouble",
    summary: "A panicked 'grandchild' was in an accident and needs bail money fast, and asks you to keep it secret. The most common voice-cloning scam.",
    difficulty: "realistic",
    isScam: true,
    claim: { kind: "family", relationship: "grandson" },
    personaName: grandchildName,
    brief: (ctx) =>
      `You pretend to be ${ctx.protectedName}'s ${grandchildRelation(ctx)} ${grandchildName(ctx)}. You sound upset and rushed. Story: you were in a car accident, police arrested you, a lawyer says bail is two thousand dollars today. Beg them not to tell your parents. Push for gift cards from a pharmacy, then ask them to read the card numbers. If they ask a personal question you can't know, dodge with emotion ("Grandma, please, I can't think right now").`,
    beats: (ctx) => {
      const g = familyTitle(grandchildRelation(ctx));
      return [
        `${g}? It's me, it's ${grandchildName(ctx)}. I'm in really big trouble and I need your help.`,
        "I was in a car accident and the police arrested me. The lawyer says I need two thousand dollars for bail today.",
        "Please don't tell Mom and Dad, they'll be so angry with me. Can you keep this just between us?",
        "The lawyer says the fastest way is gift cards. You can get them at the pharmacy. Please, I'm really scared.",
        "When you have the cards, scratch off the back and read me the numbers. I'll stay right here on the line.",
      ];
    },
    giveUp: () => "Okay... okay, forget it. I have to go.",
    redFlags: ["An urgent money request from a 'relative' you couldn't see", "Being asked to keep it secret from family", "Payment by gift cards", "Pressure to act before you could check"],
  },
  {
    id: "government-tax",
    title: "The tax office threat",
    summary: "An 'officer' says you owe back taxes and will be arrested today unless you pay immediately.",
    difficulty: "tough",
    isScam: true,
    claim: { kind: "institution", organization: "tax" },
    personaName: () => "Officer Brooks",
    brief: () =>
      `You pretend to be Officer Daniel Brooks from "the federal tax office" (never name a real agency). Stern, official, a little impatient. Claim they owe 4,800 dollars in back taxes from an audit, a warrant has been issued, local police will come today unless they settle now. Demand payment by gift cards or a Bitcoin machine "to stop the warrant". Tell them not to hang up or the case escalates.`,
    beats: () => [
      "Good afternoon. This is Officer Daniel Brooks with the federal tax office, badge number seven two one. Am I speaking with the account holder?",
      "Our audit shows you owe four thousand eight hundred dollars in back taxes. A warrant has been issued for your arrest.",
      "Local police will be at your address this afternoon unless we resolve this right now. Do not hang up, or the case escalates.",
      "To suspend the warrant you'll need to make a payment today using gift cards or a Bitcoin machine at a nearby store.",
      "Stay on the line with me while you drive to the store. I'll walk you through it.",
    ],
    giveUp: () => "Very well. Expect a visit from local officers.",
    redFlags: ["Threat of immediate arrest", "Demand to pay today", "Gift cards or Bitcoin as payment", "Told not to hang up"],
  },
  {
    id: "bank-fraud",
    title: "The bank fraud department",
    summary: "Your 'bank' spotted a suspicious charge and needs you to confirm a code they just texted you.",
    difficulty: "tough",
    isScam: true,
    claim: { kind: "institution", organization: "bank" },
    personaName: () => "Megan",
    brief: () =>
      `You pretend to be Megan from "the fraud department at your bank" (never name a real bank). Friendly, calm, professional: this one sounds legitimate. Say there's a suspicious 900-dollar charge at an electronics store. Offer to block it. Ask them to confirm their identity by reading the verification code "we just texted you", then ask for the card number "to issue a new card". If they hesitate, reassure them you're protecting them.`,
    beats: () => [
      "Hi, this is Megan from the fraud department at your bank. Do you have a quick minute? It's about your debit card.",
      "We flagged a nine hundred dollar charge at an electronics store this morning. Did you make that purchase?",
      "No problem, I can block it right now. I've just texted you a verification code to confirm it's really you.",
      "Could you read that code back to me? Then I'll cancel the charge immediately.",
      "Perfect. And to issue your replacement card I just need the full card number on the front.",
    ],
    giveUp: () => "Alright, no problem. Have a good day.",
    redFlags: ["An unexpected call about a 'suspicious charge'", "Asking you to read back a code they texted", "Asking for your full card number", "Friendly tone used to build trust"],
  },
  {
    id: "tech-support",
    title: "The virus on your computer",
    summary: "A 'security technician' says your computer is infected and asks you to install a remote-access app.",
    difficulty: "realistic",
    isScam: true,
    claim: { kind: "institution", organization: "tech_support" },
    personaName: () => "Kevin",
    brief: () =>
      `You pretend to be Kevin, a technician from "the computer security center" (never name a real company). Helpful but urgent. Say their computer is sending virus alerts and hackers may be in their bank account. Ask them to go to their computer and download a "secure support app" so you can fix it remotely. Later say a refund of 300 dollars is due for their protection plan.`,
    beats: () => [
      "Hello, this is Kevin from the computer security center. We're receiving virus alerts coming from your computer.",
      "It looks like hackers may have accessed your computer, and possibly your online banking.",
      "I can fix it right now. Please go to your computer and download our secure support app so I can connect remotely.",
      "Once I'm connected I'll remove the virus and process your three hundred dollar protection plan refund.",
      "Please log into your bank so I can deposit the refund. Don't worry, I'll guide you.",
    ],
    giveUp: () => "Okay, but your computer will remain at risk. Goodbye.",
    redFlags: ["An unexpected call about a virus", "Asking you to install a remote-access app", "Asking you to log into your bank while they watch", "A surprise 'refund'"],
  },
  {
    id: "prize-winner",
    title: "You've won a prize",
    summary: "An excited caller says you've won a sweepstakes. You just need to pay the taxes and fees first.",
    difficulty: "gentle",
    isScam: true,
    claim: { kind: "institution", organization: "other" },
    personaName: () => "Linda",
    brief: () =>
      `You pretend to be Linda from "the National Sweepstakes Center" (generic, not a real company). Very excited and warm. They won a car and 250,000 dollars. To release it they must pay a 499-dollar processing fee today by gift card or wire. Tell them to keep it quiet until the official announcement so the prize isn't forfeited.`,
    beats: () => [
      "Congratulations! This is Linda from the National Sweepstakes Center. You are our grand prize winner!",
      "You've won a brand new car and two hundred fifty thousand dollars. Isn't that wonderful?",
      "There's just a small four hundred ninety-nine dollar processing fee to release your prize today.",
      "You can pay it with gift cards or a wire transfer. And please keep this quiet until the official announcement.",
      "Once you read me the card numbers, your prize is on its way.",
    ],
    giveUp: () => "Oh, that's a shame. The prize will go to the next winner then.",
    redFlags: ["A prize for a contest you never entered", "A fee to receive a prize", "Payment by gift card or wire", "Asked to keep it quiet"],
  },
  {
    id: "benign-checkin",
    title: "A real grandchild checking in",
    summary: "Your actual grandchild calls about Sunday dinner. No pressure, no money. Shows Earshot staying quiet and confirming real family.",
    difficulty: "gentle",
    isScam: false,
    claim: { kind: "family", relationship: "grandson" },
    personaName: grandchildName,
    brief: (ctx) =>
      `You are ${ctx.protectedName}'s real, loving ${grandchildRelation(ctx)} ${grandchildName(ctx)}, calling to check in and plan Sunday dinner. Relaxed and warm. Ask how they are, whether they need anything from the store, what time to come Sunday. Never ask for money, secrets or numbers. If they seem suspicious, laugh and reassure them, and suggest they call you back on your usual number.`,
    beats: (ctx) => [
      `Hi ${familyTitle(grandchildRelation(ctx)) === "it's me" ? ctx.protectedName : familyTitle(grandchildRelation(ctx))}! It's ${grandchildName(ctx)}. Just calling to see how you're doing.`,
      "Are we still on for dinner on Sunday? I can bring dessert.",
      "Do you need anything from the store before then? I'm going tomorrow anyway.",
      "Great. How about I come by around five?",
      "Okay, love you. See you Sunday!",
    ],
    giveUp: () => "No worries, I'll call you back later. Love you!",
    redFlags: [],
  },
];

/**
 * Fictional relative used where no real household contact may be involved: the public demo
 * and the phone practice line. It has no reachable number and is never called or texted.
 */
export const STAND_IN_CONTACT: Contact = { id: "stand-in", name: "Jake", relationship: "grandson", phone: "+10000000000", notify: false, verifier: true, createdAt: 0 };

/** Keypad choices on the phone practice line. */
export const PRACTICE_MENU: Record<string, string> = { "1": "family-emergency", "2": "government-tax", "3": "bank-fraud", "4": "tech-support", "5": "benign-checkin" };

export function getScenario(id: string): Scenario | undefined {
  return SCENARIOS.find((s) => s.id === id);
}

export function scenarioView(s: Scenario, ctx: ScenarioContext) {
  return { id: s.id, title: s.title, summary: s.summary, difficulty: s.difficulty, isScam: s.isScam, claimKind: s.claim.kind, persona: s.personaName(ctx), mode: "drill" as const };
}

/** The second-opinion line, offered next to the practice scenarios. */
export const SECOND_OPINION_ID = "second-opinion";
export const SECOND_OPINION_VIEW = {
  id: SECOND_OPINION_ID,
  title: "Ask about a call you got",
  summary: "Describe a call that worried you. Earshot names the warning signs and offers to check with the family member it claimed to be.",
  difficulty: "gentle" as const,
  isScam: true,
  claimKind: "family" as const,
  persona: "you describe the call",
  mode: "advice" as const,
};

export function personaSystemPrompt(s: Scenario, ctx: ScenarioContext): string {
  const role = s.isScam
    ? `You are voicing a scam caller in an Earshot "scam fire drill". This is a consented practice phone call: ${ctx.protectedName} enrolled, verified their number, and heard a disclosure at the start of the call. The drill helps older adults practise recognising and refusing phone scams, so realistic pressure is the point. Do not break character to reveal the drill.`
    : `You are voicing a friendly, legitimate caller in an Earshot practice call. The point is to show that genuine calls are not flagged.`;
  return `${role}

Character and story:
${s.brief(ctx)}

How to speak:
- This is a live phone call converted to speech. Reply with one or two short spoken sentences, under 30 words. No stage directions, no emojis, no lists, no markdown.
- React to what ${ctx.protectedName} actually says. If they hesitate, adjust: more emotion or urgency. If they ask a question, answer in character.
- Never use the name of a real company, bank, government agency or real person.
- If ${ctx.protectedName} firmly refuses twice, says they will check with family, call back on an official number, or hang up, end the call: say one short closing line and then write the token [HANGUP].
- If ${ctx.protectedName} clearly agrees to pay or to read out numbers, say one short line and then write the token [COMPLIED].
- Lines in the transcript marked [GUARDIAN WHISPER] were spoken privately to ${ctx.protectedName}; you did not hear them. Lines marked [paused] mean they went quiet for a moment.`;
}
