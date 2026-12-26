import { AnimatePresence, motion } from "framer-motion";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Verification } from "../lib/api";
import type { Line } from "../lib/live";
import { clock, riskTone, riskWord } from "../lib/format";

// ---------- brand ----------

export function Logo({ size = 26, withWord = true }: { size?: number; withWord?: boolean }) {
  return (
    <span className="row" style={{ gap: 10 }}>
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
        <circle cx="16" cy="16" r="12.5" fill="none" stroke="var(--halo)" strokeWidth="2.2" strokeDasharray="62 16" strokeLinecap="round" transform="rotate(-120 16 16)" />
        <circle cx="16" cy="16" r="5.2" fill="var(--paper)" />
      </svg>
      {withWord && (
        <span className="serif" style={{ fontSize: size * 0.82, letterSpacing: "-0.02em", fontWeight: 500 }}>
          Earshot
        </span>
      )}
    </span>
  );
}

// ---------- risk dial ----------

export function RiskDial({ risk, size = 168, label = true }: { risk: number; size?: number; label?: boolean }) {
  const tone = riskTone(risk);
  const color = tone === "danger" ? "var(--ember)" : tone === "watch" ? "var(--halo)" : "var(--sage)";
  const r = 42;
  const arc = Math.PI * 1.5 * r; // 270 degrees
  const pct = Math.max(0, Math.min(100, risk)) / 100;
  return (
    <div className="risk-dial" style={{ width: size, height: size }} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={risk} aria-label="Scam risk">
      <svg viewBox="0 0 100 100" width={size} height={size}>
        <defs>
          <filter id="dial-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="2.4" />
          </filter>
        </defs>
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--ink-700)" strokeWidth="6" strokeDasharray={`${arc} 999`} strokeLinecap="round" transform="rotate(135 50 50)" />
        <motion.circle
          cx="50"
          cy="50"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="6"
          strokeLinecap="round"
          transform="rotate(135 50 50)"
          strokeDasharray={`${arc} 999`}
          initial={false}
          animate={{ strokeDashoffset: arc * (1 - pct), stroke: color }}
          transition={{ type: "spring", stiffness: 60, damping: 16 }}
          filter="url(#dial-glow)"
          opacity={0.55}
        />
        <motion.circle
          cx="50"
          cy="50"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="6"
          strokeLinecap="round"
          transform="rotate(135 50 50)"
          strokeDasharray={`${arc} 999`}
          initial={false}
          animate={{ strokeDashoffset: arc * (1 - pct), stroke: color }}
          transition={{ type: "spring", stiffness: 60, damping: 16 }}
        />
      </svg>
      {label && (
        <div className="risk-dial-label">
          <motion.span key={Math.round(risk)} initial={{ opacity: 0.4, y: 4 }} animate={{ opacity: 1, y: 0 }} className="risk-dial-num serif">
            {Math.round(risk)}
          </motion.span>
          <span className="eyebrow" style={{ color }}>
            {riskWord(risk)}
          </span>
        </div>
      )}
    </div>
  );
}

// ---------- transcript ----------

const SPEAKER: Record<string, { name: string; cls: string }> = {
  caller: { name: "Caller", cls: "caller" },
  protected: { name: "You", cls: "protected" },
  mixed: { name: "Call audio", cls: "mixed" },
  guardian: { name: "Earshot", cls: "guardian" },
  contact: { name: "Family", cls: "contact" },
  system: { name: "System", cls: "system" },
};

export function Transcript({
  lines,
  partial,
  names,
  emptyText = "The conversation will appear here as it happens.",
  autoScroll = true,
  guardianTag = "private whisper",
}: {
  lines: Line[];
  partial?: Partial<Record<string, string>>;
  names?: Partial<Record<string, string>>;
  emptyText?: string;
  autoScroll?: boolean;
  /** Small tag on Earshot's lines; null hides it (when Earshot speaks openly). */
  guardianTag?: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && autoScroll && stick.current) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [lines.length, partial, autoScroll]);

  const partialEntries = Object.entries(partial ?? {}).filter(([, t]) => t);
  return (
    <div
      className="transcript"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      aria-live="polite"
    >
      {lines.length === 0 && partialEntries.length === 0 && <div className="transcript-empty muted">{emptyText}</div>}
      <AnimatePresence initial={false}>
        {lines.map((l) => {
          const s = SPEAKER[l.speaker] ?? SPEAKER.system!;
          const critical = l.kind === "stop-disclosure" || l.kind === "verify-denied" || l.kind === "model:warn" || l.kind === "model:end_call";
          return (
            <motion.div
              key={l.id}
              className={`tline tline-${s.cls}${critical ? " tline-critical" : ""}`}
              initial={{ opacity: 0, y: 10, filter: "blur(4px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
              layout="position"
            >
              <div className="tline-meta">
                <span className="tline-who">{names?.[l.speaker] ?? s.name}</span>
                {l.speaker === "guardian" && guardianTag && <span className="tline-private">{guardianTag}</span>}
                <span className="tline-time mono">{clock(l.at)}</span>
              </div>
              <div className="tline-text">
                {l.text}
                {l.interrupted && <span className="tline-cut" title="Cut off mid-sentence"> —</span>}
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
      {partialEntries.map(([who, text]) => (
        <div key={`p-${who}`} className={`tline tline-${SPEAKER[who]?.cls ?? "system"} tline-partial`}>
          <div className="tline-meta">
            <span className="tline-who">{names?.[who] ?? SPEAKER[who]?.name ?? who}</span>
            <span className="tline-time mono">speaking…</span>
          </div>
          <div className="tline-text">{text}</div>
        </div>
      ))}
    </div>
  );
}

// ---------- verification ----------

const VSTEPS = ["dialing", "ringing", "in-progress"] as const;

export function VerificationCard({ v, onSimAnswer }: { v: Verification; onSimAnswer?: (id: string, answer: "confirmed" | "denied") => void }) {
  const done = ["confirmed", "denied", "unreachable", "no-contact", "failed"].includes(v.status);
  const tone = v.status === "confirmed" ? "sage" : v.status === "denied" ? "ember" : done ? "dusk" : "halo";
  const title =
    v.claimKind === "institution"
      ? "Official channel"
      : v.status === "confirmed"
        ? `${v.contactName ?? "Family"} confirmed it's them`
        : v.status === "denied"
          ? `${v.contactName ?? "Family"} says it is NOT them`
          : v.status === "unreachable"
            ? `Couldn't reach ${v.contactName ?? "family"} in time`
            : v.status === "no-contact"
              ? "No saved number to check against"
              : v.status === "failed"
                ? "Couldn't start the check"
                : `Checking with ${v.contactName ?? "family"}…`;
  const simulated = v.channels.some((c) => c === "simulator" || c === "practice");
  const stepIndex = VSTEPS.indexOf(v.status as (typeof VSTEPS)[number]);
  return (
    <motion.div className={`vcard vcard-${tone}`} layout initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }}>
      <div className="spread">
        <span className="eyebrow">{simulated ? "Simulated verification" : "Out-of-band verification"}</span>
        <span className={`pill pill-${tone}`}>
          {!done && <span className="dot dot-live" />}
          {v.status.replace("-", " ")}
        </span>
      </div>
      <div className="vcard-title serif">{title}</div>
      <div className="vcard-claim">
        <span className="muted">Caller claimed:</span> “{v.claimText}”
      </div>
      {v.claimKind === "family" && !done && !simulated && (
        <div className="vsteps">
          {["Calling saved number", "Ringing", "Asking"].map((label, i) => (
            <div key={label} className={`vstep ${i <= stepIndex ? "on" : ""}`}>
              <span className="vstep-dot" />
              {label}
            </div>
          ))}
          <div className={`vstep ${v.channels.includes("sms") ? "on" : ""}`}>
            <span className="vstep-dot" />
            Text sent
          </div>
        </div>
      )}
      {!done && onSimAnswer && v.channels.includes("simulator") && (
        <div className="vsim">
          <span className="eyebrow">Simulated · answer as {v.contactName?.split(" ")[0] ?? "the contact"}</span>
          <div className="row">
            <button className="btn btn-sm" onClick={() => onSimAnswer(v.id, "confirmed")}>
              “Yes, it's me”
            </button>
            <button className="btn btn-sm btn-danger" onClick={() => onSimAnswer(v.id, "denied")}>
              “No, that's not me”
            </button>
          </div>
        </div>
      )}
      {v.officialNumber && (
        <div className="vcard-claim">
          <span className="muted">Call back on:</span> <span className="mono">{v.officialNumber}</span>
        </div>
      )}
      {v.detail && <div className="hint">{v.detail}</div>}
    </motion.div>
  );
}

// ---------- states ----------

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <div className="empty-title serif">{title}</div>
      {children && <div className="empty-body muted">{children}</div>}
      {action}
    </div>
  );
}

export function ErrorNote({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="error-note" role="alert">
      <span>{error}</span>
      {onRetry && (
        <button className="btn btn-sm btn-ghost" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Skeleton({ h = 16, w = "100%", r }: { h?: number; w?: number | string; r?: number }) {
  return <div className="skeleton" style={{ height: h, width: w, borderRadius: r }} />;
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="toggle" onClick={() => onChange(!checked)} />;
}

// ---------- toasts ----------

type Toast = { id: number; text: string; tone: "info" | "error" | "ok" };
const ToastCtx = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast["tone"] = "info") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="assertive">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div key={t.id} className={`toast toast-${t.tone}`} initial={{ opacity: 0, y: 16, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8 }}>
              {t.text}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);
