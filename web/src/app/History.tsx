import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Empty, ErrorNote, Skeleton } from "../components/ui";
import { api } from "../lib/api";
import { useResource } from "../lib/format";
import { useLiveFeed } from "../lib/live";
import { CallRow } from "./Overview";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "live", label: "Protected calls" },
  { id: "drill", label: "Practice calls" },
  { id: "sim", label: "Simulator" },
  { id: "flagged", label: "Flagged" },
] as const;

export default function History() {
  const feed = useLiveFeed();
  const res = useResource(() => api.calls(), [feed.order.length]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");

  const calls = useMemo(() => {
    const merged = (res.data ?? []).map((c) => feed.calls[c.id]?.call ?? c);
    return merged.filter((c) => (filter === "all" ? true : filter === "flagged" ? c.riskMax >= 70 : c.mode === filter));
  }, [res.data, feed.calls, filter]);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">History</div>
          <h1>Every call, explained.</h1>
          <p className="dim page-lede">Transcripts are saved with long numbers removed. Open a call to see what Earshot heard, what it checked and what it said.</p>
        </div>
      </header>
      <div className="seg seg-wrap" role="tablist">
        {FILTERS.map((f) => (
          <button key={f.id} role="tab" aria-selected={filter === f.id} className={filter === f.id ? "on" : ""} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>
      {res.error && <ErrorNote error={res.error} onRetry={res.reload} />}
      <section className="card card-pad">
        {res.loading && !res.data ? (
          <div className="stack">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} h={44} />
            ))}
          </div>
        ) : calls.length === 0 ? (
          <Empty
            title={filter === "all" ? "No calls yet" : "Nothing here"}
            action={
              <Link to="/app/practice" className="btn btn-primary">
                Run a practice call
              </Link>
            }
          >
            {filter === "all" ? "Calls appear here once someone rings the Earshot number or you run a practice call." : "No calls match this filter."}
          </Empty>
        ) : (
          <div className="mini-list">
            {calls.map((c) => (
              <CallRow key={c.id} c={c} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
