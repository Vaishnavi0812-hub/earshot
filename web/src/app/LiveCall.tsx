import { AnimatePresence, motion } from "framer-motion";
import { Ban, Pause, PhoneOff, Play, ShieldAlert, UserX } from "lucide-react";
import { useEffect, useState } from "react";
import { RiskDial, Transcript, useToast, VerificationCard } from "../components/ui";
import { api, type CallerSignals } from "../lib/api";
import { duration, formatPhone, isAdvice, MODE_COPY, OUTCOME_COPY } from "../lib/format";
import { isActive, type CallState } from "../lib/live";

export function useNow(active: boolean, every = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(t);
  }, [active, every]);
  return now;
}

const STAGES = ["opening", "trust_building", "pressure", "request", "extraction"];

export function LiveCallPanel({
  state,
  protectedName,
  compact = false,
  onSimAnswer,
}: {
  state: CallState;
  protectedName: string;
  compact?: boolean;
  onSimAnswer?: (id: string, answer: "confirmed" | "denied") => void;
}) {
  const call = state.call;
  const active = isActive(call);
  useNow(active);
  const toast = useToast();
  const [held, setHeld] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const verifications = Object.values(state.verifications).sort((a, b) => b.startedAt - a.startedAt);

  if (!call) return null;
  const other = call.mode === "live" ? call.fromNumber : call.toNumber;

  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast(ok, "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "That didn't work", "error");
    } finally {
      setBusy(null);
    }
  };

  const advice = isAdvice(call);
  const names = {
    caller: call.mode === "live" ? "Caller" : "Practice caller",
    protected: protectedName,
    mixed: "Call audio",
  };

  return (
    <div className={`livecall ${compact ? "livecall-compact" : ""} risk-${state.risk >= 70 ? "danger" : state.risk >= 35 ? "watch" : "calm"}`}>
      <div className="livecall-head">
        <div className="row wrap" style={{ gap: 10 }}>
          {active ? (
            <span className="pill pill-ember">
              <span className="dot dot-live" /> {call.status === "in-progress" ? "On the call" : call.status}
            </span>
          ) : (
            <span className={`pill pill-${OUTCOME_COPY[call.outcome ?? ""]?.tone ?? "dusk"}`}>{OUTCOME_COPY[call.outcome ?? ""]?.label ?? call.status}</span>
          )}
          <span className="pill">{MODE_COPY[call.mode]}</span>
          {(call.mode === "live" || call.mode === "drill") && other && <span className="mono dim">{formatPhone(other)}</span>}
        </div>
        <span className="mono livecall-clock">{duration(call.startedAt, call.endedAt)}</span>
      </div>

      <div className="livecall-body">
        <div className="livecall-transcript card">
          <Transcript lines={state.lines} partial={state.partial} names={names} guardianTag={advice ? null : undefined} emptyText={active ? "Waiting for someone to speak…" : "No transcript was recorded."} />
        </div>

        <div className="livecall-side">
          <div className="card card-pad risk-card">
            <RiskDial risk={state.risk} size={compact ? 140 : 168} />
            <div className="stagebar" aria-label={`Stage: ${state.stage}`}>
              {STAGES.map((s) => (
                <span key={s} className={STAGES.indexOf(state.stage) >= STAGES.indexOf(s) ? "on" : ""} title={s} />
              ))}
            </div>
            <div className="eyebrow" style={{ textAlign: "center" }}>
              Stage · {state.stage === "resolved" ? "resolved" : state.stage.replace("_", " ")}
            </div>
          </div>

          <div className="card card-pad">
            <div className="eyebrow" style={{ marginBottom: 10 }}>
              {advice ? "Warning signs in the account" : "Pressure tactics heard"}
            </div>
            {state.tactics.length === 0 ? (
              <div className="hint">None yet.</div>
            ) : (
              <div className="row wrap" style={{ gap: 6 }}>
                <AnimatePresence>
                  {state.tactics.map((t) => (
                    <motion.span key={t.id} className="pill pill-ember" title={t.explanation} initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}>
                      {t.label}
                    </motion.span>
                  ))}
                </AnimatePresence>
              </div>
            )}
          </div>

          <AnimatePresence>
            {verifications.map((v) => (
              <VerificationCard key={v.id} v={v} onSimAnswer={onSimAnswer} />
            ))}
          </AnimatePresence>

          {call.signals && <SignalsCard signals={call.signals} />}

          {active && call.mode === "live" && (
            <div className="card card-pad stack">
              <div className="eyebrow">Step in</div>
              <div className="actions">
                <button
                  className="btn btn-sm"
                  disabled={busy !== null}
                  onClick={() =>
                    run(
                      "hold",
                      async () => {
                        await api.hold(call.id, !held);
                        setHeld(!held);
                      },
                      held ? "Caller is back on the line" : "Caller placed on hold",
                    )
                  }
                >
                  {held ? <Play size={15} /> : <Pause size={15} />} {held ? "Resume caller" : "Hold caller"}
                </button>
                <button className="btn btn-sm btn-danger" disabled={busy !== null} onClick={() => run("drop", () => api.dropCaller(call.id), "Caller removed from the call")}>
                  <UserX size={15} /> Remove caller
                </button>
                {call.fromNumber && (
                  <button className="btn btn-sm" disabled={busy !== null} onClick={() => run("block", () => api.block(call.fromNumber!, "Blocked from a live call"), "Number blocked")}>
                    <Ban size={15} /> Block number
                  </button>
                )}
                <button className="btn btn-sm btn-ghost" disabled={busy !== null} onClick={() => run("end", () => api.hangup(call.id), "Call ended")}>
                  <PhoneOff size={15} /> End call
                </button>
              </div>
              <div className="hint">Holding or removing the caller never disconnects {protectedName}. Earshot stays to explain what happened.</div>
            </div>
          )}
          {active && call.mode === "drill" && (
            <button className="btn btn-sm btn-ghost" disabled={busy !== null} onClick={() => run("end", () => api.hangup(call.id), "Practice call ended")}>
              <PhoneOff size={15} /> End practice call
            </button>
          )}

          {Object.keys(state.latency).length > 0 && (
            <div className="latency">
              {Object.entries(state.latency).map(([k, v]) => (
                <span key={k} className="mono">
                  {k.replace(/_/g, " ")} <b>{Math.round(v)}ms</b>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const ATTEST: Record<string, { label: string; tone: string }> = {
  A: { label: "Carrier verified this number", tone: "sage" },
  B: { label: "Carrier knows the caller, not the number", tone: "halo" },
  C: { label: "Carrier can't vouch for this number", tone: "ember" },
  failed: { label: "Caller ID failed verification", tone: "ember" },
  none: { label: "No caller-ID attestation", tone: "dusk" },
};

function SignalsCard({ signals }: { signals: CallerSignals }) {
  const a = ATTEST[signals.attestation ?? "none"] ?? ATTEST.none!;
  return (
    <div className="card card-pad stack">
      <div className="row eyebrow">
        <ShieldAlert size={13} /> Before hello
      </div>
      <span className={`pill pill-${a.tone}`}>{a.label}</span>
      {signals.lineType && (
        <div className="kv">
          <span className="muted">Line type</span>
          <span>{signals.lineType}</span>
        </div>
      )}
      {signals.carrier && (
        <div className="kv">
          <span className="muted">Carrier</span>
          <span>{signals.carrier}</span>
        </div>
      )}
      {signals.callerName && (
        <div className="kv">
          <span className="muted">Caller name</span>
          <span>{signals.callerName}</span>
        </div>
      )}
      {signals.notes.map((n) => (
        <div key={n} className="hint">
          {n}
        </div>
      ))}
    </div>
  );
}
