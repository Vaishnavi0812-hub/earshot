import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, Building2, Check, Laptop, MonitorSmartphone, Phone, ShieldCheck, Users } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, Skeleton, useToast } from "../components/ui";
import { api, ApiError, type CallRecord, type Scenario } from "../lib/api";
import { useResource } from "../lib/format";
import { seedCall, useLiveFeed } from "../lib/live";
import { LiveCallPanel } from "./LiveCall";
import { Simulator } from "./Simulator";

const DIFF: Record<string, string> = { gentle: "Gentle", realistic: "Realistic", tough: "Tough" };

export default function Practice() {
  const res = useResource(async () => {
    const [scenarios, contacts, status, household] = await Promise.all([api.scenarios(), api.contacts(), api.status(), api.household()]);
    return { scenarios, contacts, status, household };
  });
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [mode, setMode] = useState<"phone" | "sim">("sim");
  const [verifyContactId, setVerifyContactId] = useState<string | null>(null);
  const [running, setRunning] = useState<"sim" | CallRecord | null>(null);

  useEffect(() => {
    if (res.data?.status.features.calls) setMode("phone");
  }, [res.data?.status.features.calls]);

  useEffect(() => {
    const first = res.data?.contacts.find((c) => c.verifier);
    if (first && verifyContactId === null) setVerifyContactId(first.id);
  }, [res.data, verifyContactId]);

  const name = res.data?.household.protectedName ?? "Margaret";

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Scam fire drills</div>
          <h1>
            Practise on a <span className="italic-halo">safe</span> scammer.
          </h1>
          <p className="dim page-lede">
            A realistic scam call, voiced by AI, with Earshot coaching live. It ends with a plain-language debrief. One scenario is a genuine call, to check Earshot stays
            quiet when it should.
          </p>
        </div>
      </header>

      {res.error && <ErrorNote error={res.error} onRetry={res.reload} />}

      {running === "sim" && scenario ? (
        <Simulator scenario={scenario} verifyContactId={scenario.claimKind === "family" ? verifyContactId : null} protectedName={name} onExit={() => setRunning(null)} />
      ) : running && typeof running === "object" ? (
        <PhoneRun call={running} protectedName={name} onDone={() => setRunning(null)} />
      ) : (
        <>
          <section>
            <div className="step-label">
              <span className="mono">1</span> Pick a scenario
            </div>
            <div className="scenario-grid">
              {res.loading && !res.data
                ? [0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} h={150} r={22} />)
                : res.data?.scenarios.map((s) => (
                    <button key={s.id} className={`scenario card ${scenario?.id === s.id ? "selected" : ""} ${s.isScam ? "" : "scenario-safe"}`} onClick={() => setScenario(s)}>
                      <div className="spread">
                        <span className="scenario-icon">{s.claimKind === "family" ? <Users size={17} /> : s.id === "tech-support" ? <Laptop size={17} /> : <Building2 size={17} />}</span>
                        <span className={`pill ${s.isScam ? "" : "pill-sage"}`}>{s.isScam ? DIFF[s.difficulty] : "Not a scam"}</span>
                      </div>
                      <div className="scenario-title serif">{s.title}</div>
                      <div className="scenario-sum dim">{s.summary}</div>
                      <div className="scenario-persona mono muted">Caller · {s.persona}</div>
                      {scenario?.id === s.id && (
                        <motion.span className="scenario-check" layoutId="scenario-check">
                          <Check size={14} />
                        </motion.span>
                      )}
                    </button>
                  ))}
            </div>
          </section>

          <AnimatePresence>
            {scenario && res.data && (
              <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="practice-setup">
                <div className="step-label">
                  <span className="mono">2</span> How should it reach you?
                </div>
                <div className="seg" role="tablist">
                  <button role="tab" aria-selected={mode === "phone"} className={mode === "phone" ? "on" : ""} onClick={() => setMode("phone")}>
                    <Phone size={16} /> Real phone call
                  </button>
                  <button role="tab" aria-selected={mode === "sim"} className={mode === "sim" ? "on" : ""} onClick={() => setMode("sim")}>
                    <MonitorSmartphone size={16} /> In this browser
                  </button>
                </div>

                {scenario.claimKind === "family" && (
                  <div className="card card-pad verify-pick">
                    <div className="row" style={{ gap: 8 }}>
                      <ShieldCheck size={16} color="var(--halo)" />
                      <b>Who should Earshot check with?</b>
                    </div>
                    <p className="hint">
                      When the caller claims to be family, Earshot calls and texts this person's saved number. Pick yourself to answer the check live.
                      {mode === "sim" && !res.data.status.features.calls && " Phone checks need Twilio; without it the simulator shows how Earshot handles an unreachable contact."}
                    </p>
                    {res.data.contacts.filter((c) => c.verifier).length === 0 ? (
                      <div className="hint">
                        No family contacts yet. <Link to="/app/family">Add one</Link> to try live verification.
                      </div>
                    ) : (
                      <select className="input" value={verifyContactId ?? ""} onChange={(e) => setVerifyContactId(e.target.value || null)}>
                        <option value="">Nobody (skip the check)</option>
                        {res.data.contacts
                          .filter((c) => c.verifier)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} · {c.relationship} · {c.phone}
                            </option>
                          ))}
                      </select>
                    )}
                  </div>
                )}

                {mode === "phone" ? (
                  res.data.status.features.calls ? (
                    <PhoneLaunch
                      scenario={scenario}
                      verifyContactId={scenario.claimKind === "family" ? verifyContactId : null}
                      defaultPhone={res.data.household.protectedPhone ?? ""}
                      onStarted={(c) => {
                        seedCall(c);
                        setRunning(c);
                      }}
                    />
                  ) : (
                    <div className="card card-pad stack">
                      <b>Phone calls aren't connected yet.</b>
                      <span className="dim">
                        This server has no Twilio credentials or public URL configured. The browser simulator runs exactly the same guardian, so you can try it now.
                      </span>
                      <div className="row wrap">
                        <button className="btn btn-primary" onClick={() => setMode("sim")}>
                          Use the browser
                        </button>
                        <Link to="/app/system" className="btn btn-ghost">
                          What's missing?
                        </Link>
                      </div>
                    </div>
                  )
                ) : (
                  <div className="row wrap">
                    <button className="btn btn-primary btn-lg" onClick={() => setRunning("sim")}>
                      <MonitorSmartphone size={18} /> Open the simulator
                    </button>
                    {!res.data.status.features.llm && (
                      <span className="hint">No language model is configured, so the caller follows a fixed script. The guardian's rules run in full.</span>
                    )}
                  </div>
                )}
              </motion.section>
            )}
          </AnimatePresence>
        </>
      )}
    </div>
  );
}

function PhoneLaunch({ scenario, verifyContactId, defaultPhone, onStarted }: { scenario: Scenario; verifyContactId: string | null; defaultPhone: string; onStarted: (c: CallRecord) => void }) {
  const toast = useToast();
  const [phone, setPhone] = useState(defaultPhone);
  const [stage, setStage] = useState<"phone" | "code" | "ready">("phone");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^\+[1-9]\d{6,14}$/.test(phone.trim());

  useEffect(() => {
    setStage("phone");
    setError(null);
    if (!valid) return;
    let cancel = false;
    api
      .consent(phone.trim())
      .then((r) => !cancel && r.consented && setStage("ready"))
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [phone, valid]);

  const wrap = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const requestCode = (e: FormEvent) => {
    e.preventDefault();
    void wrap(async () => {
      const r = await api.consentStart(phone.trim());
      if (r.consented) {
        setStage("ready");
        toast("Consent recorded for this number", "ok");
      } else {
        setStage("code");
        toast("We texted a code to that number", "info");
      }
    });
  };

  const checkCode = (e: FormEvent) => {
    e.preventDefault();
    void wrap(async () => {
      await api.consentCheck(phone.trim(), code.trim());
      setStage("ready");
    });
  };

  const launch = () =>
    void wrap(async () => {
      try {
        onStarted(await api.startDrill({ phone: phone.trim(), scenarioId: scenario.id, verifyContactId }));
      } catch (e) {
        if (e instanceof ApiError && e.body.needsConsent) setStage("phone");
        throw e;
      }
    });

  return (
    <div className="card card-pad stack phone-launch">
      {stage !== "code" ? (
        <form className="stack" onSubmit={requestCode}>
          <div className="field">
            <label htmlFor="drill-phone">Number to call</label>
            <input id="drill-phone" className="input mono" placeholder="+14155550123" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" />
            <span className="hint">International format. The person who answers must agree to the practice call first.</span>
          </div>
          {stage === "phone" && (
            <button className="btn" disabled={!valid || busy}>
              {busy && <span className="spinner" />} Confirm consent
            </button>
          )}
        </form>
      ) : (
        <form className="stack" onSubmit={checkCode}>
          <div className="field">
            <label htmlFor="otp">Code sent to {phone}</label>
            <input id="otp" className="input mono otp" inputMode="numeric" autoComplete="one-time-code" maxLength={10} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} autoFocus />
          </div>
          <div className="row">
            <button className="btn btn-primary" disabled={code.length < 4 || busy}>
              {busy && <span className="spinner" />} Confirm
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setStage("phone")}>
              Change number
            </button>
          </div>
        </form>
      )}
      {error && <div className="error-text">{error}</div>}
      {stage === "ready" && (
        <motion.div className="row wrap" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
          <span className="pill pill-sage">
            <Check size={13} /> Consent confirmed
          </span>
          <button className="btn btn-primary btn-lg" onClick={launch} disabled={busy}>
            {busy ? <span className="spinner" /> : <Phone size={18} />} Call me now
          </button>
        </motion.div>
      )}
    </div>
  );
}

function PhoneRun({ call, protectedName, onDone }: { call: CallRecord; protectedName: string; onDone: () => void }) {
  const feed = useLiveFeed();
  const state = feed.calls[call.id];
  const ended = Boolean(state?.call?.endedAt);
  return (
    <div className="stack">
      <div className="row wrap">
        <button className="btn btn-sm btn-ghost" onClick={onDone}>
          <ArrowLeft size={15} /> Scenarios
        </button>
        <span className="dim">{ended ? "The practice call has ended." : "Your phone should ring in a moment. Answer it and play along."}</span>
        {ended && (
          <Link className="btn btn-sm btn-primary" to={`/app/calls/${call.id}`}>
            View debrief
          </Link>
        )}
      </div>
      {state && <LiveCallPanel state={state} protectedName={protectedName} />}
    </div>
  );
}
