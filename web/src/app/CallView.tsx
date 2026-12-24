import { motion } from "framer-motion";
import { ArrowLeft, CheckCircle2, Flag, Lightbulb } from "lucide-react";
import { useEffect, useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import { ErrorNote, Skeleton } from "../components/ui";
import { api, type CallRecord } from "../lib/api";
import { clock, MODE_COPY, useResource } from "../lib/format";
import { isActive, replayEvents, useLiveFeed } from "../lib/live";
import { LiveCallPanel } from "./LiveCall";

export default function CallView() {
  const { id = "" } = useParams();
  const feed = useLiveFeed();
  const res = useResource(async () => {
    const [detail, household] = await Promise.all([api.call(id), api.household()]);
    return { detail, household };
  }, [id]);

  const live = feed.calls[id];
  const ended = live?.call?.endedAt ?? null;

  // Reload once the call ends, and keep checking briefly while the debrief is written.
  useEffect(() => {
    if (ended) void res.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended]);
  const call = res.data?.detail.call;
  const waitingForSummary = Boolean(call?.endedAt && !call.summary && call.outcome !== "failed");
  useEffect(() => {
    if (!waitingForSummary) return;
    let n = 0;
    const t = window.setInterval(() => {
      if (++n > 12) window.clearInterval(t);
      void res.reload();
    }, 2500);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingForSummary]);

  const replay = useMemo(() => (res.data ? replayEvents(res.data.detail.call, res.data.detail.events, res.data.detail.verifications) : null), [res.data]);
  const showLive = live && isActive(live.call);
  const state = showLive ? live : replay;
  const name = res.data?.household.protectedName ?? "Margaret";

  return (
    <div className="page">
      <div className="row">
        <Link to="/app/calls" className="btn btn-sm btn-ghost">
          <ArrowLeft size={15} /> All calls
        </Link>
      </div>
      {res.error && <ErrorNote error={res.error} onRetry={res.reload} />}
      {!state ? (
        <div className="stack">
          <Skeleton h={48} w="50%" />
          <Skeleton h={420} r={22} />
        </div>
      ) : (
        <>
          <header className="page-head">
            <div>
              <div className="eyebrow">
                {MODE_COPY[state.call?.mode ?? "live"]} · {state.call ? new Date(state.call.startedAt).toLocaleString() : ""}
              </div>
              <h1>{state.call?.summary?.headline ?? (showLive ? "Happening now" : "Call record")}</h1>
            </div>
          </header>
          {state.call && call && !showLive && <Debrief call={call} waiting={waitingForSummary} />}
          <LiveCallPanel state={state} protectedName={name} />
          {!showLive && res.data && res.data.detail.events.length > 0 && <Timeline events={res.data.detail.events} />}
        </>
      )}
    </div>
  );
}

export function Debrief({ call, waiting }: { call: CallRecord; waiting: boolean }) {
  const s = call.summary;
  const score = call.score;
  return (
    <section className="debrief">
      {score !== null && (
        <motion.div className="card card-pad score-card" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}>
          <ScoreRing score={score} />
          <div className="stack" style={{ gap: 6 }}>
            {(s?.scoreBreakdown ?? []).filter((b, i) => i === 0 || b.delta !== 0).map((b) => (
              <div key={b.label} className="kv">
                <span className="dim">{b.label}</span>
                <span className={`mono ${b.delta < 0 ? "neg" : "pos"}`}>
                  {b.delta > 0 ? "+" : ""}
                  {b.delta}
                </span>
              </div>
            ))}
          </div>
        </motion.div>
      )}
      {waiting ? (
        <div className="card card-pad debrief-cols">
          <div className="row dim">
            <span className="spinner" /> Writing the debrief…
          </div>
        </div>
      ) : s ? (
        <div className="debrief-cols">
          <DebriefList icon={<Flag size={16} />} tone="ember" title="Red flags" items={s.redFlags} />
          <DebriefList icon={<CheckCircle2 size={16} />} tone="sage" title="What went well" items={s.whatWentWell} />
          <DebriefList icon={<Lightbulb size={16} />} tone="halo" title="Next time" items={s.nextTime} />
        </div>
      ) : null}
    </section>
  );
}

function DebriefList({ icon, title, items, tone }: { icon: React.ReactNode; title: string; items: string[]; tone: string }) {
  if (!items.length) return null;
  return (
    <div className={`card card-pad dlist dlist-${tone}`}>
      <div className="row dlist-head">
        {icon} {title}
      </div>
      <ul>
        {items.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
    </div>
  );
}

function ScoreRing({ score }: { score: number }) {
  const r = 46;
  const c = 2 * Math.PI * r;
  const color = score >= 75 ? "var(--sage)" : score >= 45 ? "var(--halo)" : "var(--ember)";
  return (
    <div className="score-ring">
      <svg viewBox="0 0 110 110" width="128" height="128">
        <circle cx="55" cy="55" r={r} fill="none" stroke="var(--ink-700)" strokeWidth="7" />
        <motion.circle
          cx="55"
          cy="55"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: c * (1 - score / 100) }}
          transition={{ duration: 1.2, ease: [0.22, 1, 0.36, 1] }}
          transform="rotate(-90 55 55)"
        />
      </svg>
      <div className="score-ring-label">
        <span className="serif">{score}</span>
        <span className="eyebrow">Resilience</span>
      </div>
    </div>
  );
}

const TIMELINE_TYPES: Record<string, string> = {
  claim: "Identity claim heard",
  analysis: "Model assessment",
  consult: "Private time-out",
  "guardian.joined": "Guardian joined",
  "verification.started": "Out-of-band check started",
  "verification.answer": "Family answered the check",
  "verification.resolved": "Check resolved",
  dtmf: "Keypad press",
};

function Timeline({ events }: { events: { at: number; type: string; payload: Record<string, unknown> }[] }) {
  const items = events.filter((e) => TIMELINE_TYPES[e.type]);
  if (!items.length) return null;
  return (
    <section className="card card-pad">
      <h2 className="h-sm" style={{ marginBottom: 14 }}>
        Behind the scenes
      </h2>
      <ol className="timeline">
        {items.map((e, i) => (
          <li key={i}>
            <span className="mono muted">{clock(e.at)}</span>
            <span>
              <b>{TIMELINE_TYPES[e.type]}</b>
              <span className="dim"> {describe(e.type, e.payload)}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function describe(type: string, p: Record<string, unknown>) {
  if (type === "analysis") return `risk ${p.risk}, ${String(p.stage ?? "").replace("_", " ")}${p.rationale ? `: ${p.rationale}` : ""}`;
  if (type === "claim") {
    const who = String(p.who ?? p.organization ?? "");
    return who ? `(${p.kind}: ${who})` : `(${p.kind})`;
  }
  if (type === "verification.answer") return `${p.result} by ${p.how}`;
  if (type === "verification.started") return `calling and texting ${p.contact}`;
  if (type === "verification.resolved") return `${p.outcome}${p.detail ? `: ${p.detail}` : ""}`;
  if (type === "dtmf") return `pressed ${p.digit}`;
  return "";
}
