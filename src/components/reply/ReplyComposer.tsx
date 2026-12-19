"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, ChevronDown, Clock3, FileText, Loader2, Paperclip, PenLine, RotateCcw, Send, Sparkles, Trash2, TriangleAlert, Upload, X } from "lucide-react";
import { Popover } from "../actions/Popover";
import { fmtWhen, presets } from "../actions/when";
import { WhenPicker } from "../actions/WhenPicker";
import { VoiceButton } from "./VoiceButton";
import { FollowUpPicker, UndoBar, keepaliveJson, useUndoSend } from "./undoSend";
import { FormatSwitch, HtmlArea, RichArea, htmlToPlain, textToHtml, type BodyFormat } from "../compose/RichEditor";

type Att = { id: string; filename: string; size: number; source: string };
type Pickable = { id: string; label: string; size: number };
type Warning = { rule: string; match: string };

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

export function ReplyComposer({
  messageId,
  defaultTo,
  replyAllCc,
  quickFiles,
  threadFiles,
  aiEnabled,
  existing,
  scheduled,
  brandAvailable = false,
  hasSignature = false,
  suggestedInstruction = "",
  undoSeconds = 5,
}: {
  messageId: string;
  defaultTo: string;
  replyAllCc: string;
  quickFiles: Pickable[];
  threadFiles: Pickable[];
  aiEnabled: boolean;
  existing: { id: string; text: string; instruction: string; attachments: Att[]; error?: string | null; html?: string | null } | null;
  scheduled: { id: string; at: string; to: string } | null;
  brandAvailable?: boolean;
  hasSignature?: boolean;
  suggestedInstruction?: string;
  undoSeconds?: number;
}) {
  const [branded, setBranded] = useState(false);
  const [withSig, setWithSig] = useState(true);
  const [brandPreview, setBrandPreview] = useState<string | null>(null);
  // the preview shows what is ticked: drop it when Branded / Signature change
  const router = useRouter();
  const [mode, setMode] = useState<"idle" | "editing" | "sent" | "scheduled">(scheduled ? "scheduled" : existing ? "editing" : "idle");
  const [scheduledAt, setScheduledAt] = useState<string | null>(scheduled?.at ?? null);
  const [instruction, setInstruction] = useState(existing?.instruction ?? suggestedInstruction);
  const [draftId, setDraftId] = useState<string | null>(existing?.id ?? null);
  const [text, setText] = useState(existing?.text ?? "");
  // Plain / Formatted / HTML; `text` stays the plain twin (text part of the mail, rules, AI)
  const [format, setFormat] = useState<BodyFormat>(existing?.html ? "rich" : "plain");
  const [html, setHtml] = useState(existing?.html ?? "");
  const changeFormat = (f: BodyFormat) => {
    if (f === format) return;
    if (format === "plain") setHtml(textToHtml(text));
    if (f === "plain") setText(htmlToPlain(html));
    setBrandPreview(null);
    setFormat(f);
  };
  const onHtml = (h: string) => {
    setHtml(h);
    setText(htmlToPlain(h));
    setWarnings([]);
  };
  const htmlOut = () => (format === "plain" ? undefined : html);
  const [to, setTo] = useState(defaultTo);
  const [replyAll, setReplyAll] = useState(false);
  const [cc, setCc] = useState("");
  const [atts, setAtts] = useState<Att[]>(existing?.attachments ?? []);
  const [warnings, setWarnings] = useState<Warning[]>([]);
  const [busy, setBusy] = useState<null | "draft" | "send" | "attach">(null);
  const [error, setError] = useState<string | null>(existing?.error ? `The scheduled send failed: ${existing.error}` : null);
  const [armed, setArmed] = useState(false);
  const [override, setOverride] = useState(false);
  const [picker, setPicker] = useState(false);
  const [followUp, setFollowUp] = useState(0);
  const undoSend = useUndoSend(undoSeconds);
  const fileRef = useRef<HTMLInputElement>(null);
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const used = atts.reduce((n, a) => n + a.size, 0);

  // "Reply all" button at the end of the conversation sets #reply-all
  useEffect(() => {
    const onHash = () => {
      if (location.hash === "#reply-all" && replyAllCc) {
        setReplyAll(true);
        setCc((v) => v || replyAllCc);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [replyAllCc]);

  // "Write this reply" in the AI overview above
  useEffect(() => {
    const onAsk = (e: Event) => {
      const ins = String((e as CustomEvent).detail ?? "");
      if (!ins || mode === "sent" || mode === "scheduled") return;
      setInstruction(ins);
      void write(true, ins);
    };
    window.addEventListener("reply:ai", onAsk);
    return () => window.removeEventListener("reply:ai", onAsk);
  });

  async function write(withAi: boolean, ins = instruction) {
    setError(null);
    setBusy("draft");
    try {
      const r = await api<{ draftId: string; text: string; warnings: Warning[] }>("/api/drafts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId, instruction: withAi ? ins : "", draftId }),
      });
      setDraftId(r.draftId);
      if (withAi || !text) {
        setText(r.text);
        if (format !== "plain") setHtml(textToHtml(r.text));
      }
      setWarnings(r.warnings);
      setMode("editing");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function ensureDraft() {
    if (draftId) return draftId;
    const r = await api<{ draftId: string }>("/api/drafts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messageId }) });
    setDraftId(r.draftId);
    return r.draftId;
  }

  async function attach(body: FormData | { quickFileId?: string; attachmentId?: string }) {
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
    const r = await api<{ attachments: Att[] }>(`/api/drafts/${draftId}/attachments?aid=${aid}`, { method: "DELETE" }).catch((e) => {
      setError((e as Error).message);
      return null;
    });
    if (r) setAtts(r.attachments);
  }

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
    const payload = { to, cc: replyAll ? cc : "", text, html: htmlOut(), overrideRules: override, branded, followUpDays: followUp, withSignature: withSig };
    // waits UNDO_SECONDS first; if the page closes meanwhile it is sent anyway
    undoSend.start(
      async () => {
        setBusy("send");
        try {
          await api(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
          setMode("sent");
          router.refresh();
        } catch (e) {
          if (e instanceof ApiError && e.warnings.length) {
            setWarnings(e.warnings);
            setError(null);
            return;
          }
          setError((e as Error).message);
        } finally {
          setBusy(null);
        }
      },
      () => keepaliveJson(url, payload),
    );
  }

  async function schedule(at: Date) {
    setError(null);
    setBusy("send");
    try {
      const id = await ensureDraft();
      await api(`/api/drafts/${id}/schedule`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ to, cc: replyAll ? cc : "", text, html: htmlOut(), overrideRules: override, at: at.toISOString(), branded, followUpDays: followUp, withSignature: withSig }),
      });
      setScheduledAt(at.toISOString());
      setMode("scheduled");
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.warnings.length) {
        setWarnings(e.warnings);
        return;
      }
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function unschedule() {
    const id = scheduled?.id ?? draftId;
    if (!id) return;
    await fetch(`/api/drafts/${id}/schedule`, { method: "DELETE" });
    setDraftId(id);
    setMode("editing");
    router.refresh();
  }

  const [confirmDiscard, setConfirmDiscard] = useState(false);
  async function discard() {
    if (text.trim() && !confirmDiscard) {
      setConfirmDiscard(true);
      setTimeout(() => setConfirmDiscard(false), 4000);
      return;
    }
    setConfirmDiscard(false);
    if (draftId) await fetch(`/api/drafts?id=${draftId}`, { method: "DELETE" }).catch(() => {});
    setDraftId(null);
    setText("");
    setHtml("");
    setFormat("plain");
    setAtts([]);
    setWarnings([]);
    setInstruction("");
    setMode("idle");
  }

  if (mode === "scheduled" && scheduledAt) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-accent-soft px-4 py-3 text-sm" role="status">
        <Clock3 className="size-5 text-accent" />
        <span className="flex-1">
          Scheduled to send <b>{fmtWhen(new Date(scheduledAt))}</b>
          {scheduled?.to ? <> to {scheduled.to}</> : null}.
        </span>
        <button onClick={unschedule} className="btn-ghost min-h-9 text-[0.8125rem]">
          Cancel & edit
        </button>
      </div>
    );
  }

  if (mode === "sent") {
    return (
      <div className="flex items-center gap-2 rounded-2xl bg-ok-soft px-4 py-3 text-sm font-medium text-ok" role="status">
        <CheckCircle2 className="size-5" /> Sent from this account, in the same conversation.
      </div>
    );
  }

  const errorBox = error && (
    <p className="flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
      {error}
    </p>
  );

  // ---------- step 1 without AI: just write ----------
  if (mode === "idle" && !aiEnabled) {
    return (
      <section className="card space-y-3 p-3 md:p-4" aria-label="Reply">
        <span id="reply-all" />
        {errorBox}
        <button className="btn w-full sm:w-auto" disabled={busy !== null} onClick={() => write(false)}>
          {busy === "draft" ? <Loader2 className="size-4 animate-spin" /> : <PenLine className="size-4" />} Write your reply
        </button>
        <p className="text-xs text-muted">
          AI drafts are off.{" "}
          <Link href="/settings" className="font-medium text-accent underline">
            Add the AI key in Settings
          </Link>{" "}
          to let AI write replies.
        </p>
      </section>
    );
  }

  // ---------- step 1: instruction ----------
  if (mode === "idle") {
    return (
      <section className="card space-y-3 p-3 md:p-4" aria-label="Reply">
        <span id="reply-all" />
        <label htmlFor="reply-instruction" className="flex items-center gap-1.5 text-sm font-semibold">
          <Sparkles className="size-4 text-accent" /> Reply
        </label>
        <div className="flex items-end gap-2">
          <textarea
            id="reply-instruction"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={2}
            placeholder="Short note, e.g. “send the estimate, MVP in 6 weeks”"
            className="input min-h-12 flex-1 resize-none text-[0.9375rem]"
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && instruction.trim()) write(true);
            }}
          />
          <VoiceButton onText={(t) => setInstruction((v) => (v ? `${v} ${t}` : t))} />
        </div>
        {errorBox}
        <div className="flex flex-wrap gap-2">
          <button className="btn flex-1 sm:flex-none" disabled={!aiEnabled || !instruction.trim() || busy !== null} onClick={() => write(true)}>
            {busy === "draft" ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
            {busy === "draft" ? "Writing…" : "Write reply"}
          </button>
          <button className="btn-ghost" disabled={busy !== null} onClick={() => write(false)}>
            <PenLine className="size-4" /> Write myself
          </button>
        </div>
      </section>
    );
  }

  // ---------- step 2: edit + send ----------
  return (
    <section className="card space-y-3 p-3 md:p-4" aria-label="Reply draft">
      <span id="reply-all" />
      <div className="space-y-2 text-sm">
        <label className="flex items-center gap-2">
          <span className="w-8 shrink-0 text-muted">To</span>
          <input value={to} onChange={(e) => setTo(e.target.value)} className="input min-h-9 py-1.5" aria-label="To" />
        </label>
        {replyAllCc && (
          <label className="flex items-center gap-2 pl-10 text-[0.8125rem] text-muted">
            <input
              type="checkbox"
              checked={replyAll}
              onChange={(e) => {
                setReplyAll(e.target.checked);
                if (e.target.checked && !cc) setCc(replyAllCc);
              }}
              className="size-4 accent-(--accent)"
            />
            Reply all
          </label>
        )}
        {replyAll && (
          <label className="flex items-center gap-2">
            <span className="w-8 shrink-0 text-muted">Cc</span>
            <input value={cc} onChange={(e) => setCc(e.target.value)} className="input min-h-9 py-1.5" aria-label="Cc" />
          </label>
        )}
      </div>

      <div className="flex justify-end">
        <FormatSwitch value={format} onChange={changeFormat} />
      </div>
      {format === "plain" ? (
        <textarea
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setWarnings([]);
          }}
          rows={Math.min(18, Math.max(8, text.split("\n").length + 2))}
          className="input resize-y text-[0.9375rem] leading-relaxed"
          aria-label="Reply text"
          placeholder="Write your reply…"
        />
      ) : format === "rich" ? (
        <div className="rounded-xl border border-line px-3">
          <RichArea html={html} onChange={onHtml} />
        </div>
      ) : (
        <HtmlArea html={html} onChange={onHtml} />
      )}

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

      <div className="flex flex-wrap items-center gap-3 text-[0.8125rem]">
        {hasSignature ? (
          <label className="flex items-center gap-2" title="Your signature card for this company">
            <input type="checkbox" checked={withSig} onChange={(e) => { setWithSig(e.target.checked); setBrandPreview(null); }} className="size-4 accent-(--accent)" /> Signature
          </label>
        ) : (
          <Link href="/signatures" className="text-muted hover:text-accent">
            + Add a signature
          </Link>
        )}
      </div>

      {brandAvailable && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-surface-2 px-3 py-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={branded} onChange={(e) => { setBranded(e.target.checked); setBrandPreview(null); }} className="size-4 accent-(--accent)" />
            Branded e-mail <span className="text-xs text-faint">(logo, colours, contact footer)</span>
          </label>
        </div>
      )}
      {/* preview shows the mail as sent: branding (if ticked) and the signature card (if ticked) */}
      {((brandAvailable && branded) || (hasSignature && withSig)) && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <button
            type="button"
            className="text-[0.8125rem] font-medium text-accent"
            onClick={async () => {
              if (brandPreview) return setBrandPreview(null);
              const r = await fetch("/api/brand-preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messageId, text, html: htmlOut(), branded: brandAvailable && branded, withSignature: withSig }) });
              const j = await r.json();
              setBrandPreview(j.html ?? null);
            }}
          >
            {brandPreview ? "Hide preview" : "Preview"}
          </button>
        </div>
      )}
      {brandPreview && (
        <div className="overflow-hidden rounded-xl border border-line">
          <iframe title="E-mail preview" srcDoc={brandPreview} sandbox="" className="block h-[460px] w-full bg-white" />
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
          {(quickFiles.length > 0 || threadFiles.length > 0) && (
            <button className="btn-ghost text-[0.8125rem]" onClick={() => setPicker((v) => !v)} aria-expanded={picker}>
              <FileText className="size-4" /> Catalog & files
            </button>
          )}
          {used > 0 && <span className={`text-xs tabular-nums ${used > MAX ? "text-danger" : "text-faint"}`}>{fmt(used)} of 25 MB</span>}
        </div>
        {picker && (
          <div ref={(el) => el?.scrollIntoView({ behavior: "smooth", block: "nearest" })} className="space-y-2 rounded-xl border border-line p-2">
            {quickFiles.length > 0 && (
              <div>
                <p className="section-title px-1 pb-1">Company files</p>
                <div className="flex flex-wrap gap-1.5">
                  {quickFiles.map((q) => (
                    <button key={q.id} className="chip min-h-9 bg-accent-soft px-3 text-[0.8125rem] text-accent" onClick={() => attach({ quickFileId: q.id })}>
                      + {q.label} <span className="opacity-70">{fmt(q.size)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {threadFiles.length > 0 && (
              <div>
                <p className="section-title px-1 pb-1">From this conversation</p>
                <div className="flex flex-wrap gap-1.5">
                  {threadFiles.map((t) => (
                    <button key={t.id} className="chip min-h-9 bg-(--cat-quiet-bg) px-3 text-[0.8125rem] text-fg" onClick={() => attach({ attachmentId: t.id })}>
                      + {t.label} <span className="opacity-70">{fmt(t.size)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {errorBox}

      {/* regenerate with a new note */}
      {aiEnabled && (
        <details className="group">
          <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-1.5 text-[0.8125rem] font-medium text-muted hover:text-fg [&::-webkit-details-marker]:hidden">
            <RotateCcw className="size-3.5" /> Rewrite with a new note
          </summary>
          <div className="mt-2 flex items-end gap-2">
            <textarea value={instruction} onChange={(e) => setInstruction(e.target.value)} rows={2} className="input flex-1 resize-none" aria-label="New instruction" placeholder="e.g. make it shorter, put the estimate at $4,500" />
            <VoiceButton onText={(t) => setInstruction((v) => (v ? `${v} ${t}` : t))} />
            <button className="btn" disabled={!instruction.trim() || busy !== null} onClick={() => write(true)}>
              {busy === "draft" ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
              <span className="sr-only sm:not-sr-only">Rewrite</span>
            </button>
          </div>
        </details>
      )}

      <FollowUpPicker value={followUp} onChange={setFollowUp} />

      {undoSend.pending && <UndoBar left={undoSend.left!} onUndo={undoSend.undo} />}

      <div className="flex items-center gap-2 border-t border-line pt-3">
        <button
          onClick={discard}
          className={confirmDiscard ? "btn-ghost min-h-10 px-3 text-[0.8125rem] text-danger" : "icon-btn"}
          aria-label={confirmDiscard ? "Tap again to delete this reply" : "Discard draft"}
          disabled={busy !== null || undoSend.pending}
        >
          <Trash2 className="size-4" />
          {confirmDiscard && "Delete this reply?"}
        </button>
        <span className="flex-1" />
        <div className="flex">
          <button
            onClick={send}
            disabled={busy !== null || undoSend.pending || !text.trim() || used > MAX || (warnings.length > 0 && !override)}
            className={`btn min-w-32 rounded-r-none ${armed ? "bg-ok" : ""}`}
          >
            {busy === "send" ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
            {busy === "send" ? "Sending…" : armed ? "Tap again to send" : "Send"}
          </button>
          <Popover
            label="Send later"
            align="end"
            triggerClass="btn rounded-l-none border-l border-white/25 px-2.5 disabled:opacity-50"
            trigger={<ChevronDown className="size-4" />}
          >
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
                    disabled={!text.trim()}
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
                  disabled={!text.trim()}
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
    </section>
  );
}
