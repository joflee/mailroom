"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Code2, Loader2, Save, Sparkles, Trash2, Wand2 } from "lucide-react";
import { toast } from "../actions/optimistic";

type Saved = { html: string; text: string; preview: string };
export type Details = { tagline: string; address: string; font: string; whatsapp: string; instagram: string; facebook: string; linkedin: string; pinterest: string; youtube: string };
export type Socials = Partial<Record<"linkedin" | "facebook" | "instagram" | "x", string>>;
export type SigRow = { id: string; name: string; kind: string; hasLogo: boolean; details: Details; signer: { name: string; title: string; phone: string }; saved: Saved | null };
type Draft = { html: string; text: string; preview: string };

const frame = (html: string) =>
  `<!doctype html><meta charset="utf-8"><style>body{margin:16px;font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#1c1c1a;background:#fff}</style><p style="color:#888;margin:0 0 12px">Hi Sarah,<br>Thanks for your order. It ships on Monday.<br><br>Regards,</p>${html}`;

const api = async (method: string, body: unknown) => {
  const r = await fetch("/api/signatures", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Something went wrong");
  return j;
};

/** Signatures page: companies on the left, the chosen one large on the right (stacked on the phone). */
export function SignatureManager({ rows, hasPhoto, socials = {}, initial, isOwner = false, myName = "" }: { rows: SigRow[]; hasPhoto: boolean; socials?: Socials; initial?: string; isOwner?: boolean; myName?: string }) {
  const router = useRouter();
  const [sel, setSel] = useState(rows.some((r) => r.id === initial) ? initial! : (rows[0]?.id ?? ""));
  const [saved, setSaved] = useState<Record<string, Saved | null>>(() => Object.fromEntries(rows.map((r) => [r.id, r.saved])));
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(rows.filter((r) => r.saved).map((r) => [r.id, { ...r.saved! }])));
  const [busy, setBusy] = useState<Record<string, "ai" | "save" | undefined>>({});
  const [bulk, setBulk] = useState<string | null>(null);

  const dirty = (id: string) => !!drafts[id]?.html && (drafts[id].html !== (saved[id]?.html ?? "") || drafts[id].text !== (saved[id]?.text ?? ""));
  const status = (id: string) => (dirty(id) ? "draft" : saved[id] ? "on" : "none");
  const setBusyFor = (id: string, v: "ai" | "save" | undefined) => setBusy((b) => ({ ...b, [id]: v }));

  async function make(id: string, wish = "") {
    setBusyFor(id, "ai");
    try {
      const j = await api("POST", { companyId: id, action: "generate", wish });
      setDrafts((d) => ({ ...d, [id]: { html: j.html, text: j.text, preview: j.preview } }));
      return true;
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
      return false;
    } finally {
      setBusyFor(id, undefined);
    }
  }

  async function save(id: string, quiet = false) {
    const d = drafts[id];
    if (!d?.html) return false;
    setBusyFor(id, "save");
    try {
      const j = await api("PUT", { companyId: id, html: d.html, text: d.text });
      setSaved((s) => ({ ...s, [id]: { html: j.html, text: j.text, preview: j.preview } }));
      setDrafts((x) => ({ ...x, [id]: { html: j.html, text: j.text, preview: j.preview } }));
      if (!quiet) toast("Saved. It's added under your mail from this company.");
      return true;
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
      return false;
    } finally {
      setBusyFor(id, undefined);
    }
  }

  async function makeAll() {
    const todo = rows.filter((r) => !saved[r.id] && !drafts[r.id]?.html);
    for (let i = 0; i < todo.length; i++) {
      setBulk(`Designing ${i + 1} of ${todo.length}…`);
      setSel(todo[i].id);
      await make(todo[i].id);
    }
    setBulk(null);
    if (todo.length) toast("Designs ready. Check each one, then Save all.");
  }

  async function saveAll() {
    const todo = rows.filter((r) => dirty(r.id));
    let ok = 0;
    for (let i = 0; i < todo.length; i++) {
      setBulk(`Saving ${i + 1} of ${todo.length}…`);
      if (await save(todo[i].id, true)) ok++;
    }
    setBulk(null);
    toast(`${ok} ${ok === 1 ? "signature" : "signatures"} saved.`);
    router.refresh();
  }

  const missing = rows.filter((r) => !saved[r.id] && !drafts[r.id]?.html).length;
  const unsaved = rows.filter((r) => dirty(r.id)).length;
  const row = rows.find((r) => r.id === sel);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {missing > 0 && (
          <button type="button" className="btn-ghost min-h-9 border border-line text-[0.8125rem]" disabled={!!bulk} onClick={makeAll}>
            <Wand2 className="size-4 text-accent" /> Make all with AI ({missing})
          </button>
        )}
        {unsaved > 0 && (
          <button type="button" className="btn min-h-9 text-[0.8125rem]" disabled={!!bulk} onClick={saveAll}>
            <Save className="size-4" /> Save all ({unsaved})
          </button>
        )}
        {bulk && (
          <span className="inline-flex items-center gap-1.5 text-[0.8125rem] text-muted" role="status">
            <Loader2 className="size-4 animate-spin" /> {bulk}
          </span>
        )}
      </div>

      <div className="md:grid md:grid-cols-[220px_minmax(0,1fr)] md:gap-5">
        <nav aria-label="Companies" className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 pb-1 md:mx-0 md:mb-0 md:flex-col md:gap-0.5 md:overflow-visible md:px-0 [&::-webkit-scrollbar]:hidden">
          {rows.map((r) => {
            const s = status(r.id);
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => setSel(r.id)}
                aria-current={sel === r.id ? "true" : undefined}
                className={`flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm whitespace-nowrap transition ${sel === r.id ? "bg-accent-soft font-semibold text-accent" : "border border-line text-fg hover:bg-surface-2 md:border-transparent"}`}
              >
                <span className={`size-2 shrink-0 rounded-full ${s === "on" ? "bg-ok" : s === "draft" ? "bg-priority-fg" : "bg-faint/40"}`} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{r.name}</span>
                <span className="text-[0.6875rem] font-normal text-faint">{busy[r.id] === "ai" ? "…" : s === "on" ? "In use" : s === "draft" ? "Not saved" : "None"}</span>
              </button>
            );
          })}
        </nav>

        {row && (
          <Editor
            key={row.id}
            row={row}
            isOwner={isOwner}
            myName={myName}
            hasPhoto={hasPhoto}
            socials={socials}
            draft={drafts[row.id]}
            isSaved={!!saved[row.id]}
            dirty={dirty(row.id)}
            busy={busy[row.id]}
            onDraft={(d) => setDrafts((x) => ({ ...x, [row.id]: d }))}
            onMake={(wish) => make(row.id, wish)}
            onSave={async () => {
              if (await save(row.id)) router.refresh();
            }}
            onRemove={async () => {
              await fetch(`/api/signatures?companyId=${row.id}`, { method: "DELETE" });
              setSaved((s) => ({ ...s, [row.id]: null }));
              setDrafts((x) => {
                const n = { ...x };
                delete n[row.id];
                return n;
              });
              toast("Signature removed");
              router.refresh();
            }}
          />
        )}
      </div>
    </div>
  );
}

function Editor({
  row,
  isOwner,
  myName,
  hasPhoto,
  socials,
  draft,
  isSaved,
  dirty,
  busy,
  onDraft,
  onMake,
  onSave,
  onRemove,
}: {
  row: SigRow;
  isOwner: boolean;
  myName: string;
  hasPhoto: boolean;
  socials: Socials;
  draft: Draft | undefined;
  isSaved: boolean;
  dirty: boolean;
  busy: "ai" | "save" | undefined;
  onDraft: (d: Draft) => void;
  onMake: (wish: string) => void;
  onSave: () => void;
  onRemove: () => void;
}) {
  const [wish, setWish] = useState("");
  const [editing, setEditing] = useState(false);
  const html = draft?.html ?? "";
  const text = draft?.text ?? "";
  const typed = useRef(false);

  // edited HTML: refresh the preview (logo / photo filled in) shortly after typing stops
  useEffect(() => {
    if (!typed.current || !editing) return;
    const t = setTimeout(async () => {
      const j = await api("POST", { companyId: row.id, action: "preview", html }).catch(() => null);
      if (j) onDraft({ html, text, preview: j.preview });
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html]);

  return (
    <section className="card p-4 md:p-5" aria-label={`${row.name} signature`}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">
          {row.name}
          {row.kind === "personal" && <span className="ml-1.5 text-xs font-normal text-faint">personal mail</span>}
        </h2>
        {isSaved && !dirty && <span className="chip bg-ok-soft text-ok">In use</span>}
        {dirty && <span className="chip bg-priority-bg text-priority-fg">Not saved</span>}
      </div>

      <SignsAs row={row} isOwner={isOwner} myName={myName} />
      <SignatureDetails row={row} isOwner={isOwner} socials={socials} />

      {draft?.preview ? (
        <div className="overflow-hidden rounded-xl border border-line bg-white">
          <iframe title={`${row.name} signature preview`} sandbox="" srcDoc={frame(draft.preview)} className="block h-72 w-full" />
        </div>
      ) : (
        <div className="flex h-48 flex-col items-center justify-center gap-2 rounded-xl bg-surface-2 px-4 text-center">
          {busy === "ai" ? (
            <>
              <Loader2 className="size-6 animate-spin text-accent" />
              <p className="text-[0.8125rem] text-muted">Designing your signature…</p>
            </>
          ) : (
            <p className="text-[0.8125rem] text-muted">No signature yet. Let AI design one from your profile{row.kind === "business" ? " and this company's branding" : ""}.</p>
          )}
        </div>
      )}

      {editing && (
        <div className="mt-3 grid gap-2">
          <label className="label" htmlFor={`sig-html-${row.id}`}>Designed signature (HTML)</label>
          <textarea
            id={`sig-html-${row.id}`}
            value={html}
            onChange={(e) => {
              typed.current = true;
              onDraft({ html: e.target.value, text, preview: draft?.preview ?? "" });
            }}
            spellCheck={false}
            className="input min-h-40 font-mono text-[0.75rem]"
          />
          <label className="label" htmlFor={`sig-text-${row.id}`}>Plain-text version (for mail apps without HTML)</label>
          <textarea id={`sig-text-${row.id}`} value={text} onChange={(e) => onDraft({ html, text: e.target.value, preview: draft?.preview ?? "" })} rows={4} className="input text-[0.8125rem]" />
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          value={wish}
          onChange={(e) => setWish(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !busy) onMake(wish);
          }}
          placeholder={hasPhoto ? "Style wish, e.g. minimal, with my photo, use the square icon" : "Style wish, e.g. minimal, brand blue, use the square icon"}
          aria-label="Style wish for AI"
          maxLength={300}
          className="input min-h-10 min-w-48 flex-1 py-1.5 text-[0.8125rem]"
        />
        <button type="button" className="btn-ghost min-h-10 border border-line text-[0.8125rem]" disabled={!!busy} onClick={() => onMake(wish)}>
          {busy === "ai" ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4 text-accent" />} {html ? "Redesign with AI" : "Make with AI"}
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {html && (
          <button type="button" className="btn-ghost min-h-9 text-[0.8125rem]" onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
            <Code2 className="size-4" /> {editing ? "Hide code" : "Edit code"}
          </button>
        )}
        {isSaved && (
          <button type="button" className="btn-ghost min-h-9 text-[0.8125rem] text-danger" onClick={onRemove}>
            <Trash2 className="size-4" /> Remove
          </button>
        )}
        <span className="flex-1" />
        {dirty && (
          <button type="button" className="btn min-h-10 text-[0.8125rem]" disabled={!!busy} onClick={onSave}>
            {busy === "save" ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} Save
          </button>
        )}
      </div>
      {row.kind === "business" && !row.hasLogo && (
        <p className="mt-3 text-xs text-faint">
          Tip: add {row.name}&apos;s logo and colours in{" "}
          <Link href="/companies" className="text-accent hover:underline">
            Companies &amp; branding
          </Link>{" "}
          for a branded design.
        </p>
      )}
      {!hasPhoto && (
        <p className="mt-1 text-xs text-faint">
          Want your photo in it?{" "}
          <Link href="/profile" className="text-accent hover:underline">
            Add one on your profile
          </Link>
          .
        </p>
      )}
    </section>
  );
}

/** Who signs for this company (its authorised person). Used by AI replies and by the AI signature design. */
function SignsAs({ row, isOwner, myName }: { row: SigRow; isOwner: boolean; myName: string }) {
  const router = useRouter();
  const [v, setV] = useState(row.signer);
  const [saved, setSaved] = useState("");
  const last = useRef(row.signer);
  async function save(next: typeof v) {
    if (next.name === last.current.name && next.title === last.current.title && next.phone === last.current.phone) return;
    try {
      await api("POST", { companyId: row.id, action: "signer", ...next });
      last.current = next;
      setSaved("Saved. Redesign the signature to use it.");
      setTimeout(() => setSaved(""), 3000);
      router.refresh();
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    }
  }
  const field = (k: "name" | "title" | "phone", label: string, ph: string) => (
    <div>
      <label className="label" htmlFor={`signer-${k}-${row.id}`}>{label}</label>
      <input
        id={`signer-${k}-${row.id}`}
        value={v[k]}
        disabled={!isOwner}
        onChange={(e) => setV({ ...v, [k]: e.target.value })}
        onBlur={() => save(v)}
        placeholder={ph}
        maxLength={k === "phone" ? 40 : 80}
        inputMode={k === "phone" ? "tel" : undefined}
        className="input min-h-10 py-1.5 text-[0.8125rem]"
      />
    </div>
  );
  return (
    <div className="mb-3 rounded-xl bg-surface-2 p-3">
      <div className="mb-2 flex flex-wrap items-baseline gap-2">
        <p className="text-[0.8125rem] font-semibold">Signs as</p>
        <p className="flex-1 text-xs text-muted">The authorised person for {row.name}. AI replies end with this name, and the signature uses it.</p>
        {saved && <span className="text-xs text-ok" aria-live="polite">{saved}</span>}
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {field("name", "Name", myName || "e.g. Your Name")}
        {field("title", "Title", "e.g. Founder")}
        {field("phone", "Phone (optional)", "+91 …")}
      </div>
      {!isOwner && <p className="mt-1.5 text-xs text-faint">Only the owner can change who signs for a company.</p>}
    </div>
  );
}

const FONT_OPTIONS: [string, string][] = [
  ["", "Default (Helvetica / Arial)"],
  ["Helvetica, Arial, sans-serif", "Helvetica / Arial (clean)"],
  ["Georgia, 'Times New Roman', serif", "Georgia (elegant serif)"],
  ["'Trebuchet MS', Tahoma, sans-serif", "Trebuchet (friendly)"],
  ["Verdana, Geneva, sans-serif", "Verdana (wide, readable)"],
  ["'Palatino Linotype', Palatino, serif", "Palatino (classic)"],
];

/**
 * Everything the signature card shows besides the name / title / phone: your own links (all companies), and this
 * company's address, tagline, font and links. Saved when you leave a field; redesign the signature to use it.
 */
function SignatureDetails({ row, isOwner, socials }: { row: SigRow; isOwner: boolean; socials: Socials }) {
  const router = useRouter();
  const [mine, setMine] = useState<Socials>(socials);
  const [co, setCo] = useState<Details>(row.details);
  const [note, setNote] = useState("");
  const lastMine = useRef<Socials>(socials);
  const lastCo = useRef<Details>(row.details);
  const done = () => {
    setNote("Saved. Redesign the signature to use it.");
    setTimeout(() => setNote(""), 3000);
    router.refresh();
  };
  async function saveMine() {
    if (JSON.stringify(mine) === JSON.stringify(lastMine.current)) return;
    const r = await fetch("/api/me", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ socials: mine }) });
    if (!r.ok) return toast((await r.json().catch(() => ({}))).error || "Couldn't save", { tone: "error" });
    lastMine.current = mine;
    done();
  }
  async function saveCo(next: Details = co) {
    if (JSON.stringify(next) === JSON.stringify(lastCo.current)) return;
    try {
      await api("POST", { companyId: row.id, action: "details", details: next });
      lastCo.current = next;
      done();
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    }
  }
  const mineField = (k: keyof Socials, label: string, ph: string) => (
    <div key={k}>
      <label className="label" htmlFor={`my-${k}-${row.id}`}>{label}</label>
      <input id={`my-${k}-${row.id}`} value={mine[k] ?? ""} onChange={(e) => setMine({ ...mine, [k]: e.target.value })} onBlur={saveMine} placeholder={ph} maxLength={200} inputMode="url" className="input min-h-10 py-1.5 text-[0.8125rem]" />
    </div>
  );
  const coField = (k: Exclude<keyof Details, "font">, label: string, ph = "") => (
    <div key={k}>
      <label className="label" htmlFor={`co-${k}-${row.id}`}>{label}</label>
      <input id={`co-${k}-${row.id}`} value={co[k]} disabled={!isOwner} onChange={(e) => setCo({ ...co, [k]: e.target.value })} onBlur={() => saveCo()} placeholder={ph} maxLength={k === "address" ? 300 : k === "tagline" ? 120 : 200} className="input min-h-10 py-1.5 text-[0.8125rem]" />
    </div>
  );
  return (
    <details className="mb-3 rounded-xl bg-surface-2 p-3">
      <summary className="cursor-pointer text-[0.8125rem] font-semibold">
        Signature details <span className="font-normal text-muted">· your links, company address, font and links</span>
        {note && <span className="ml-2 text-xs font-normal text-ok" aria-live="polite">{note}</span>}
      </summary>
      <div className="mt-3 space-y-4">
        <div>
          <p className="mb-1.5 text-xs font-semibold text-muted">Your personal links (shown with your details, same for every company)</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {mineField("linkedin", "LinkedIn", "linkedin.com/in/…")}
            {mineField("facebook", "Facebook", "facebook.com/…")}
            {mineField("instagram", "Instagram", "instagram.com/…")}
            {mineField("x", "X (Twitter)", "x.com/…")}
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-semibold text-muted">{row.name}: company details (shown below the logo)</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="sm:col-span-2">{coField("address", "Address", "Street, city, country")}</div>
            <div className="sm:col-span-2">{coField("tagline", "Tagline", "e.g. Mobile and web apps, built to launch")}</div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor={`co-font-${row.id}`}>Font</label>
              <select
                id={`co-font-${row.id}`}
                value={co.font}
                disabled={!isOwner}
                onChange={(e) => {
                  const next = { ...co, font: e.target.value };
                  setCo(next);
                  saveCo(next);
                }}
                className="input min-h-10 py-1.5 text-[0.8125rem]"
              >
                {FONT_OPTIONS.map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </div>
            {coField("instagram", "Instagram", "instagram.com/…")}
            {coField("facebook", "Facebook")}
            {coField("linkedin", "LinkedIn", "linkedin.com/company/…")}
            {coField("pinterest", "Pinterest")}
            {coField("youtube", "YouTube")}
            {coField("whatsapp", "WhatsApp number", "+91 …")}
          </div>
          {!isOwner && <p className="mt-1.5 text-xs text-faint">Only the owner can change company details.</p>}
        </div>
      </div>
    </details>
  );
}
