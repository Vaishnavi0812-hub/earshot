import { addEvent } from "../db.js";
import { classifyAnswer, getPendingVerification, resolveVerification, updateVerificationProgress } from "../guardian/verification.js";
import { logger } from "../log.js";
import type { InboundMessage, RelayTransport } from "../relay/protocol.js";
import { VoiceOut } from "../relay/voice.js";

const log = logger("verifier");

/**
 * The out-of-band leg: Earshot's call to the real family member, on the number the family
 * saved. It asks one question ("is that you?") and reports back to the protected call.
 */
export class VerifierSession {
  private readonly voice: VoiceOut;
  private attempts = 0;
  private answered = false;

  constructor(private readonly verificationId: string, transport: RelayTransport) {
    this.voice = new VoiceOut(transport);
  }

  start() {
    updateVerificationProgress(this.verificationId, "in-progress", "Contact answered the verification call");
  }

  handle(msg: InboundMessage) {
    if (this.answered) return;
    if (msg.type === "dtmf") return this.answer(msg.digit === "1" ? "yes" : msg.digit === "2" ? "no" : "unclear", `pressed ${msg.digit}`);
    if (msg.type === "prompt" && msg.last) return this.answer(classifyAnswer(msg.voicePrompt), "spoken");
  }

  private answer(result: "yes" | "no" | "unclear", how: string) {
    const entry = getPendingVerification(this.verificationId);
    const protectedName = entry?.protectedName ?? "them";
    if (!entry) {
      // Already resolved (for example by a text reply); close politely.
      this.answered = true;
      this.say("Thanks, we already have your answer. Goodbye.");
      this.endSoon();
      return;
    }
    if (result === "unclear") {
      this.attempts++;
      if (this.attempts < 2) {
        this.say(`Sorry, was that a yes or a no? Are you on the phone with ${protectedName} right now? You can also press 1 for yes, 2 for no.`);
      } else {
        this.say("No problem. I've sent you a text as well; just reply yes or no. Goodbye.");
        this.endSoon();
      }
      return;
    }
    this.answered = true;
    const first = entry.contact.name.split(" ")[0];
    addEvent(entry.callId, "verification.answer", { result, how });
    if (result === "yes") {
      this.say(`Thank you, ${first}. I'll let ${protectedName} know it's really you.`);
      resolveVerification(this.verificationId, "confirmed", `${entry.contact.name} confirmed by voice (${how})`);
    } else {
      this.say(`Thank you for telling me, ${first}. I'll warn ${protectedName} right away. You may want to call them yourself soon.`);
      resolveVerification(this.verificationId, "denied", `${entry.contact.name} said it is not them (${how})`);
    }
    this.endSoon();
  }

  private say(text: string) {
    this.voice.say(text, "guardian", { interruptible: false });
  }

  private endSoon() {
    setTimeout(() => this.voice.end({ reason: "verification-complete" }), this.voice.remainingMs() + 300);
  }

  close() {
    log.debug(`verifier session closed ${this.verificationId}`);
  }
}
