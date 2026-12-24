import { Check, Copy, Minus } from "lucide-react";
import { ErrorNote, Skeleton, useToast } from "../components/ui";
import { api } from "../lib/api";
import { formatPhone, useResource } from "../lib/format";

export default function System() {
  const res = useResource(() => api.status());
  const toast = useToast();
  const s = res.data;

  const rows = s
    ? [
        { ok: s.features.twilio, title: "Twilio account", body: "TWILIO_ACCOUNT_SID with an auth token or API key. Needed for every phone feature.", env: "TWILIO_ACCOUNT_SID" },
        { ok: s.features.publicUrl, title: "Public HTTPS address", body: "Twilio must reach this server's webhooks and the Conversation Relay WebSocket.", env: "PUBLIC_BASE_URL" },
        { ok: s.features.calls, title: "Phone calls", body: "Needs the two above plus an Earshot phone number. Without it, practice runs in the browser simulator.", env: "TWILIO_PHONE_NUMBER" },
        { ok: s.features.verify, title: "Consent codes (Twilio Verify)", body: "Practice calls confirm consent with a texted code. Without it, the signed-in family member vouches for consent.", env: "TWILIO_VERIFY_SERVICE_SID" },
        { ok: s.features.llm, title: "Language model", body: "Drives the practice caller and the conversation analysis. Without it, callers follow a script and the guardian runs on its rules.", env: "GEMINI_API_KEY or ANTHROPIC_API_KEY · LLM_MODEL" },
        { ok: s.features.auth, title: "Dashboard access code", body: "Protects this dashboard. Without it, anyone who can reach the server can open it.", env: "ACCESS_CODE" },
      ]
    : [];

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => toast("Copied", "ok"),
      () => toast("Couldn't copy", "error"),
    );
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">System</div>
          <h1>What's connected.</h1>
          <p className="dim page-lede">
            Everything Earshot can do, and what it needs. Missing pieces fall back to clearly labelled modes; nothing is faked. Set these as environment variables on the
            server.
          </p>
        </div>
      </header>
      {res.error && <ErrorNote error={res.error} onRetry={res.reload} />}
      <section className="card card-pad">
        {!s ? (
          <div className="stack">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} h={56} />
            ))}
          </div>
        ) : (
          <div className="sys-list">
            {rows.map((r) => (
              <div key={r.title} className={`sys-row ${r.ok ? "ok" : ""}`}>
                <span className="sys-icon">{r.ok ? <Check size={15} /> : <Minus size={15} />}</span>
                <span className="grow">
                  <b>{r.title}</b>
                  <span className="hint" style={{ display: "block" }}>
                    {r.body}
                  </span>
                </span>
                <code className="mono sys-env">{r.env}</code>
              </div>
            ))}
          </div>
        )}
      </section>

      {s && (
        <section className="card card-pad stack">
          <h2 className="h-sm">Twilio setup</h2>
          <div className="kv">
            <span className="muted">Earshot number</span>
            <span className="mono">{s.earshotNumber ? formatPhone(s.earshotNumber) : "Not set"}</span>
          </div>
          <div className="kv">
            <span className="muted">Practice calls allowed to</span>
            <span className="mono">{s.allowedPrefixes}</span>
          </div>
          <div className="kv">
            <span className="muted">Voices</span>
            <span>
              Guardian {s.voices.guardian} · Caller {s.voices.persona}
            </span>
          </div>
          {[
            ["Voice webhook (A call comes in)", s.inboundWebhook],
            ["Messaging webhook (A message comes in)", s.smsWebhook],
          ].map(([label, url]) => (
            <div key={label} className="field">
              <label>{label}</label>
              {url ? (
                <div className="row">
                  <code className="input mono copyable">{url}</code>
                  <button className="icon-btn" onClick={() => copy(url)} aria-label={`Copy ${label}`}>
                    <Copy size={15} />
                  </button>
                </div>
              ) : (
                <span className="hint">Set PUBLIC_BASE_URL to see this address.</span>
              )}
            </div>
          ))}
          <p className="hint">
            In the Twilio Console, open the Earshot phone number and paste these as the HTTP POST webhooks. Conversation Relay must be enabled on the account (it isn't
            available on trial accounts).
          </p>
        </section>
      )}
    </div>
  );
}
