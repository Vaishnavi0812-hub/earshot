import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Phone, Play } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, Logo } from "../components/ui";
import { type Scenario } from "../lib/api";
import { formatPhone, useResource } from "../lib/format";
import { Debrief } from "../app/CallView";
import { ScenarioGrid } from "../app/ScenarioGrid";
import { Simulator } from "../app/Simulator";
import "../app/app.css";
import "./try.css";

interface DemoInfo {
  enabled: boolean;
  llm: boolean;
  practiceNumber: string | null;
  scenarios: Scenario[];
}

async function loadDemo(): Promise<DemoInfo> {
  const res = await fetch("/api/demo");
  if (!res.ok) throw new Error("Couldn't load the demo. Please refresh.");
  return (await res.json()) as DemoInfo;
}

/** Public try-it page: a practice scam call in the browser, no sign-in needed. */
export default function Try() {
  const demo = useResource(loadDemo);
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [running, setRunning] = useState(false);

  return (
    <div className="try">
        <nav className="try-nav">
          <Link to="/" aria-label="Earshot home">
            <Logo />
          </Link>
          <Link to="/app" className="btn btn-sm btn-ghost">
            Family dashboard <ArrowRight size={14} />
          </Link>
        </nav>

        <main className="try-main">
          {!running && (
            <motion.header className="try-head" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }}>
              <div className="eyebrow">Try Earshot · no sign-up</div>
              <h1>
                Take a scam call. <span className="italic-halo">Safely.</span>
              </h1>
              <p className="dim">
                You'll play Margaret. Take a practice call from a pretend scammer while Earshot whispers guidance only she can hear, or describe a call that worried
                her and let Earshot check it. Talk with your microphone or type. When a caller claims to be family, you answer Earshot's check yourself, as the real
                relative would.
              </p>
              <div className="try-notes">
                <span>No real call is placed and no one is contacted.</span>
                <span>Card numbers and codes are removed before anything is stored.</span>
              </div>
            </motion.header>
          )}

          {demo.error && <ErrorNote error={demo.error} onRetry={demo.reload} />}
          {demo.data && !demo.data.enabled && (
            <div className="card card-pad">
              <b>The public demo is switched off on this server.</b>
            </div>
          )}

          {demo.data?.practiceNumber && !running && (
            <a className="try-phone card" href={`tel:${demo.data.practiceNumber}`}>
              <span className="try-phone-icon">
                <Phone size={18} />
              </span>
              <span className="grow">
                <b>Prefer a real phone call?</b>
                <span className="dim" style={{ display: "block" }}>
                  Call <span className="mono">{formatPhone(demo.data.practiceNumber)}</span> and pick a scenario on the keypad. Same guardian, over Twilio.
                </span>
              </span>
              <ArrowRight size={16} />
            </a>
          )}

          {demo.data?.enabled && !running && (
            <section className="stack" style={{ gap: 14 }}>
              <div className="step-label">
                <span className="mono">1</span> Pick a call
              </div>
              <ScenarioGrid scenarios={demo.data.scenarios} selected={scenario} onSelect={setScenario} />
              <AnimatePresence>
                {scenario && (
                  <motion.div className="row wrap try-go" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                    <button className="btn btn-primary btn-lg" onClick={() => setRunning(true)}>
                      <Play size={18} /> {scenario.mode === "advice" ? "Call Earshot" : "Answer the call"}
                    </button>
                    {!demo.data.llm && <span className="hint">This server has no language model configured, so the caller follows a script. The guardian runs in full.</span>}
                  </motion.div>
                )}
              </AnimatePresence>
            </section>
          )}

          {running && scenario && (
            <section className="stack" style={{ gap: 14 }}>
              <div className="row wrap">
                <button className="btn btn-sm btn-ghost" onClick={() => setRunning(false)}>
                  <ArrowLeft size={15} /> Choose another call
                </button>
                <span className="dim">{scenario.title}</span>
              </div>
              <Simulator
                scenario={scenario}
                verifyContactId={null}
                protectedName="Margaret"
                endpoint="/ws/demo"
                onExit={() => setRunning(false)}
                renderEnded={(call, restart) => (
                  <motion.div className="stack" style={{ gap: 14 }} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
                    {call && call.endedAt ? (
                      <>
                        <h2 className="serif try-debrief-title">{call.summary?.headline ?? "Writing your debrief…"}</h2>
                        <Debrief call={call} waiting={!call.summary} />
                      </>
                    ) : (
                      <div className="card card-pad row">
                        <span className="spinner" /> Wrapping up the call…
                      </div>
                    )}
                    <div className="row wrap">
                      <button className="btn btn-primary" onClick={restart}>
                        Try this call again
                      </button>
                      <button
                        className="btn"
                        onClick={() => {
                          setRunning(false);
                          setScenario(null);
                        }}
                      >
                        Pick a different call
                      </button>
                      <a href="/#how" className="btn btn-ghost">
                        How Earshot works
                      </a>
                    </div>
                  </motion.div>
                )}
              />
            </section>
          )}
        </main>
    </div>
  );
}
