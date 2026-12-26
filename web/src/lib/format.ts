import { useCallback, useEffect, useRef, useState } from "react";

export function formatPhone(p: string | null | undefined) {
  if (!p) return "Unknown number";
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(p);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : p;
}

export function timeAgo(ms: number) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} day${d === 1 ? "" : "s"} ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function clock(ms: number) {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

export function duration(from: number, to: number | null) {
  const s = Math.max(0, Math.round(((to ?? Date.now()) - from) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function riskTone(risk: number): "calm" | "watch" | "danger" {
  return risk >= 70 ? "danger" : risk >= 35 ? "watch" : "calm";
}

export function riskWord(risk: number) {
  return risk >= 85 ? "Scam likely" : risk >= 70 ? "High risk" : risk >= 35 ? "Watching" : "Calm";
}

export const OUTCOME_COPY: Record<string, { label: string; tone: "sage" | "ember" | "halo" | "dusk" }> = {
  resisted: { label: "Resisted", tone: "sage" },
  hung_up: { label: "Hung up", tone: "sage" },
  complied: { label: "Complied", tone: "ember" },
  timeout: { label: "Time-out", tone: "halo" },
  ended_by_user: { label: "Ended", tone: "dusk" },
  genuine: { label: "Genuine call", tone: "sage" },
  dropped: { label: "Caller removed", tone: "sage" },
  failed: { label: "Didn't connect", tone: "dusk" },
  trusted: { label: "Saved contact", tone: "sage" },
  blocked: { label: "Blocked", tone: "sage" },
  unanswered: { label: "Not answered", tone: "dusk" },
  verified_scam: { label: "Scam confirmed", tone: "sage" },
  verified_genuine: { label: "Confirmed genuine", tone: "sage" },
  unverified: { label: "Couldn't verify", tone: "halo" },
  advised: { label: "Advice given", tone: "dusk" },
};

/** The second-opinion line, whichever channel it ran on. */
export const isAdvice = (call: { mode: string; scenarioId?: string | null }) => call.mode === "advice" || call.scenarioId === "second-opinion";

export const MODE_COPY: Record<string, string> = { drill: "Practice call", live: "Protected call", sim: "Simulator", demo: "Try-it demo", advice: "Second opinion" };

/** Minimal async-resource hook with reload and optimistic replace. */
export function useResource<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await loadRef.current());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, error, loading, reload, setData };
}
