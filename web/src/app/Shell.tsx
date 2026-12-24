import { AnimatePresence, motion } from "framer-motion";
import { Activity, History as HistoryIcon, Home, LogOut, PhoneCall, Server, Users } from "lucide-react";
import { Suspense, useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Logo } from "../components/ui";
import { api } from "../lib/api";
import { isActive, useLiveFeed } from "../lib/live";
import "./app.css";

type AuthState = "checking" | "in" | "out" | "offline";

export default function Shell() {
  const [auth, setAuth] = useState<AuthState>("checking");
  const [authRequired, setAuthRequired] = useState(false);

  const check = useCallback(async () => {
    try {
      const me = await api.me();
      setAuthRequired(me.authRequired);
      setAuth(me.authenticated ? "in" : "out");
    } catch {
      setAuth("offline");
    }
  }, []);

  useEffect(() => {
    void check();
    const onUnauthorized = () => setAuth("out");
    window.addEventListener("earshot:unauthorized", onUnauthorized);
    return () => window.removeEventListener("earshot:unauthorized", onUnauthorized);
  }, [check]);

  if (auth === "checking") return <div className="boot" />;
  if (auth === "offline")
    return (
      <div className="gate">
        <div className="gate-card card">
          <Logo />
          <h1>Can't reach Earshot</h1>
          <p className="dim">The dashboard couldn't contact its server. If you're running locally, start the server and try again.</p>
          <button className="btn btn-primary" onClick={() => void check()}>
            Retry
          </button>
        </div>
      </div>
    );
  if (auth === "out") return <Login onDone={() => void check()} />;
  return <AppFrame authRequired={authRequired} onLogout={() => setAuth("out")} />;
}

function Login({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(code);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't sign in");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="gate">
      <motion.form className="gate-card card" onSubmit={submit} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
        <Link to="/" aria-label="Earshot home">
          <Logo />
        </Link>
        <h1>Family dashboard</h1>
        <p className="dim">Enter the access code your household set when Earshot was installed.</p>
        <div className="field">
          <label htmlFor="code">Access code</label>
          <input id="code" className="input" type="password" autoComplete="current-password" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
        </div>
        {error && <div className="error-text">{error}</div>}
        <button className="btn btn-primary" disabled={!code || busy}>
          {busy ? <span className="spinner" /> : null} Sign in
        </button>
      </motion.form>
    </div>
  );
}

const NAV = [
  { to: "/app", label: "Overview", icon: Home, end: true },
  { to: "/app/practice", label: "Practice", icon: PhoneCall },
  { to: "/app/calls", label: "Calls", icon: HistoryIcon },
  { to: "/app/family", label: "Family", icon: Users },
  { to: "/app/system", label: "System", icon: Server },
];

function AppFrame({ authRequired, onLogout }: { authRequired: boolean; onLogout: () => void }) {
  const feed = useLiveFeed();
  const location = useLocation();
  const liveCount = feed.order.filter((id) => isActive(feed.calls[id]?.call) && feed.calls[id]?.call?.mode !== "sim").length;

  return (
    <div className="frame">
      <aside className="side">
        <Link to="/" className="side-logo" aria-label="Earshot home">
          <Logo size={24} />
        </Link>
        <nav className="side-nav">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={({ isActive: a }) => `side-link${a ? " active" : ""}`}>
              <Icon size={18} />
              <span>{label}</span>
              {label === "Overview" && liveCount > 0 && <span className="side-badge">{liveCount}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="side-foot">
          <div className={`feed feed-${feed.status}`} title="Live event connection">
            <Activity size={14} />
            {feed.status === "open" ? "Live link on" : feed.status === "connecting" ? "Connecting…" : "Live link off"}
          </div>
          {authRequired && (
            <button
              className="side-link side-btn"
              onClick={async () => {
                await api.logout().catch(() => {});
                onLogout();
              }}
            >
              <LogOut size={18} />
              <span>Sign out</span>
            </button>
          )}
        </div>
      </aside>
      <main className="main">
        <AnimatePresence mode="wait">
          <motion.div
            key={location.pathname}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
          >
            <Suspense fallback={<div className="page-loading">Loading…</div>}>
              <Outlet />
            </Suspense>
          </motion.div>
        </AnimatePresence>
      </main>
      <nav className="tabbar">
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive: a }) => `tab${a ? " active" : ""}`}>
            <Icon size={20} />
            <span>{label}</span>
            {label === "Overview" && liveCount > 0 && <span className="tab-dot" />}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
