import { AnimatePresence, motion } from "framer-motion";
import { Ban, Copy, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Empty, ErrorNote, Skeleton, Toggle, useToast } from "../components/ui";
import { api, type Contact, type Household } from "../lib/api";
import { formatPhone, timeAgo, useResource } from "../lib/format";

const PHONE = /^\+[1-9]\d{6,14}$/;

export default function Family() {
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Family</div>
          <h1>
            The people Earshot <span className="italic-halo">trusts.</span>
          </h1>
          <p className="dim page-lede">
            Saved contacts ring straight through, and they're who Earshot checks with when a caller claims to be family. The safe word lets a real relative prove it's them
            instantly.
          </p>
        </div>
      </header>
      <div className="grid-2 grid-family">
        <HouseholdCard />
        <div className="stack" style={{ gap: 18 }}>
          <ContactsCard />
          <BlockedCard />
          <HostingCard />
        </div>
      </div>
    </div>
  );
}

function HouseholdCard() {
  const toast = useToast();
  const res = useResource(() => api.household());
  const [form, setForm] = useState<Household | null>(null);
  const [safeWord, setSafeWord] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (res.data) setForm(res.data);
  }, [res.data]);

  if (res.error) return <ErrorNote error={res.error} onRetry={res.reload} />;
  if (!form)
    return (
      <section className="card card-pad stack">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} h={60} />
        ))}
      </section>
    );

  const set = <K extends keyof Household>(k: K, v: Household[K]) => setForm({ ...form, [k]: v });
  const phoneOk = (p: string | null) => !p || PHONE.test(p);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!phoneOk(form.protectedPhone) || !phoneOk(form.bankPhone)) {
      setError("Phone numbers need international format, like +14155550123.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveHousehold({
        protectedName: form.protectedName,
        protectedPhone: form.protectedPhone || null,
        bankName: form.bankName || null,
        bankPhone: form.bankPhone || null,
        announceProtection: form.announceProtection,
        ...(safeWord ? { safeWord } : {}),
      });
      res.setData(saved);
      setSafeWord("");
      toast("Saved", "ok");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="card card-pad stack household" onSubmit={save}>
      <h2 className="h-sm">Who Earshot protects</h2>
      <div className="field">
        <label htmlFor="pname">Their first name</label>
        <input id="pname" className="input" value={form.protectedName} onChange={(e) => set("protectedName", e.target.value)} maxLength={40} required />
        <span className="hint">Earshot uses it when it whispers, so it sounds like someone who knows them.</span>
      </div>
      <div className="field">
        <label htmlFor="pphone">Their phone</label>
        <input id="pphone" className="input mono" placeholder="+14155550123" inputMode="tel" value={form.protectedPhone ?? ""} onChange={(e) => set("protectedPhone", e.target.value || null)} />
        <span className="hint">Calls to the Earshot number ring this phone.</span>
      </div>
      <div className="field">
        <label htmlFor="safe">Family safe word</label>
        <input
          id="safe"
          className="input"
          type="password"
          autoComplete="off"
          placeholder={form.hasSafeWord ? "Set (type to replace)" : "e.g. blue heron"}
          value={safeWord}
          onChange={(e) => setSafeWord(e.target.value)}
          maxLength={60}
        />
        <span className="hint">Only real family knows it. If a caller says it, Earshot treats the call as genuine.</span>
      </div>
      <div className="grid-2 tight">
        <div className="field">
          <label htmlFor="bank">Bank name</label>
          <input id="bank" className="input" value={form.bankName ?? ""} onChange={(e) => set("bankName", e.target.value || null)} maxLength={60} />
        </div>
        <div className="field">
          <label htmlFor="bankp">Bank's official number</label>
          <input id="bankp" className="input mono" placeholder="From the back of the card" inputMode="tel" value={form.bankPhone ?? ""} onChange={(e) => set("bankPhone", e.target.value || null)} />
        </div>
      </div>
      <span className="hint">When a caller claims to be the bank, Earshot tells {form.protectedName || "them"} to hang up and call this number instead.</span>
      <div className="spread toggle-row">
        <span>
          <b>Tell callers the line is protected</b>
          <span className="hint" style={{ display: "block" }}>
            Unknown callers hear a short notice before they're connected. It deters many scammers on its own.
          </span>
        </span>
        <Toggle checked={form.announceProtection} onChange={(v) => set("announceProtection", v)} label="Announce protection" />
      </div>
      {error && <div className="error-text">{error}</div>}
      <button className="btn btn-primary" disabled={saving}>
        {saving && <span className="spinner" />} Save
      </button>
    </form>
  );
}

const EMPTY_CONTACT = { name: "", relationship: "", phone: "", notify: true, verifier: true };

function ContactsCard() {
  const toast = useToast();
  const res = useResource(() => api.contacts());
  const [editing, setEditing] = useState<{ id: string | null; data: typeof EMPTY_CONTACT } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    if (!PHONE.test(editing.data.phone.trim())) {
      setError("Use international format, like +14155550123.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = { ...editing.data, phone: editing.data.phone.trim() };
      if (editing.id) await api.updateContact(editing.id, body);
      else await api.addContact(body);
      setEditing(null);
      await res.reload();
      toast("Contact saved", "ok");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (c: Contact) => {
    if (!window.confirm(`Remove ${c.name}?`)) return;
    try {
      await api.deleteContact(c.id);
      await res.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Couldn't remove", "error");
    }
  };

  return (
    <section className="card card-pad stack">
      <div className="spread">
        <h2 className="h-sm">Trusted contacts</h2>
        {!editing && (
          <button className="btn btn-sm" onClick={() => setEditing({ id: null, data: EMPTY_CONTACT })}>
            <Plus size={15} /> Add
          </button>
        )}
      </div>
      {res.error && <ErrorNote error={res.error} onRetry={res.reload} />}
      <AnimatePresence>
        {editing && (
          <motion.form className="contact-form" onSubmit={save} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
            <div className="grid-2 tight">
              <div className="field">
                <label htmlFor="cname">Name</label>
                <input id="cname" className="input" value={editing.data.name} onChange={(e) => setEditing({ ...editing, data: { ...editing.data, name: e.target.value } })} required maxLength={60} autoFocus />
              </div>
              <div className="field">
                <label htmlFor="crel">Relationship</label>
                <input
                  id="crel"
                  className="input"
                  placeholder="grandson, daughter…"
                  value={editing.data.relationship}
                  onChange={(e) => setEditing({ ...editing, data: { ...editing.data, relationship: e.target.value } })}
                  required
                  maxLength={40}
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="cphone">Phone</label>
              <input id="cphone" className="input mono" placeholder="+14155550123" inputMode="tel" value={editing.data.phone} onChange={(e) => setEditing({ ...editing, data: { ...editing.data, phone: e.target.value } })} required />
            </div>
            <div className="spread toggle-row">
              <span>Earshot can call them to verify a family claim</span>
              <Toggle checked={editing.data.verifier} onChange={(v) => setEditing({ ...editing, data: { ...editing.data, verifier: v } })} label="Verifier" />
            </div>
            <div className="spread toggle-row">
              <span>Text them when a scam is caught</span>
              <Toggle checked={editing.data.notify} onChange={(v) => setEditing({ ...editing, data: { ...editing.data, notify: v } })} label="Notify" />
            </div>
            {error && <div className="error-text">{error}</div>}
            <div className="row">
              <button className="btn btn-primary btn-sm" disabled={busy}>
                {busy && <span className="spinner" />} Save contact
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>
      {res.loading && !res.data ? (
        <Skeleton h={54} />
      ) : res.data?.length === 0 && !editing ? (
        <Empty title="No one saved yet">Add the people a scammer would pretend to be: children, grandchildren, a close friend.</Empty>
      ) : (
        <div className="mini-list">
          {res.data?.map((c) => (
            <div key={c.id} className="contact-row">
              <span className="avatar serif">{c.name.slice(0, 1).toUpperCase()}</span>
              <span className="grow">
                <span className="call-row-title">{c.name}</span>
                <span className="call-row-meta muted">
                  {c.relationship} · <span className="mono">{formatPhone(c.phone)}</span>
                </span>
              </span>
              <span className="row" style={{ gap: 4 }}>
                {c.verifier && <span className="pill pill-halo">verifies</span>}
                {c.notify && <span className="pill pill-dusk">alerts</span>}
              </span>
              <button className="icon-btn" aria-label={`Edit ${c.name}`} onClick={() => setEditing({ id: c.id, data: { name: c.name, relationship: c.relationship, phone: c.phone, notify: c.notify, verifier: c.verifier } })}>
                <Pencil size={15} />
              </button>
              <button className="icon-btn" aria-label={`Remove ${c.name}`} onClick={() => void remove(c)}>
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function BlockedCard() {
  const toast = useToast();
  const res = useResource(() => api.blocked());
  const [phone, setPhone] = useState("");

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!PHONE.test(phone.trim())) {
      toast("Use international format, like +14155550123.", "error");
      return;
    }
    try {
      await api.block(phone.trim(), "Added by family");
      setPhone("");
      await res.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Couldn't block", "error");
    }
  };

  return (
    <section className="card card-pad stack">
      <h2 className="h-sm">Blocked numbers</h2>
      <form className="row" onSubmit={add}>
        <input className="input mono" placeholder="+14155550123" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Number to block" />
        <button className="btn btn-sm" disabled={!phone}>
          <Ban size={15} /> Block
        </button>
      </form>
      {res.data?.length === 0 ? (
        <div className="hint">No blocked numbers. Numbers you block from a live call appear here too.</div>
      ) : (
        <div className="mini-list">
          {res.data?.map((b) => (
            <div key={b.phone} className="contact-row">
              <span className="grow">
                <span className="call-row-title mono">{formatPhone(b.phone)}</span>
                <span className="call-row-meta muted">
                  {b.reason ?? "Blocked"} · {timeAgo(b.createdAt)}
                </span>
              </span>
              <button
                className="icon-btn"
                aria-label={`Unblock ${b.phone}`}
                onClick={async () => {
                  await api.unblock(b.phone).catch(() => {});
                  void res.reload();
                }}
              >
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Free hosting plans can wipe the disk on restart; this setup restores itself from EARSHOT_SEED. */
function HostingCard() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    try {
      const { seed } = await api.seed();
      await navigator.clipboard.writeText(seed);
      toast("Setup copied. Paste it into EARSHOT_SEED in your host's settings.", "ok");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Couldn't copy the setup", "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card card-pad stack">
      <h3 className="serif">Keep this setup when the server restarts</h3>
      <p className="dim">
        Free hosting plans can wipe saved data when they restart. Copy this setup into the <span className="mono">EARSHOT_SEED</span> setting on your host, and Earshot
        restores it automatically. Safe words are left out.
      </p>
      <div>
        <button className="btn btn-sm" onClick={copy} disabled={busy}>
          {busy ? <span className="spinner" /> : <Copy size={15} />} Copy setup
        </button>
      </div>
    </section>
  );
}
