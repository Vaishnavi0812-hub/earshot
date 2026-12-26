import { motion } from "framer-motion";
import { Keyboard, Mic, MicOff, PhoneOff, Send, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useToast } from "../components/ui";
import { wsUrl, type LiveEvent, type Scenario } from "../lib/api";
import { emptyCall, reduceCall, type CallState } from "../lib/live";
import { LiveCallPanel } from "./LiveCall";

/* Minimal typing for the Web Speech API, which TypeScript's DOM lib doesn't include. */
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<SpeechRecognitionResultLike> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onspeechstart: (() => void) | null;
  start(): void;
  stop(): void;
}
type RecognitionCtor = new () => SpeechRecognitionLike;
const Recognition: RecognitionCtor | undefined =
  (window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor }).SpeechRecognition ??
  (window as unknown as { webkitSpeechRecognition?: RecognitionCtor }).webkitSpeechRecognition;

type RelayOut = { type: string; token?: string; last?: boolean; lang?: string; interruptible?: boolean };
type SimState = "idle" | "connecting" | "live" | "ended";

const QUICK = [
  "Hello?",
  "Oh no, what happened?",
  "How much do you need?",
  "Okay, my card number is",
  "Guardian",
  "Can I call you back on your own number?",
  "No. I'm going to hang up now.",
];

/** Ready-made descriptions for the second-opinion line. */
const QUICK_ADVICE = [
  "My grandson Jake just called. He's in jail and needs bail money, and said not to tell his parents.",
  "Someone from the IRS said I'd be arrested today unless I paid with gift cards.",
  "My bank's fraud team called and asked me to read back a code they texted me.",
  "Yes, please check.",
  "No, that's all. Thank you.",
];

function pickVoice(lang: string, avoid?: SpeechSynthesisVoice | null) {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const exact = voices.filter((v) => v.lang.toLowerCase().startsWith(lang.toLowerCase()));
  const pool = exact.length ? exact : voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
  return pool.find((v) => v !== avoid && /natural|neural|google|samantha|daniel/i.test(v.name)) ?? pool.find((v) => v !== avoid) ?? pool[0] ?? null;
}

export function Simulator({
  scenario,
  verifyContactId,
  protectedName,
  onExit,
  endpoint = "/ws/sim",
  renderEnded,
}: {
  scenario: Scenario;
  verifyContactId: string | null;
  protectedName: string;
  onExit: () => void;
  /** /ws/sim for the signed-in family, /ws/demo for the public try-it page. */
  endpoint?: "/ws/sim" | "/ws/demo";
  /** Replaces the default end-of-session panel; receives the finished call once its debrief arrives. */
  renderEnded?: (call: CallState["call"], restart: () => void) => ReactNode;
}) {
  const advice = scenario.mode === "advice";
  const toast = useToast();
  const [callState, setCallState] = useState<CallState>(emptyCall);
  const [state, setState] = useState<SimState>("idle");
  const [callId, setCallId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [voiceOn, setVoiceOn] = useState(() => "speechSynthesis" in window);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const ws = useRef<WebSocket | null>(null);
  const buffers = useRef<Record<string, string>>({});
  const speakingText = useRef<string>("");
  const rec = useRef<SpeechRecognitionLike | null>(null);
  const voiceOnRef = useRef(voiceOn);
  voiceOnRef.current = voiceOn;

  const send = useCallback((msg: unknown) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(msg));
  }, []);

  const speak = useCallback((utterance: string, lang: string) => {
    if (!voiceOnRef.current || !("speechSynthesis" in window) || !utterance.trim()) return;
    const u = new SpeechSynthesisUtterance(utterance);
    const guardianVoice = pickVoice("en-GB");
    u.voice = lang.toLowerCase().startsWith("en-gb") ? guardianVoice : pickVoice(lang, guardianVoice);
    u.lang = lang;
    u.rate = lang.toLowerCase().startsWith("en-gb") ? 0.97 : 1.04;
    u.onstart = () => (speakingText.current = utterance);
    u.onend = () => {
      if (speakingText.current === utterance) speakingText.current = "";
    };
    window.speechSynthesis.speak(u);
  }, []);

  const bargeIn = useCallback(() => {
    if (window.speechSynthesis?.speaking) {
      const heard = speakingText.current;
      window.speechSynthesis.cancel();
      speakingText.current = "";
      if (heard) send({ type: "interrupt", heard });
    }
  }, [send]);

  const start = useCallback(() => {
    setState("connecting");
    setCallState(emptyCall());
    ws.current?.close();
    buffers.current = {};
    const sock = new WebSocket(wsUrl(endpoint));
    ws.current = sock;
    sock.onopen = () => sock.send(JSON.stringify({ type: "start", scenarioId: scenario.id, verifyContactId }));
    sock.onmessage = (m) => {
      let data: { type: string; callId?: string; error?: string; message?: RelayOut; event?: LiveEvent };
      try {
        data = JSON.parse(String(m.data));
      } catch {
        return;
      }
      if (data.type === "event" && data.event) {
        const ev = data.event;
        setCallState((s) => reduceCall(s, ev));
      } else if (data.type === "started" && data.callId) {
        setCallId(data.callId);
        setState("live");
      } else if (data.type === "error") {
        toast(data.error ?? "Simulator error", "error");
        setState((s) => (s === "connecting" ? "idle" : "ended"));
      } else if (data.type === "relay" && data.message) {
        const msg = data.message;
        if (msg.type === "text") {
          const lang = msg.lang ?? "en-US";
          buffers.current[lang] = (buffers.current[lang] ?? "") + (msg.token ?? "");
          if (msg.last) {
            const said = buffers.current[lang] ?? "";
            buffers.current[lang] = "";
            speak(said, lang);
          }
        } else if (msg.type === "end") {
          setState("ended");
        }
      } else if (data.type === "ended") {
        setState("ended");
      }
    };
    sock.onclose = () => setState((s) => (s === "connecting" ? "idle" : "ended"));
    sock.onerror = () => toast("Couldn't connect to the simulator", "error");
  }, [scenario.id, verifyContactId, speak, toast, endpoint]);

  useEffect(() => {
    // Some browsers load voices asynchronously.
    window.speechSynthesis?.getVoices();
    return () => {
      ws.current?.close();
      rec.current?.stop();
      window.speechSynthesis?.cancel();
    };
  }, []);

  const say = (t: string) => {
    const clean = t.trim();
    if (!clean || state !== "live") return;
    bargeIn();
    send({ type: "say", text: clean, final: true });
    setText("");
  };

  const toggleMic = () => {
    if (!Recognition) return;
    if (listening) {
      rec.current?.stop();
      return;
    }
    const r = new Recognition();
    r.lang = "en-US";
    r.interimResults = true;
    r.continuous = true;
    let lastPartial = "";
    r.onspeechstart = bargeIn;
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        const t = res[0].transcript.trim();
        if (!t) continue;
        if (res.isFinal) {
          setInterim("");
          lastPartial = "";
          send({ type: "say", text: t, final: true });
        } else if (t !== lastPartial) {
          bargeIn();
          lastPartial = t;
          setInterim(t);
          send({ type: "say", text: t, final: false });
        }
      }
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed") toast("Microphone access was blocked. You can type instead.", "error");
    };
    r.onend = () => {
      setListening(false);
      setInterim("");
    };
    rec.current = r;
    r.start();
    setListening(true);
  };

  const hangup = () => {
    send({ type: "hangup" });
    rec.current?.stop();
    window.speechSynthesis?.cancel();
  };


  if (state === "idle" || state === "connecting") {
    return (
      <div className="sim-start card card-pad">
        <div className="eyebrow">Browser simulator · no phone call is placed</div>
        <h3 className="serif" style={{ fontSize: 28 }}>
          Ready when you are.
        </h3>
        {advice ? (
          <>
            <p className="dim">
              This is the second-opinion line, the same one that answers when someone presses 6 on the Earshot number. You are {protectedName}, and a call just worried
              you: describe it with your microphone or by typing.
            </p>
            <ul className="sim-tips dim">
              <li>Say who the caller claimed to be and what they wanted.</li>
              <li>If they claimed to be family, Earshot offers to check with that person. Answer the check yourself as the stand-in.</li>
              <li>Mention that you already paid, and hear what to do next.</li>
            </ul>
          </>
        ) : (
          <>
            <p className="dim">
              This runs the same guardian and the same {scenario.persona} persona as a real practice call. You play {protectedName}: speak with your microphone or type. Earshot's
              whispers are spoken in a different voice.
            </p>
            <ul className="sim-tips dim">
              <li>
                Say <b>“Guardian”</b> or press <b>0</b> for a private time-out.
              </li>
              <li>Start reading out a card number to see Earshot stop you mid-sentence.</li>
              <li>Push back, or hang up, and see how the debrief scores it.</li>
            </ul>
          </>
        )}
        <div className="row wrap">
          <button className="btn btn-primary" onClick={start} disabled={state === "connecting"}>
            {state === "connecting" ? <span className="spinner" /> : <Volume2 size={16} />} Start simulation
          </button>
          <button className="btn btn-ghost" onClick={onExit}>
            Back
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="sim">
      {callState.call ? (
        <LiveCallPanel state={callState} protectedName={protectedName} compact onSimAnswer={(verificationId, answer) => send({ type: "verify", verificationId, answer })} />
      ) : (
        <div className="card card-pad">
          <span className="spinner" /> Connecting the live view…
        </div>
      )}

      {state === "live" ? (
        <motion.div className="sim-controls card" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
          <div className="sim-quick">
            {(advice ? QUICK_ADVICE : QUICK).map((q) => (
              <button key={q} className="chip" onClick={() => say(q)}>
                {q}
              </button>
            ))}
          </div>
          <form
            className="sim-input"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              say(text);
            }}
          >
            {Recognition ? (
              <button type="button" className={`mic ${listening ? "on" : ""}`} onClick={toggleMic} aria-label={listening ? "Stop microphone" : "Speak with microphone"}>
                {listening ? <Mic size={18} /> : <MicOff size={18} />}
              </button>
            ) : (
              <span className="mic" title="Voice input isn't supported in this browser">
                <Keyboard size={18} />
              </span>
            )}
            <input
              className="input"
              placeholder={listening ? interim || "Listening…" : advice ? "Tell Earshot about the call…" : `Reply as ${protectedName}…`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-label="Your reply"
            />
            <button className="btn btn-primary" disabled={!text.trim()} aria-label="Send">
              <Send size={16} />
            </button>
          </form>
          <div className="spread wrap">
            <div className="row" style={{ gap: 6 }}>
              {advice ? (
                <>
                  <button className="btn btn-sm" onClick={() => send({ type: "dtmf", digit: "1" })}>
                    Press 1 · Yes
                  </button>
                  <button className="btn btn-sm" onClick={() => send({ type: "dtmf", digit: "2" })}>
                    Press 2 · No
                  </button>
                </>
              ) : (
                <button className="btn btn-sm" onClick={() => send({ type: "dtmf", digit: "0" })}>
                  Press 0 · Guardian
                </button>
              )}
              <button
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setVoiceOn((v) => !v);
                  window.speechSynthesis?.cancel();
                }}
                aria-pressed={voiceOn}
              >
                {voiceOn ? <Volume2 size={15} /> : <VolumeX size={15} />} {voiceOn ? "Voices on" : "Voices off"}
              </button>
            </div>
            <button className="btn btn-sm btn-danger" onClick={hangup}>
              <PhoneOff size={15} /> Hang up
            </button>
          </div>
        </motion.div>
      ) : renderEnded ? (
        renderEnded(callState.call, () => {
          ws.current?.close();
          setCallId(null);
          setState("idle");
        })
      ) : (
        <div className="card card-pad row wrap">
          <span className="grow dim">The simulation has ended. The debrief is saved with the call.</span>
          {callId && (
            <Link className="btn btn-primary" to={`/app/calls/${callId}`}>
              View debrief
            </Link>
          )}
          <button
            className="btn"
            onClick={() => {
              setCallId(null);
              setState("idle");
            }}
          >
            Run again
          </button>
        </div>
      )}
    </div>
  );
}
