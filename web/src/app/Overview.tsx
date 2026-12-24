import { motion } from "framer-motion";
import { ArrowRight, Check, Circle, PhoneCall } from "lucide-react";
import { Link } from "react-router-dom";
import { Empty, ErrorNote, Skeleton } from "../components/ui";
import { api, type CallRecord, type Contact, type Household, type Status } from "../lib/api";
import { formatPhone, MODE_COPY, OUTCOME_COPY, timeAgo, useResource } from "../lib/format";
import { isActive, useLiveFeed } from "../lib/live";
import { LiveCallPanel } from "./LiveCall";

export default function Overview() {
  const feed = useLiveFeed();
  const res = useResource(async () => {
    const [status, household, contacts, calls] = await Promise.all([api.status(), api.household(), api.contacts(), api.calls()]);
    return { status, household, contacts, calls };
  });

  const activeId = feed.order.find((id) => isActive(feed.calls[id]?.call) && feed.calls[id]?.call?.mode !== "sim");
  const active = activeId ? feed.calls[activeId] : undefined;
  const name = res.data?.household.protectedName ?? "your parent";
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">{greeting}</div>
          <h1>
            {active ? (
              <>
                {name} is on a call <span className="italic-halo">right now.</span>
              </>
            ) : (
              <>
                {name}'s phone is <span className="italic-halo">protected.</span>
              </>
            )}
          </h1>
        </div>
        <Link to="/app/practice" className="btn btn-primary">
          <PhoneCall size={16} /> Practice call
        </Link>
      </header>

      {res.error && <ErrorNote error={res.error} onRetry={res.reload} />}

      {active ? (
        <motion.section initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
          <LiveCallPanel state={active} protectedName={name} />
          <Link to={`/app/calls/${activeId}`} className="btn btn-sm btn-ghost" style={{ marginTop: 12 }}>
            Open full view <ArrowRight size={14} />
          </Link>
        </motion.section>
      ) : (
        <section className="idle card">
          <div className="idle-orb" aria-hidden>
            <span />
            <span />
            <span />
          </div>
          <div className="idle-copy">
            <div className="serif idle-title">All quiet.</div>
            <div className="dim">
              No call in progress. When someone calls {res.data?.status.earshotNumber ? formatPhone(res.data.status.earshotNumber) : "the Earshot number"}, it appears here
              live, with what Earshot hears and what it's checking.
            </div>
          </div>
        </section>
      )}

      <div className="grid-2">
        <section className="card card-pad">
          <div className="spread" style={{ marginBottom: 14 }}>
            <h2 className="h-sm">Setup</h2>
            {res.data && <SetupProgress {...res.data} />}
          </div>
          {res.loading && !res.data ? <ListSkeleton /> : res.data && <Checklist {...res.data} />}
        </section>

        <section className="card card-pad">
          <div className="spread" style={{ marginBottom: 14 }}>
            <h2 className="h-sm">Recent calls</h2>
            <Link to="/app/calls" className="btn btn-sm btn-ghost">
              All calls <ArrowRight size={14} />
            </Link>
          </div>
          {res.loading && !res.data ? (
            <ListSkeleton />
          ) : res.data && res.data.calls.length === 0 ? (
            <Empty title="No calls yet">Run a practice call or the simulator to see how Earshot responds.</Empty>
          ) : (
            <div className="mini-list">
              {res.data?.calls.slice(0, 6).map((c) => (
                <CallRow key={c.id} c={c} />
              ))}
            </div>
          )}
        </section>
      </div>

      {res.data && <Resilience calls={res.data.calls} name={name} />}
    </div>
  );
}

export function CallRow({ c }: { c: CallRecord }) {
  const outcome = OUTCOME_COPY[c.outcome ?? ""];
  return (
    <Link to={`/app/calls/${c.id}`} className="call-row">
      <span className={`risk-chip ${c.riskMax >= 70 ? "danger" : c.riskMax >= 35 ? "watch" : "calm"}`}>{c.riskMax}</span>
      <span className="grow">
        <span className="call-row-title">{c.summary?.headline ?? (c.mode === "live" ? formatPhone(c.fromNumber) : MODE_COPY[c.mode])}</span>
        <span className="call-row-meta muted">
          {MODE_COPY[c.mode]} · {timeAgo(c.startedAt)}
        </span>
      </span>
      {isActive(c) ? (
        <span className="pill pill-ember">
          <span className="dot dot-live" /> Live
        </span>
      ) : outcome ? (
        <span className={`pill pill-${outcome.tone}`}>{outcome.label}</span>
      ) : null}
    </Link>
  );
}

type Data = { status: Status; household: Household; contacts: Contact[]; calls: CallRecord[] };

function items(d: Data) {
  return [
    { done: Boolean(d.household.protectedPhone), label: `Add ${d.household.protectedName}'s phone number`, to: "/app/family" },
    { done: d.contacts.some((c) => c.verifier), label: "Save a family member Earshot can check with", to: "/app/family" },
    { done: d.household.hasSafeWord, label: "Choose a family safe word", to: "/app/family" },
    { done: d.calls.some((c) => c.mode !== "live" && c.endedAt), label: "Run a first practice call", to: "/app/practice" },
    { done: d.status.features.calls, label: "Connect Twilio for real phone calls", to: "/app/system" },
    { done: d.status.features.llm, label: "Connect a language model for natural conversation", to: "/app/system" },
  ];
}

function SetupProgress(d: Data) {
  const list = items(d);
  const done = list.filter((i) => i.done).length;
  return (
    <span className="mono muted" style={{ fontSize: 13 }}>
      {done}/{list.length}
    </span>
  );
}

function Checklist(d: Data) {
  return (
    <div className="checklist">
      {items(d).map((i) => (
        <Link key={i.label} to={i.to} className={`check ${i.done ? "done" : ""}`}>
          {i.done ? <Check size={16} /> : <Circle size={16} />}
          <span className="grow">{i.label}</span>
          {!i.done && <ArrowRight size={14} className="muted" />}
        </Link>
      ))}
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="stack">
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} h={38} />
      ))}
    </div>
  );
}

function Resilience({ calls, name }: { calls: CallRecord[]; name: string }) {
  const drills = calls.filter((c) => c.mode !== "live" && c.score !== null).reverse();
  if (drills.length === 0) return null;
  const w = 600;
  const h = 120;
  const pts = drills.map((c, i) => [drills.length === 1 ? w / 2 : (i / (drills.length - 1)) * w, h - ((c.score ?? 0) / 100) * (h - 16) - 8] as const);
  const path = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const latest = drills[drills.length - 1]!.score ?? 0;
  return (
    <section className="card card-pad resilience">
      <div className="spread">
        <div>
          <h2 className="h-sm">{name}'s resilience</h2>
          <div className="hint">Score from each practice call: resisting pressure, not sharing details, and using the guardian.</div>
        </div>
        <div className="serif resilience-num">{latest}</div>
      </div>
      <div className="spark-wrap">
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="spark" role="img" aria-label={`Resilience scores over ${drills.length} practice calls, latest ${latest}`}>
          <defs>
            <linearGradient id="spark-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--halo)" stopOpacity="0.25" />
              <stop offset="1" stopColor="var(--halo)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {drills.length > 1 && <path d={`${path} L${w},${h} L0,${h} Z`} fill="url(#spark-fill)" />}
          {drills.length > 1 && (
            <motion.path d={path} fill="none" stroke="var(--halo)" strokeWidth="2" vectorEffect="non-scaling-stroke" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.2 }} />
          )}
        </svg>
        {pts.map((p, i) => (
          <span key={i} className="spark-dot" style={{ left: `${(p[0] / w) * 100}%`, top: `${(p[1] / h) * 100}%` }} title={`Score ${drills[i]!.score}`} />
        ))}
      </div>
      {drills.length === 1 && <div className="hint">Run a few more practice calls to see a trend.</div>}
    </section>
  );
}
