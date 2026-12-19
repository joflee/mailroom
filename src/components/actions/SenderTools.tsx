"use client";

import { useState, startTransition } from "react";
import { useRouter } from "next/navigation";
import { Ban, BellOff, Loader2, Trash2 } from "lucide-react";
import { toast } from "./optimistic";
import { Popover } from "./Popover";

const post = (body: unknown) => fetch("/api/senders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** One tap: unsubscribe (when the sender supports it) and send their future mail quietly to Promotions. */
export function UnsubscribeButton({ messageId, sender, className = "btn-ghost border border-line", label = "Unsubscribe" }: { messageId: string; sender: string; className?: string; label?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const r = await post({ action: "unsubscribe", messageId });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return toast(j.error ?? "Couldn't unsubscribe. Try again.", { tone: "error" });
      const undo = async () => {
        await post({ action: "unmute", sender });
        startTransition(() => router.refresh());
      };
      if (j.how === "one_click") toast(`Unsubscribed from ${sender}. Anything they still send goes to Promotions.`, { undo });
      // header link opened for you (the sender accepted the request; some pages still want a click)
      else if (j.how === "requested")
        toast(`Unsubscribe requested from ${sender}. If mail keeps coming, open their page to confirm.`, { ms: 10000, action: { label: "Open page", run: () => window.open(j.url, "_blank", "noopener,noreferrer") } });
      // they unsubscribe by e-mail: second tap sends it from this inbox
      else if (j.how === "mailto_ready" && j.mailTo)
        toast(`${sender} unsubscribes by e-mail. Send “unsubscribe” to ${j.mailTo} from this inbox?`, {
          ms: 15000,
          action: {
            label: "Send it",
            run: async () => {
              const r2 = await post({ action: "unsubscribe_mail", messageId });
              const j2 = await r2.json().catch(() => ({}));
              toast(r2.ok ? `Unsubscribe e-mail sent to ${j2.to}. A copy is in Sent.` : (j2.error ?? "Couldn't send it."), r2.ok ? {} : { tone: "error" });
            },
          },
        });
      else if (j.how === "link" && j.url)
        toast(`${sender} will go to Promotions. Finish on their page to stop the mails.`, { action: { label: "Open page", run: () => window.open(j.url, "_blank", "noopener,noreferrer") } });
      else if (j.how === "mailto" && j.mailto) {
        const u = new URL(j.mailto);
        const to = decodeURIComponent(u.pathname);
        const subject = u.searchParams.get("subject") || "unsubscribe";
        toast(`${sender} will go to Promotions. They unsubscribe by e-mail.`, { action: { label: "Write it", run: () => router.push(`/compose?to=${encodeURIComponent(to)}&subject=${encodeURIComponent(subject)}`) } });
      } else toast(`Muted ${sender}. Their mail now goes to Promotions, without notifications.`, { undo });
      startTransition(() => router.refresh());
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" onClick={run} disabled={busy} className={className}>
      {busy ? <Loader2 className="size-4 animate-spin" /> : <BellOff className="size-4" />} {label}
    </button>
  );
}

/**
 * "Never show": block this sender (or their whole domain). Their mail is hidden everywhere, read,
 * archived in Gmail and skipped by AI. Nothing is deleted; Undo in the toast, or Settings → Blocked senders.
 */
export function BlockSenderButton({ messageId, sender, domain, backHref }: { messageId: string; sender: string; domain: string | null; backHref: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function block(scope: "sender" | "domain") {
    setBusy(true);
    try {
      const r = await post({ action: "block", messageId, scope });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return toast(j.error ?? "Couldn't block. Try again.", { tone: "error" });
      const what = scope === "sender" ? j.value : `everything from ${j.value}`;
      toast(`Blocked ${what}. ${j.count} ${j.count === 1 ? "mail" : "mails"} hidden, new ones too.`, {
        undo: async () => {
          await post({ action: "unblock", ruleId: j.ruleId });
          startTransition(() => router.refresh());
        },
      });
      startTransition(() => router.push(backHref));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Popover label="Never show mail like this" align="start" triggerClass="btn-ghost border border-line" trigger={<>{busy ? <Loader2 className="size-4 animate-spin" /> : <Ban className="size-4" />} Never show</>}>
      {(close) => (
        <div className="w-72 max-w-[calc(100vw-2rem)]">
          <p className="px-3 pt-2 pb-1 text-xs text-muted">Hide their mail for good. It is archived, not deleted, and AI skips it.</p>
          <button
            role="menuitem"
            className="menu-item flex-col items-start gap-0"
            onClick={() => {
              close();
              void block("sender");
            }}
          >
            <span className="font-medium">Only this sender</span>
            <span className="max-w-full truncate text-xs text-faint">{sender}</span>
          </button>
          {domain && (
            <button
              role="menuitem"
              className="menu-item flex-col items-start gap-0"
              onClick={() => {
                close();
                void block("domain");
              }}
            >
              <span className="font-medium">Everyone at {domain}</span>
              <span className="text-xs text-faint">Any address ending in @{domain}</span>
            </button>
          )}
        </div>
      )}
    </Popover>
  );
}

/** Settings list: unblock a sender or domain (or unmute one). */
export function UnblockButton({ ruleId, label }: { ruleId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      className="btn-ghost min-h-9 border border-line text-[0.8125rem]"
      onClick={async () => {
        setBusy(true);
        const r = await post({ action: "unblock", ruleId });
        setBusy(false);
        if (!r.ok) return toast("Couldn't change it. Try again.", { tone: "error" });
        toast(`${label}: their mail shows again.`);
        startTransition(() => router.refresh());
      }}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : null} {label.startsWith("Muted") ? "Unmute" : "Unblock"}
    </button>
  );
}

const bulk = (ids: string[], action: "untrash") =>
  fetch("/api/threads/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, action }) });

/**
 * "Delete all": every conversation that is only mail from this sender (or domain) goes to Trash, in the app
 * at once and on the mail server after 60 s (Undo in the toast until then). Shows the exact count first.
 * Conversations with your reply or someone else's mail are kept.
 */
export function DeleteAllButton({ messageId, sender, domain, subject, backHref, className = "btn-ghost border border-line", label = "Delete all" }: { messageId?: string; sender?: string | null; domain?: string | null; subject?: string | null; backHref?: string; className?: string; label?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  type Scope = "sender" | "domain" | "similar";
  const [preview, setPreview] = useState<{ scope: Scope; value: string; pattern?: string; threads: number; mails: number; kept: number } | null>(null);
  const target = (scope: Scope) => (messageId ? { scope, messageId } : { scope, value: scope === "sender" ? sender : domain });
  async function ask(scope: Scope) {
    setBusy(true);
    try {
      const r = await post({ action: "delete_preview", ...target(scope) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return toast(j.error ?? "Couldn't count their mail.", { tone: "error" });
      if (!j.threads) return toast(j.kept ? `Nothing to delete: all ${j.kept} conversations with ${j.value} include your replies or other people.` : `No mail from ${j.value} to delete.`);
      setPreview({ scope, value: j.value, pattern: j.pattern, threads: j.threads, mails: j.mails, kept: j.kept });
    } finally {
      setBusy(false);
    }
  }
  async function run() {
    if (!preview) return;
    setBusy(true);
    try {
      const r = await post({ action: "delete_all", ...target(preview.scope) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return toast(j.error ?? "Couldn't delete. Try again.", { tone: "error" });
      const ids: string[] = j.threadIds ?? [];
      setPreview(null);
      toast(`Deleted ${j.mails} ${j.mails === 1 ? "mail" : "mails"}${j.pattern ? " like this" : ""} from ${j.value}${j.kept ? ` (kept ${j.kept} with replies)` : ""}.`, {
        ms: 15000,
        undo: async () => {
          for (let i = 0; i < ids.length; i += 500) await bulk(ids.slice(i, i + 500), "untrash");
          startTransition(() => router.refresh());
        },
      });
      startTransition(() => (backHref ? router.push(backHref) : router.refresh()));
    } finally {
      setBusy(false);
    }
  }
  if (preview)
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className="text-sm">
          Delete {preview.mails} {preview.mails === 1 ? "mail" : "mails"} ({preview.threads} {preview.threads === 1 ? "conversation" : "conversations"}){preview.pattern && <> like “{preview.pattern}”</>} from {preview.scope === "domain" ? `@${preview.value}` : preview.value}?
          {preview.kept > 0 && <span className="text-muted"> {preview.kept} with replies are kept.</span>}
        </span>
        <button type="button" onClick={run} disabled={busy} className="btn-ghost border border-line text-danger">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Yes, delete
        </button>
        <button type="button" onClick={() => setPreview(null)} className="btn-ghost text-[0.8125rem]">
          Cancel
        </button>
      </span>
    );
  return (
    <Popover label="Delete all mail like this" align="start" triggerClass={className} trigger={<>{busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} {label}</>}>
      {(close) => (
        <div className="w-72 max-w-[calc(100vw-2rem)]">
          <p className="px-3 pt-2 pb-1 text-xs text-muted">Move all their mail to Trash, here and on the mail server. You see the count first.</p>
          {messageId && (
            <button role="menuitem" className="menu-item flex-col items-start gap-0" onClick={() => { close(); void ask("similar"); }}>
              <span className="font-medium">Similar mail from this sender</span>
              <span className="max-w-full truncate text-xs text-faint">{subject ? `Subjects like “${subject}”` : "Same kind of subject"} · numbers and dates ignored</span>
            </button>
          )}
          {(messageId || sender) && (
            <button role="menuitem" className="menu-item flex-col items-start gap-0" onClick={() => { close(); void ask("sender"); }}>
              <span className="font-medium">Everything from this sender</span>
              {sender && <span className="max-w-full truncate text-xs text-faint">{sender}</span>}
            </button>
          )}
          {domain && (
            <button role="menuitem" className="menu-item flex-col items-start gap-0" onClick={() => { close(); void ask("domain"); }}>
              <span className="font-medium">Everyone at {domain}</span>
              <span className="text-xs text-faint">Any address ending in @{domain}</span>
            </button>
          )}
        </div>
      )}
    </Popover>
  );
}
