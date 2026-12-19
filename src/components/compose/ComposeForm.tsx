"use client";

import { Select } from "@/components/ui/Select";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, ChevronDown, Clock3, FileText, Loader2, Paperclip, PenLine, Send, Sparkles, Trash2, TriangleAlert, Upload, X } from "lucide-react";
import { VoiceButton } from "../reply/VoiceButton";
import { FollowUpPicker, UndoBar, keepaliveJson, useUndoSend } from "../reply/undoSend";
import { Popover } from "../actions/Popover";
import { fmtWhen, presets } from "../actions/when";
import { WhenPicker } from "../actions/WhenPicker";
import { FormatSwitch, HtmlArea, RichArea, htmlToPlain, textToHtml, type BodyFormat } from "./RichEditor";

type Account = { id: string; label: string; email: string; companyId: string | null; companyName: string | null; brand: boolean; signature?: boolean };
type QF = { id: string; label: string; size: number; companyId: string | null };
type Att = { id: string; filename: string; size: number; source: string };
type Warning = { rule: string; match: string };
type Initial = {
  id: string;
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  status: string;
  scheduledAt: string | null;
  attachments: Att[];
  html?: string | null;
} | null;

const MAX = 25 * 1024 * 1024;
const fmt = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

class ApiError extends Error {
  constructor(message: string, public warnings: Warning[] = []) {
    super(message);
  }
}
async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const json = (await res.json().catch(() => ({}))) as { error?: string; warnings?: Warning[] };
  if (!res.ok) throw new ApiError(json.error || `Something went wrong (${res.status})`, json.warnings ?? []);
  return json as T;
}

export function ComposeForm({
  accounts,
  quickFiles,
  defaultAccountId,
  prefillTo,
  prefillSubject = "",
  prefillNote = "",
  prefillText = "",
  forwardFiles = [],
  aiEnabled,
  initial,
  undoSeconds = 5,
}: {
  accounts: Account[];
  quickFiles: QF[];
  defaultAccountId: string;
  prefillTo: string;
  prefillSubject?: string;
  prefillNote?: string;
  /** Forward: the quoted original and its attachments (attached once the draft exists). */
  prefillText?: string;
  forwardFiles?: { id: string; label: string; size: number }[];
  aiEnabled: boolean;
  initial: Initial;
  undoSeconds?: number;
}) {
  const router = useRouter();
  const [accountId, setAccountId] = useState(initial?.accountId ?? defaultAccountId);
  const [to, setTo] = useState(initial?.to ?? prefillTo);
  const [cc, setCc] = useState(initial?.cc ?? "");
  const [bcc, setBcc] = useState(initial?.bcc ?? "");
  const [showCc, setShowCc] = useState(!!(initial?.cc || initial?.bcc));
  const [subject, setSubject] = useState(initial?.subject ?? prefillSubject);
  const [text, setText] = useState(initial?.text ?? prefillText);
  const [note, setNote] = useState(prefillNote);
  const [draftId, setDraftId] = useState<string | null>(initial?.id ?? null);
  const [atts, setAtts] = useState<Att[]>(initial?.attachments ?? []);
  const [warnings, setWarnings] = useState<Warning[]>([]);
  const [override, setOverride] = useState(false);
  const [branded, setBranded] = useState(false);
  const [withSig, setWithSig] = useState(true);
  // Plain / Formatted / HTML body; `text` stays the plain twin (text part, AI, rules)
  const [format, setFormat] = useState<BodyFormat>(initial?.html ? "rich" : "plain");
  const [html, setHtml] = useState(initial?.html ?? "");
  const changeFormat = (f: BodyFormat) => {
    if (f === format) return;
    if (format === "plain") setHtml(textToHtml(text));
    if (f === "plain") setText(htmlToPlain(html));
    setPreview(null);
    setFormat(f);
  };
  const onHtml = (h: string) => {
    setHtml(h);
    setText(htmlToPlain(h));
    setWarnings([]);
  };
  const [preview, setPreview] = useState<string | null>(null);
  // the preview shows what is ticked: drop it when Branded / Signature change
  useEffect(() => {
    setPreview(null);
  }, [branded, withSig]);
  const [busy, setBusy] = useState<null | "ai" | "send" | "attach">(null);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const [followUp, setFollowUp] = useState(0);
  const undoSend = useUndoSend(undoSeconds);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved">("idle");
  const [done, setDone] = useState<null | { kind: "sent" } | { kind: "scheduled"; at: string }>(
    initial?.status === "scheduled" && initial.scheduledAt ? { kind: "scheduled", at: initial.scheduledAt } : null,
  );
  const [picker, setPicker] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstRender = useRef(true);

  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];
  const companyFiles = quickFiles.filter((q) => q.companyId && q.companyId === account?.companyId);
  const used = atts.reduce((n, a) => n + a.size, 0);

  // one draft per mail, even when autosave, attach and Send all ask for it at the same moment
  const draftRef = useRef<string | null>(initial?.id ?? null);
  const creating = useRef<Promise<string> | null>(null);

  async function save(extra: { instruction?: string } = {}) {
    if (!draftRef.current && creating.current) await creating.current.catch(() => null);
    const first = !draftRef.current;
    const req = api<{ draftId: string; subject: string; text: string; warnings: Warning[] }>("/api/compose", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId, draftId: draftRef.current, to, subject, text, html: format === "plain" ? null : html, ...extra }),
    });
    if (first) creating.current = req.then((x) => x.draftId);
    const r = await req;
    draftRef.current = r.draftId;
    setDraftId(r.draftId);
    return r;
  }

  // autosave 1.5 s after the last change (only once there is something worth keeping)
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    if (done || busy === "ai" || (!text.trim() && !subject.trim() && !draftId)) return;
    const t = setTimeout(async () => {
      setSaved("saving");
      await save().catch(() => {});
      setSaved("saved");
    }, 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to, subject, text, accountId, html, format]);

  async function writeWithAi() {
    setError(null);
    setBusy("ai");
    try {
      const r = await save({ instruction: note });
      setSubject(r.subject);
      setText(r.text);
      if (format !== "plain") setHtml(textToHtml(r.text));
      setWarnings(r.warnings);
      setNote("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function ensureDraft() {
    if (draftRef.current) return draftRef.current;
    if (creating.current) return creating.current;
    return (await save()).draftId;
  }

  // Forward: bring the original's attachments along (once)
  const forwarded = useRef(false);
  useEffect(() => {
    if (forwarded.current || initial || !forwardFiles.length) return;
    forwarded.current = true;
    void (async () => {
      for (const f of forwardFiles) await attach({ attachmentId: f.id });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function attach(body: FormData | { quickFileId: string } | { attachmentId: string }) {
    setError(null);
    setBusy("attach");
    try {
      const id = await ensureDraft();
      const r = await api<{ attachments: Att[] }>(`/api/drafts/${id}/attachments`, {
        method: "POST",
        ...(body instanceof FormData ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      setAtts(r.attachments);
      setPicker(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function onFiles(list: FileList | null) {
    if (!list) return;
    for (const f of Array.from(list)) {
      if (used + f.size > MAX) {
        setError(`${f.name} is too big — attachments must stay under 25 MB in total.`);
        continue;
      }
      const fd = new FormData();
      fd.append("file", f);
      await attach(fd);
    }
    if (fileRef.current) fileRef.current.value = "";
  }

  async function removeAtt(aid: string) {
    if (!draftId) return;
    const r = await api<{ attachments: Att[] }>(`/api/drafts/${draftId}/attachments?aid=${aid}`, { method: "DELETE" }).catch(() => null);
    if (r) setAtts(r.attachments);
  }

  const payload = () => ({ to, cc: showCc ? cc : "", bcc: showCc ? bcc : "", subject, text, html: format === "plain" ? undefined : html, overrideRules: override, branded, followUpDays: followUp, withSignature: withSig });

  async function send() {
    if (!armed) {
      setArmed(true);
      armTimer.current = setTimeout(() => setArmed(false), 4000);
      return;
    }
    if (armTimer.current) clearTimeout(armTimer.current);
    setArmed(false);
    setError(null);
    let id: string;
    try {
      id = await ensureDraft();
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    const url = `/api/drafts/${id}/send`;
    const body = payload();
    undoSend.start(
      async () => {
        setBusy("send");
        try {
          await api(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
          setDone({ kind: "sent" });
          router.refresh();
        } catch (e) {
          if (e instanceof ApiError && e.warnings.length) setWarnings(e.warnings);
          else setError((e as Error).message);
        } finally {
          setBusy(null);
        }
      },
      () => keepaliveJson(url, body),
    );
  }

  async function schedule(at: Date) {
    setError(null);
    setBusy("send");
    try {
      const id = await ensureDraft();
      await api(`/api/drafts/${id}/schedule`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...payload(), at: at.toISOString() }) });
      setDone({ kind: "scheduled", at: at.toISOString() });
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.warnings.length) setWarnings(e.warnings);
      else setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function unschedule() {
    if (!draftId) return;
    await fetch(`/api/drafts/${draftId}/schedule`, { method: "DELETE" });
    setDone(null);
    router.refresh();
  }

  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // something the person wrote themself (not just a prefilled forward / subject)
  const hasContent = (!!text.trim() && text.trim() !== prefillText.trim()) || (!!subject.trim() && subject.trim() !== prefillSubject.trim());
  async function discard() {
    if (hasContent && !confirmDiscard) {
      setConfirmDiscard(true);
      setTimeout(() => setConfirmDiscard(false), 4000);
      return;
    }
    if (draftId) await fetch(`/api/drafts?id=${draftId}`, { method: "DELETE" }).catch(() => {});
    router.push("/");
  }

  if (done?.kind === "sent")
    return (
      <div className="card flex flex-col items-center gap-3 px-6 py-12 text-center">
        <CheckCircle2 className="size-10 text-ok" />
        <p className="text-lg font-semibold">Sent from {account?.label}</p>
        <p className="text-sm text-muted">“{subject}” to {to}</p>
        <div className="mt-2 flex gap-2">
          <Link href="/" className="btn-ghost">Back to inbox</Link>
          <a href="/compose" className="btn">
            <PenLine className="size-4" /> Write another
          </a>
        </div>
      </div>
    );

  if (done?.kind === "scheduled")
    return (
      <div className="card flex flex-col items-center gap-3 px-6 py-12 text-center">
        <Clock3 className="size-10 text-accent" />
        <p className="text-lg font-semibold">Scheduled for {fmtWhen(new Date(done.at))}</p>
        <p className="text-sm text-muted">“{subject}” to {to}, from {account?.label}</p>
        <div className="mt-2 flex gap-2">
          <button onClick={unschedule} className="btn-ghost">Cancel & edit</button>
          <Link href="/scheduled" className="btn">See scheduled</Link>
        </div>
      </div>
    );

  const row = "flex items-center gap-3 border-b border-line px-1 py-1.5";
  const lbl = "w-14 shrink-0 text-[0.8125rem] text-muted";
  const bare = "min-h-9 w-full bg-transparent text-[0.875rem] outline-none placeholder:text-faint";

  return (
    <div className="space-y-4">
      {/* AI */}
      {aiEnabled && (
        <section className="rounded-2xl border border-accent/30 bg-accent-soft/60 p-3" aria-label="Write with AI">
          <label htmlFor="ai-note" className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-accent">
            <Sparkles className="size-4" /> {text.trim() ? "Rewrite with AI" : "Write with AI"}
          </label>
          <div className="flex items-end gap-2">
            <textarea
              id="ai-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder={text.trim() ? "e.g. make it shorter, add the price 18,500" : "e.g. quote Sarah for the 2ct oval ring, 3 weeks delivery, 50% advance"}
              className="input min-h-12 flex-1 resize-none bg-surface text-[0.875rem]"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && note.trim()) writeWithAi();
              }}
            />
            <VoiceButton onText={(t) => setNote((v) => (v ? `${v} ${t}` : t))} />
            <button className="btn" disabled={!note.trim() || busy !== null || !accountId} onClick={writeWithAi}>
              {busy === "ai" ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
              <span className="hidden sm:inline">{busy === "ai" ? "Writing…" : text.trim() ? "Rewrite" : "Write"}</span>
            </button>
          </div>
          <p className="mt-1.5 text-xs text-muted">Uses {account?.companyName ?? "this inbox"}’s tone, rules and documents. Nothing is sent until you press Send.</p>
        </section>
      )}

      <section className="card px-4 py-2" aria-label="Message">
        <div className={row}>
          <label htmlFor="from" className={lbl}>From</label>
          <Select
            id="from"
            value={accountId}
            onChange={setAccountId}
            className={`${bare} cursor-pointer`}
            menuWidth={300}
            options={accounts.map((a) => ({ value: a.id, label: a.label !== a.email ? `${a.label} <${a.email}>` : a.label, hint: a.companyName ?? undefined }))}
          />
        </div>
        <div className={row}>
          <label htmlFor="to" className={lbl}>To</label>
          <input id="to" value={to} onChange={(e) => setTo(e.target.value)} className={bare} placeholder="name@example.com, …" autoComplete="off" />
          {!showCc && (
            <button type="button" onClick={() => setShowCc(true)} className="shrink-0 text-[0.8125rem] font-medium text-muted hover:text-fg">
              Cc / Bcc
            </button>
          )}
        </div>
        {showCc && (
          <>
            <div className={row}>
              <label htmlFor="cc" className={lbl}>Cc</label>
              <input id="cc" value={cc} onChange={(e) => setCc(e.target.value)} className={bare} autoComplete="off" />
            </div>
            <div className={row}>
              <label htmlFor="bcc" className={lbl}>Bcc</label>
              <input id="bcc" value={bcc} onChange={(e) => setBcc(e.target.value)} className={bare} autoComplete="off" />
            </div>
          </>
        )}
        <div className={row}>
          <label htmlFor="subject" className={lbl}>Subject</label>
          <input id="subject" value={subject} onChange={(e) => setSubject(e.target.value)} className={`${bare} font-medium`} maxLength={200} />
        </div>
        <div className="flex items-center justify-end pt-2">
          <FormatSwitch value={format} onChange={changeFormat} />
        </div>
        {format === "plain" ? (
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setWarnings([]);
            }}
            aria-label="Message"
            placeholder="Write your message…"
            className="block min-h-72 w-full resize-y bg-transparent px-1 py-3 text-[0.9375rem] leading-relaxed outline-none placeholder:text-faint"
          />
        ) : format === "rich" ? (
          <RichArea html={html} onChange={onHtml} />
        ) : (
          <HtmlArea html={html} onChange={onHtml} />
        )}
      </section>

      {warnings.length > 0 && (
        <div className="space-y-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">
          {warnings.map((w) => (
            <p key={w.rule} className="flex items-start gap-2">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <span>
                Breaks the hard rule <b>{w.rule}</b>: “{w.match}”. Edit the text before sending.
              </span>
            </p>
          ))}
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} className="size-4" /> Send anyway, I checked it
          </label>
        </div>
      )}

      {/* attachments */}
      <div className="space-y-2">
        {atts.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {atts.map((a) => (
              <li key={a.id} className="flex items-center gap-2 rounded-xl border border-line bg-surface-2 py-1 pr-1 pl-3 text-sm">
                <Paperclip className="size-3.5 text-faint" />
                <span className="max-w-44 truncate">{a.filename}</span>
                <span className="text-xs text-faint">{fmt(a.size)}</span>
                <button onClick={() => removeAtt(a.id)} className="inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface" aria-label={`Remove ${a.filename}`}>
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => onFiles(e.target.files)} />
          <button className="btn-ghost text-[0.8125rem]" onClick={() => fileRef.current?.click()} disabled={busy === "attach"}>
            {busy === "attach" ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />} From device
          </button>
          {companyFiles.length > 0 && (
            <button className="btn-ghost text-[0.8125rem]" onClick={() => setPicker((v) => !v)} aria-expanded={picker}>
              <FileText className="size-4" /> {account?.companyName} files
            </button>
          )}
          {account?.signature ? (
            <label className="ml-1 flex items-center gap-2 text-[0.8125rem]" title="Your signature card for this company">
              <input type="checkbox" checked={withSig} onChange={(e) => setWithSig(e.target.checked)} className="size-4 accent-(--accent)" /> Signature
            </label>
          ) : (
            <Link href={account?.companyId ? `/signatures?c=${account.companyId}` : "/signatures"} className="ml-1 text-[0.8125rem] text-muted hover:text-accent">
              + Add a signature
            </Link>
          )}
          {account?.brand && (
            <label className="ml-1 flex items-center gap-2 text-[0.8125rem]">
              <input type="checkbox" checked={branded} onChange={(e) => setBranded(e.target.checked)} className="size-4 accent-(--accent)" /> Branded e-mail
            </label>
          )}
          {account?.companyId && ((account?.brand && branded) || (account?.signature && withSig)) && (
            <button
              className="text-[0.8125rem] font-medium text-accent"
              onClick={async () => {
                if (preview) return setPreview(null);
                const r = await fetch("/api/brand-preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ companyId: account.companyId, text, html: format === "plain" ? undefined : html, branded: !!account.brand && branded, withSignature: withSig }) });
                setPreview((await r.json()).html ?? null);
              }}
            >
              {preview ? "Hide preview" : "Preview"}
            </button>
          )}
          {used > 0 && <span className="text-xs text-faint tabular-nums">{fmt(used)} of 25 MB</span>}
        </div>
        {picker && (
          <div className="flex flex-wrap gap-1.5 rounded-xl border border-line p-2">
            {companyFiles.map((q) => (
              <button key={q.id} className="chip min-h-9 bg-accent-soft px-3 text-[0.8125rem] text-accent" onClick={() => attach({ quickFileId: q.id })}>
                + {q.label} <span className="opacity-70">{fmt(q.size)}</span>
              </button>
            ))}
          </div>
        )}
        {preview && (
          <div className="overflow-hidden rounded-xl border border-line">
            <iframe title="E-mail preview" srcDoc={preview} sandbox="" className="block h-[460px] w-full bg-white" />
          </div>
        )}
      </div>

      {error && (
        <p className="flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <FollowUpPicker value={followUp} onChange={setFollowUp} />
        <span className="text-xs text-faint">{saved === "saving" ? "Saving…" : saved === "saved" ? "Draft saved" : ""}</span>
      </div>

      <div className="sticky bottom-[calc(env(safe-area-inset-bottom,0px)+64px)] z-10 space-y-2 md:bottom-3">
      {undoSend.pending && <UndoBar left={undoSend.left!} onUndo={undoSend.undo} />}
      <div className="flex items-center gap-2 rounded-2xl border border-line bg-surface/95 p-2 shadow-soft backdrop-blur">
        <button
          onClick={discard}
          className={confirmDiscard ? "btn-ghost min-h-10 px-3 text-[0.8125rem] text-danger" : "icon-btn"}
          aria-label={confirmDiscard ? "Tap again to delete this mail" : "Discard"}
          title="Discard"
          disabled={busy !== null || undoSend.pending}
        >
          <Trash2 className="size-4" />
          {confirmDiscard && "Delete this mail?"}
        </button>
        <span className="flex-1" />
        <div className="flex">
          <button onClick={send} disabled={busy !== null || undoSend.pending || !text.trim() || !to.trim() || !subject.trim() || used > MAX || (warnings.length > 0 && !override)} className={`btn min-w-32 rounded-r-none ${armed ? "bg-ok" : ""}`}>
            {busy === "send" ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
            {busy === "send" ? "Sending…" : armed ? "Tap again to send" : "Send"}
          </button>
          <Popover label="Send later" align="end" triggerClass="btn rounded-l-none border-l border-white/25 px-2.5" trigger={<ChevronDown className="size-4" />}>
            {(close) => (
              <div>
                <p className="flex items-center gap-1.5 px-3 pt-1.5 pb-1 text-xs font-semibold text-muted">
                  <Clock3 className="size-3.5" /> Send later
                </p>
                {presets().map((p) => (
                  <button
                    key={p.key}
                    role="menuitem"
                    className="menu-item justify-between"
                    disabled={!text.trim() || !to.trim() || !subject.trim()}
                    onClick={() => {
                      close();
                      schedule(p.at);
                    }}
                  >
                    <span>{p.label}</span>
                    <span className="text-xs text-faint">{fmtWhen(p.at)}</span>
                  </button>
                ))}
                <WhenPicker
                  label="Schedule"
                  disabled={!text.trim() || !to.trim() || !subject.trim()}
                  onPick={(d) => {
                    close();
                    schedule(d);
                  }}
                />
              </div>
            )}
          </Popover>
        </div>
      </div>
      </div>
    </div>
  );
}
