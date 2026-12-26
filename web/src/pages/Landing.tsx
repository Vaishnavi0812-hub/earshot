import { AnimatePresence, motion, useScroll, useTransform } from "framer-motion";
import { ArrowRight, BellRing, Ear, Hand, Lock, PhoneCall, PhoneForwarded, ShieldCheck, Sparkles, Timer, UserCheck } from "lucide-react";
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Logo } from "../components/ui";
import type { Phase } from "../three/HeroScene";
import "./landing.css";

const HeroScene = lazy(() => import("../three/HeroScene"));

const CAPTIONS: Record<Phase, { who: string; tone: string; text: string }> = {
  call: { who: "Caller", tone: "ember", text: "Grandma, it's me, Jake. I'm in trouble. Please don't tell Mom." },
  notice: { who: "Earshot", tone: "halo", text: "Heard a family claim. Starting a check, silently." },
  verify: { who: "Earshot → Jake's saved number", tone: "halo", text: "Calling and texting the real Jake…" },
  denied: { who: "The real Jake", tone: "sage", text: "That's not me. I'm at work. Don't send anything." },
  protect: { who: "Earshot, privately", tone: "halo", text: "Margaret, that isn't Jake. You can hang up now." },
};

const reveal = {
  initial: { opacity: 0, y: 28 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: "-80px" },
  transition: { duration: 0.8, ease: [0.22, 1, 0.36, 1] as const },
};

export default function Landing() {
  const [phase, setPhase] = useState<Phase>("call");
  const hero = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: hero, offset: ["start start", "end start"] });
  const fade = useTransform(scrollYProgress, [0, 0.8], [1, 0]);
  const lift = useTransform(scrollYProgress, [0, 1], [0, -80]);
  const cap = CAPTIONS[phase];

  return (
    <div className="landing">
      <nav className="lnav">
        <Link to="/" aria-label="Earshot home">
          <Logo />
        </Link>
        <div className="lnav-links">
          <a href="#how">How it works</a>
          <a href="#research">Research</a>
          <a href="#practice">Practice calls</a>
          <a href="#twilio">Built on Twilio</a>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <Link to="/app" className="btn btn-sm btn-ghost lnav-dash">
            Dashboard
          </Link>
          <Link to="/try" className="btn btn-sm btn-primary">
            Try it <ArrowRight size={15} />
          </Link>
        </div>
      </nav>

      {/* ---------- hero ---------- */}
      <header className="hero" ref={hero}>
        <Suspense fallback={<div className="hero-canvas hero-fallback" />}>
          <HeroScene onPhase={setPhase} />
        </Suspense>
        <div className="hero-vignette" />
        <motion.div className="hero-copy" style={{ opacity: fade, y: lift }}>
          <motion.div className="eyebrow" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.2 }}>
            A voice guardian for older adults · built on Twilio Conversation Relay
          </motion.div>
          <motion.h1 initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 1, ease: [0.22, 1, 0.36, 1] }}>
            A guardian on <span className="italic-halo">every</span> call.
          </motion.h1>
          <motion.p className="hero-sub" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25, duration: 0.9 }}>
            Earshot listens in on your parent's phone calls with their consent. When a caller claims to be family or the bank, it doesn't guess. It <em>checks</em>, by
            calling the real person on the number you saved, then whispers what it found where only your parent can hear it.
          </motion.p>
          <motion.div className="row wrap" style={{ gap: 12 }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.45 }}>
            <Link to="/try" className="btn btn-primary btn-lg">
              <PhoneCall size={18} /> Try a practice call
            </Link>
            <a href="#how" className="btn btn-lg btn-ghost">
              See how it works
            </a>
          </motion.div>
        </motion.div>

        <div className="hero-caption-wrap" aria-live="polite">
          <div className="hero-legend">
            <span>
              <i style={{ background: "var(--ember)" }} /> Caller
            </span>
            <span>
              <i style={{ background: "var(--paper)" }} /> Your parent
            </span>
            <span>
              <i style={{ background: "var(--halo)" }} /> Earshot
            </span>
            <span>
              <i style={{ background: "var(--sage)" }} /> Real family
            </span>
          </div>
          <AnimatePresence mode="wait">
            <motion.div
              key={phase}
              className={`hero-caption hc-${cap.tone}`}
              initial={{ opacity: 0, y: 10, filter: "blur(6px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, y: -8, filter: "blur(6px)" }}
              transition={{ duration: 0.45 }}
            >
              <span className="hc-who">{cap.who}</span>
              <span className="hc-text">“{cap.text}”</span>
            </motion.div>
          </AnimatePresence>
          <div className="hero-steps">
            {(Object.keys(CAPTIONS) as Phase[]).map((p) => (
              <span key={p} className={p === phase ? "on" : ""} />
            ))}
          </div>
        </div>
      </header>

      {/* ---------- stakes ---------- */}
      <section className="lsec stakes">
        <motion.div className="stat" {...reveal}>
          <div className="stat-num serif">$7.7B</div>
          <div className="stat-label">reported lost by adults over 60 to fraud in 2025, up about 59% in a year.</div>
          <a className="stat-src" href="https://www.aarp.org/money/scams-fraud/fbi-ftc-report-2025-losses.html" target="_blank" rel="noreferrer">
            FBI IC3 2025, via AARP
          </a>
        </motion.div>
        <motion.div className="stat" {...reveal} transition={{ ...reveal.transition, delay: 0.1 }}>
          <div className="stat-num serif">~2×</div>
          <div className="stat-label">Government-impersonation scams nearly doubled over the same year.</div>
          <a className="stat-src" href="https://ppc.land/content/files/2026/07/2025_IC3Report.pdf" target="_blank" rel="noreferrer">
            IC3 2025 report
          </a>
        </motion.div>
        <motion.div className="stat" {...reveal} transition={{ ...reveal.transition, delay: 0.2 }}>
          <div className="stat-num serif">Spoken</div>
          <div className="stat-label">in-context warnings during a live call were rated powerful cues by blind and sighted participants alike.</div>
          <a className="stat-src" href="https://arxiv.org/abs/2412.04014" target="_blank" rel="noreferrer">
            Sharevski et al., IEEE S&amp;P 2025
          </a>
        </motion.div>
      </section>

      {/* ---------- verify, don't classify ---------- */}
      <section className="lsec" id="research">
        <motion.div className="sec-head" {...reveal}>
          <div className="eyebrow">The idea</div>
          <h2>
            Verify, <span className="italic-halo">don't</span> classify.
          </h2>
          <p className="dim">
            Most scam tools try to <em>guess</em> whether a voice is fake. Over a phone line that's getting harder: cloned voices are good, and detectors lose accuracy
            through phone audio compression. But the question that matters is simpler: <strong>is this really Jake?</strong> And there's one person who knows for sure.
          </p>
        </motion.div>
        <div className="vs">
          <motion.div className="vs-card vs-old" {...reveal}>
            <div className="eyebrow">Detectors guess</div>
            <ul>
              <li>Score the voice for signs of cloning, which telephone codecs blur.</li>
              <li>False alarms on real family calls erode trust fast.</li>
              <li>A beep or banner pulls attention away from a high-pressure call.</li>
            </ul>
          </motion.div>
          <motion.div className="vs-card vs-new" {...reveal} transition={{ ...reveal.transition, delay: 0.12 }}>
            <div className="eyebrow" style={{ color: "var(--halo)" }}>
              Earshot checks
            </div>
            <ul>
              <li>
                Hears the <em>claim</em> (“it's your grandson”, “this is your bank”).
              </li>
              <li>Calls and texts the real person on the number you saved, in parallel, while the call continues.</li>
              <li>Whispers the answer in a calm voice only your parent hears, with a next step.</li>
            </ul>
          </motion.div>
        </div>
        <motion.blockquote className="pull" {...reveal}>
          “Ask the caller who else in the family knows about this, and then call them myself.”
          <cite>
            A participant aged 70–94 describing their own defence.{" "}
            <a href="https://arxiv.org/abs/2508.11579" target="_blank" rel="noreferrer">
              LaRubbio et al., SOUPS 2025
            </a>
            . Earshot does this for them, in seconds, mid-call.
          </cite>
        </motion.blockquote>
      </section>

      {/* ---------- how ---------- */}
      <section className="lsec" id="how">
        <motion.div className="sec-head" {...reveal}>
          <div className="eyebrow">How it works</div>
          <h2>Four quiet moves, in real time.</h2>
        </motion.div>
        <div className="steps">
          {[
            {
              icon: <PhoneForwarded size={20} />,
              title: "Answer through Earshot",
              text: "Calls to the Earshot number ring your parent as normal. Saved family go straight through. Unknown callers are checked against carrier caller-ID attestation first.",
            },
            {
              icon: <Ear size={20} />,
              title: "Listen for pressure",
              text: "It transcribes as people speak and watches for the shape of a scam: urgency, secrecy, gift cards, a 'government' threat, a request for a code.",
            },
            {
              icon: <UserCheck size={20} />,
              title: "Verify the claim",
              text: "A claim to be family triggers a call and a text to that person's saved number. A claim to be the bank or the IRS gets the official number to call back on.",
            },
            {
              icon: <BellRing size={20} />,
              title: "Whisper, then act",
              text: "A coach channel speaks only to your parent. If it's a scam, Earshot can hold the caller, remove them, and text the family.",
            },
          ].map((s, i) => (
            <motion.div key={s.title} className="step card" {...reveal} transition={{ ...reveal.transition, delay: i * 0.08 }}>
              <div className="step-n mono">0{i + 1}</div>
              <div className="step-icon">{s.icon}</div>
              <h3>{s.title}</h3>
              <p className="dim">{s.text}</p>
            </motion.div>
          ))}
        </div>

        <div className="moments">
          <Moment
            icon={<Hand size={18} />}
            title="Stops a sentence halfway"
            demo={
              <>
                <div className="m-line m-you">
                  “Okay, my card number is four one—<span className="m-cut" />
                </div>
                <div className="m-line m-g">“Margaret, stop. Don't read that number out.”</div>
              </>
            }
          >
            Earshot reads speech as it's being said, so it can step in <em>before</em> a card number, PIN or one-time code is finished, not after.
          </Moment>
          <Moment
            icon={<Timer size={18} />}
            title="Say “Guardian” for a time-out"
            demo={
              <>
                <div className="m-line m-you">“Guardian?”</div>
                <div className="m-line m-sys">Caller placed on hold</div>
                <div className="m-line m-g">“It's just us. What's worrying you about this call?”</div>
              </>
            }
          >
            Fear and urgency are what scams run on. Saying “Guardian”, or pressing 0, puts the caller on hold for a private, calm conversation.
          </Moment>
          <Moment
            icon={<ShieldCheck size={18} />}
            title="Real family, never interrupted"
            demo={
              <>
                <div className="m-line m-sys">Verification: confirmed by Jake</div>
                <div className="m-line m-g">“Good news, Jake confirmed it's really him.”</div>
              </>
            }
          >
            When the check comes back clean, Earshot says so and steps back. Safe words and saved contacts mean genuine calls go untouched.
          </Moment>
        </div>
      </section>

      {/* ---------- practice ---------- */}
      <section className="lsec practice" id="practice">
        <motion.div className="sec-head" {...reveal}>
          <div className="eyebrow">Scam fire drills</div>
          <h2>
            Warnings fade. <span className="italic-halo">Practice</span> sticks.
          </h2>
          <p className="dim">
            Forewarning works, but it wears off. Earshot can place a consented practice call: a realistic scammer, voiced by AI, with the guardian coaching live. Afterwards
            there's a plain-language debrief and a resilience score you can track over time.
          </p>
        </motion.div>
        <motion.div className="practice-grid" {...reveal}>
          {["A grandchild in trouble", "The tax office", "Your bank's fraud team", "Computer support", "You've won a prize", "A genuine check-in"].map((t, i) => (
            <div key={t} className={`ptile ${i === 5 ? "ptile-safe" : ""}`}>
              <span className="mono muted">0{i + 1}</span>
              <span>{t}</span>
              {i === 5 && <span className="pill pill-sage">not a scam</span>}
            </div>
          ))}
        </motion.div>
        <div className="row wrap" style={{ gap: 12, marginTop: 28 }}>
          <Link to="/try" className="btn btn-primary">
            <Sparkles size={16} /> Try one now, in your browser
          </Link>
          <span className="hint">No sign-up. Families can also send consented practice calls to a real phone from the dashboard.</span>
        </div>
      </section>

      {/* ---------- second opinion ---------- */}
      <section className="lsec second" id="second-opinion">
        <div className="second-grid">
          <motion.div className="sec-head" {...reveal}>
            <div className="eyebrow">The second-opinion line</div>
            <h2>
              Already hung up? <span className="italic-halo">Call Earshot.</span>
            </h2>
            <p className="dim">
              Most scam calls happen when nobody is set up to listen. So anyone can ring the Earshot number, press 6 and describe the call in their own words. Earshot names
              the warning signs, and if the caller claimed to be family, it checks with that person on the number the family saved, then tells you what they said. If money
              has already gone, it walks you through what to do next.
            </p>
            <Link to="/try" className="btn btn-ghost" style={{ marginTop: 18 }}>
              <Sparkles size={16} /> Try it in your browser
            </Link>
          </motion.div>
          <motion.div className="second-call card" {...reveal} aria-label="Example second-opinion call">
            {[
              ["you", "A young man said he was my grandson Jake. He's been arrested, needs bail in gift cards, and begged me not to tell his mother."],
              ["earshot", "That sounds like a scam. Real authorities never ask for bail in gift cards, or for secrecy. Would you like me to check with Jake right now?"],
              ["you", "Yes, please."],
              ["earshot", "Jake says that wasn't him. That call was a scam, so please don't send anything."],
            ].map(([who, text], i) => (
              <div key={i} className={`second-line second-${who}`}>
                <span className="mono muted">{who === "you" ? "You" : "Earshot"}</span>
                <p>{text}</p>
              </div>
            ))}
          </motion.div>
        </div>
      </section>

      {/* ---------- twilio ---------- */}
      <section className="lsec" id="twilio">
        <motion.div className="sec-head" {...reveal}>
          <div className="eyebrow">Built on Twilio</div>
          <h2>Real calls, not a demo loop.</h2>
        </motion.div>
        <div className="stack-grid">
          {[
            ["Conversation Relay", "Streams speech-to-text and text-to-speech over a WebSocket, with partial results, interruption, two voices and DTMF."],
            ["Conference coaching", "Earshot joins as a coach: your parent hears it, the caller doesn't. Hold and remove the caller on demand."],
            ["STIR/SHAKEN + Lookup", "Caller-ID attestation and line-type intelligence score a caller before anyone says hello."],
            ["Programmable Voice", "Out-of-band verification calls with answering-machine detection, placed in parallel with the live call."],
            ["Messaging", "Verification texts the real family member can answer, and alerts when a scam is caught."],
            ["Verify", "One-time codes so practice calls only reach people who said yes."],
          ].map(([t, d], i) => (
            <motion.div key={t} className="stack-item" {...reveal} transition={{ ...reveal.transition, delay: i * 0.05 }}>
              <div className="stack-t">{t}</div>
              <div className="dim">{d}</div>
            </motion.div>
          ))}
        </div>
      </section>

      {/* ---------- dignity ---------- */}
      <section className="lsec dignity">
        <motion.div className="sec-head" {...reveal}>
          <Lock size={22} color="var(--halo)" />
          <h2>Protection that respects the person.</h2>
        </motion.div>
        <div className="dignity-grid">
          {[
            ["Consent first", "Your parent sets this up with you. Callers can be told the line is protected."],
            ["They stay in charge", "Earshot advises. It only acts on its own, by holding a caller, when the danger is clear."],
            ["Numbers never stored", "Card numbers, codes and other long digit runs are redacted before anything is saved or shown."],
            ["Family in the loop", "The people you choose get a text when something serious happens, not a recording."],
          ].map(([t, d]) => (
            <motion.div key={t} {...reveal}>
              <div className="dg-t serif">{t}</div>
              <div className="dim">{d}</div>
            </motion.div>
          ))}
        </div>
      </section>

      <section className="lsec final">
        <motion.h2 {...reveal}>
          The scammer has a script.
          <br />
          <span className="italic-halo">Now your parent has backup.</span>
        </motion.h2>
        <motion.div className="row wrap" style={{ gap: 12, justifyContent: "center" }} {...reveal}>
          <Link to="/app" className="btn btn-primary btn-lg">
            Set up Earshot <ArrowRight size={18} />
          </Link>
          <Link to="/try" className="btn btn-lg">
            Try a practice call
          </Link>
        </motion.div>
      </section>

      <footer className="lfoot">
        <Logo size={20} />
        <span className="muted">An open-source scam guardian. Research and sources are linked from the repository.</span>
      </footer>
    </div>
  );
}

function Moment({ icon, title, children, demo }: { icon: ReactNode; title: string; children: ReactNode; demo: ReactNode }) {
  return (
    <motion.div className="moment card" {...reveal}>
      <div className="moment-demo">
        <span className="moment-tag eyebrow">Illustration</span>
        {demo}
      </div>
      <div className="moment-body">
        <div className="row" style={{ color: "var(--halo)" }}>
          {icon}
          <h3>{title}</h3>
        </div>
        <p className="dim">{children}</p>
      </div>
    </motion.div>
  );
}
