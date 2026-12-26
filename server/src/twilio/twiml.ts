import twilio from "twilio";
import { config, publicHttpUrl, publicWsUrl } from "../config.js";

const { VoiceResponse } = twilio.twiml;

export type RelayRole = "drill" | "guardian" | "verifier" | "advice";

export interface RelayOptions {
  role: RelayRole;
  params: Record<string, string>;
  welcomeGreeting?: string;
  /** Send still-being-spoken transcripts. Needed for mid-sentence disclosure interception. */
  partialPrompts?: boolean;
  dtmf?: boolean;
  /** Language of the voice that speaks the welcome greeting. */
  greetingVoice?: "guardian" | "persona";
  hints?: string;
}

/**
 * Builds <Connect><ConversationRelay>. Two <Language> entries give the session two
 * distinct voices: replies tagged with the guardian language use the guardian voice,
 * replies tagged with the persona language use the persona voice.
 */
export function conversationRelayTwiml(opts: RelayOptions): string {
  const response = new VoiceResponse();
  const connect = response.connect({ action: publicHttpUrl(`/twilio/voice/relay-ended?role=${opts.role}`) });
  const greetingLanguage = opts.greetingVoice === "persona" ? config.PERSONA_LANGUAGE : config.GUARDIAN_LANGUAGE;
  const relay = connect.conversationRelay({
    url: publicWsUrl("/relay"),
    language: greetingLanguage,
    transcriptionLanguage: "en-US",
    ...(opts.welcomeGreeting ? { welcomeGreeting: opts.welcomeGreeting, welcomeGreetingInterruptible: "none" } : {}),
    interruptible: "speech",
    interruptSensitivity: "medium",
    ignoreBackchannel: "true",
    partialPrompts: opts.partialPrompts ? "true" : "false",
    dtmfDetection: opts.dtmf ? "true" : "false",
    events: "speaker-events",
    applicationReconnect: "true",
    ...(opts.hints ? { hints: opts.hints } : {}),
  } as Record<string, string>);
  relay.language(languageAttrs(config.GUARDIAN_LANGUAGE, config.GUARDIAN_VOICE));
  if (config.PERSONA_LANGUAGE !== config.GUARDIAN_LANGUAGE) relay.language(languageAttrs(config.PERSONA_LANGUAGE, config.PERSONA_VOICE));
  relay.parameter({ name: "role", value: opts.role });
  for (const [name, value] of Object.entries(opts.params)) relay.parameter({ name, value });
  return response.toString();
}

function languageAttrs(code: string, voice?: string) {
  return voice ? { code, ttsProvider: "ElevenLabs", voice } : { code };
}

/** The unknown caller waits here (after a short protection notice) until the protected person answers. */
export function holdCallerInConferenceTwiml(conferenceName: string, announce: boolean): string {
  const response = new VoiceResponse();
  if (announce) response.say({ voice: "Polly.Joanna-Neural" as never },"This call is protected by Earshot. Please hold while we connect you.");
  const dial = response.dial();
  dial.conference(
    {
      startConferenceOnEnter: false,
      // When the caller leaves, the guardian stays a moment to reassure the protected person.
      endConferenceOnExit: false,
      beep: "false" as never,
      waitUrl: publicHttpUrl("/twilio/voice/hold-music"),
      waitMethod: "POST",
      statusCallback: publicHttpUrl("/twilio/conference-status"),
      statusCallbackEvent: ["start", "end", "join", "leave", "hold"],
      statusCallbackMethod: "POST",
    },
    conferenceName,
  );
  return response.toString();
}

/** Trusted contacts are put straight through to the protected person. */
export function directDialTwiml(to: string, callerId: string): string {
  const response = new VoiceResponse();
  response.dial({ callerId, answerOnBridge: true }, to);
  return response.toString();
}

export function rejectTwiml(): string {
  const response = new VoiceResponse();
  response.reject({ reason: "rejected" });
  return response.toString();
}

/** The phone practice line: a short menu of practice scam calls. */
export function practiceMenuTwiml(protectedName: string | null): string {
  const response = new VoiceResponse();
  const gather = response.gather({ numDigits: 1, timeout: 8, action: publicHttpUrl("/twilio/voice/practice-choice"), method: "POST" });
  const voice = { voice: "Polly.Amy-Neural" as never };
  gather.say(
    voice,
    `Hello${protectedName ? ` ${protectedName}` : ""}, this is Earshot, a call guardian that helps people spot phone scams. ` +
      "If a call just worried you, press 6, and tell me about it. " +
      "Or let's practise: I'll connect you to a pretend scammer, and coach you privately along the way. " +
      "Press 1 for a grandchild in trouble. Press 2 for the tax office. Press 3 for your bank's fraud team. Press 4 for a computer support call. Or press 5 for a genuine call from family.",
  );
  response.say(voice, "Let's start with the first one.");
  response.redirect({ method: "POST" }, publicHttpUrl("/twilio/voice/practice-choice?default=1"));
  return response.toString();
}

export function sayTwiml(text: string): string {
  const response = new VoiceResponse();
  response.say(text);
  return response.toString();
}

export function holdMusicTwiml(): string {
  const response = new VoiceResponse();
  response.play({ loop: 0 }, "http://com.twilio.sounds.music.s3.amazonaws.com/MARKOVICHAMP-Borghestral.mp3");
  return response.toString();
}

export function emptyTwiml(): string {
  return new VoiceResponse().toString();
}
