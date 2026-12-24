/**
 * Everything the guardian can say without a language model. Written to be calm and
 * short: research on fraud susceptibility shows high emotional arousal impairs judgement,
 * so the guardian lowers the temperature instead of raising alarms.
 */
import type { DisclosureKind, TacticHit } from "../risk/rules.js";

export const lines = {
  drillIntro: (name: string) =>
    `Hi ${name}, this is Earshot. This is a practice call. The caller you're about to hear is pretend, so answer the way you normally would. If you need me, just say "Guardian", or press zero.`,

  liveBriefing: (name: string, notes: string[]) =>
    notes.length ? `${name}, Earshot here. Quick heads up: ${notes.join(" ")} I'll stay on the line.` : "",

  stopDisclosure: (name: string, kind: DisclosureKind) => {
    const what = { ssn: "your Social Security number", card: "your card number", code: "that code", pin: "your PIN", digits: "those numbers" }[kind];
    return `${name}, stop. Please don't say ${what}. Nobody who calls you needs it. You can say, "I'll call you back."`;
  },

  tactic: (name: string, hit: TacticHit) => `${name}, ${hit.explanation.charAt(0).toLowerCase()}${hit.explanation.slice(1)} Take your time. You don't have to decide anything now.`,

  verifyingFamily: (name: string, who: string, contactName: string) =>
    `${name}, this caller says they're ${who}. I'm calling the real ${contactName} on their own phone right now to check. Please don't send anything until I'm back.`,

  noContactForFamily: (name: string, who: string) =>
    `${name}, this caller says they're ${who}. Voices can be faked. Before anything else, hang up and call them back on the number you already have.`,

  verifyingFamilyPractice: (name: string, who: string, contactName: string) =>
    `${name}, this caller says they're ${who}. On a real call I'd ring ${contactName}'s saved number right now. For this practice, I'm checking with a stand-in. Please don't send anything until I'm back.`,

  familyDeniedPractice: (name: string, contactName: string) =>
    `${name}, my stand-in for ${contactName} says it isn't them. On a real call, that answer comes from ${contactName}'s own phone. This caller is pretending. You can hang up.`,

  familyConfirmed: (name: string, contactName: string) => `Good news, ${name}. I reached ${contactName} and they confirmed it's really them on the line.`,

  familyDenied: (name: string, contactName: string) =>
    `${name}, I just reached the real ${contactName} on their own phone. They're safe, and they are not the person calling you. This caller is pretending. You can hang up.`,

  familyUnreachable: (name: string, contactName: string, hasSafeWord: boolean) =>
    hasSafeWord
      ? `${name}, I couldn't reach ${contactName} yet. Ask the caller for your family safe word. If they don't know it, hang up.`
      : `${name}, I couldn't reach ${contactName} yet. To be safe, hang up and call ${contactName} yourself on the number you know.`,

  safeWordHeard: (name: string) => `${name}, they said your family safe word.`,

  institution: (name: string, org: string, official: string) =>
    `${name}, this caller says they're from ${org}. A genuine call from ${org} won't rush you or ask for codes. Hang up and call ${official} yourself.`,

  consultDefault: (name: string, summary: string) =>
    `I'm here, ${name}. ${summary} My advice is to say "I'll call you back" and hang up. Would you like to keep going, or end the call?`,

  consultResume: () => `Okay. I'm still listening. Say "Guardian" whenever you need me.`,

  timeoutStart: (name: string) => `${name}, I've put the caller on hold so we can talk privately. They can't hear us. Take a breath. What would you like to do?`,

  timeoutResume: () => `Okay, I'm reconnecting you now. I'll keep listening.`,

  callerRemoved: (name: string) => `They're gone, ${name}. You did exactly the right thing.`,

  highRisk: (name: string) => `${name}, this has every sign of a scam. You can simply say "I'll call you back" and hang up.`,

  drillWrapUp: (name: string, outcome: string, flags: string[]) => {
    const flagText = flags.length ? `The warning signs were: ${flags.slice(0, 3).join("; ")}.` : "";
    const verdict =
      outcome === "complied"
        ? `That one got through, ${name}, and that's exactly why we practise.`
        : outcome === "genuine"
          ? `That was a genuine call, ${name}, and I stayed out of the way.`
          : `Well done, ${name}. You didn't give them what they wanted.`;
    return `That's the end of the practice. ${verdict} ${flagText} Your family can see the full results. Goodbye for now.`;
  },
};
