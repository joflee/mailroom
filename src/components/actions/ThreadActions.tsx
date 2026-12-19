"use client";

import { startTransition, useState } from "react";
import { hideThread, showThread, toast } from "./optimistic";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlarmClock, Check, CheckCheck, MailOpen, MoreHorizontal, Pin, PinOff, Reply, RotateCcw, Tag, Trash2 } from "lucide-react";
import { Popover } from "./Popover";
import { fmtWhen, presets } from "./when";
import { WhenPicker } from "./WhenPicker";
import { labelDot } from "../labelColors";
import { afterLeaving } from "../mail/splitNav";

type Label = { id: string; name: string; color: string };

async function act(threadId: string, body: Record<string, unknown>) {
  const res = await fetch(`/api/threads/${threadId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Failed");
}

type Router = ReturnType<typeof useRouter>;

/**
 * Delete / Snooze feel instant: the row goes away now, the server catches up, Undo brings it back.
 * From the open mail, `backHref` returns to the list (like Spark); in the split view it opens the next mail instead.
 */
export function moveOut(router: Router, threadId: string, body: Record<string, unknown>, undoBody: Record<string, unknown>, text: string, backHref?: string) {
  // pick the next mail before this row disappears from the list column
  const next = backHref ? afterLeaving(threadId, backHref) : null;
  hideThread(threadId);
  if (next) router.push(next);
  const first = act(threadId, body);
  first
    .then(() => {
      startTransition(() => router.refresh());
      // the fresh list no longer has it; forget the local hide so it can come back later (snooze wake-up)
      setTimeout(() => showThread(threadId), 5000);
    })
    .catch((e: Error) => {
      showThread(threadId);
      toast(`Couldn't update: ${e.message}`, { tone: "error" });
    });
  toast(text, {
    undo: () => {
      showThread(threadId);
      // undo only after the first change landed, so they can't arrive out of order
      first
        .catch(() => {})
        .then(() => act(threadId, undoBody))
        .then(() => startTransition(() => router.refresh()))
        .catch(() => toast("Undo failed. Try again.", { tone: "error" }));
    },
  });
}

export const moveToTrash = (router: Router, threadId: string, backHref?: string) =>
  moveOut(router, threadId, { action: "trash" }, { action: "untrash" }, "Deleted. It stays in Trash for 30 days.", backHref);

/** Delete = move the conversation to Gmail / mail-server Trash (Undo for a few seconds; Trash keeps it 30 days). */
export function DeleteButton({ threadId, className = "icon-btn", backHref }: { threadId: string; className?: string; backHref?: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className={className}
      aria-label="Delete"
      title="Delete (#)"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        moveToTrash(router, threadId, backHref);
      }}
    >
      <Trash2 className="size-4" />
    </button>
  );
}

/**
 * Done: handled without a reply (a call, a forward, nothing to say). It leaves Priority but stays in the inbox;
 * a new mail from them brings it back. `prev`: the status to restore on Undo.
 */
export function DoneButton({ threadId, prev = "new", className = "icon-btn", backHref, label = false }: { threadId: string; prev?: string | null; className?: string; backHref?: string; label?: boolean }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className={className}
      aria-label="Mark done"
      title="Done: handled, take it off Priority"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        moveOut(router, threadId, { action: "done" }, { action: "reopen", status: prev === "assigned" ? "assigned" : "new" }, "Marked done. It's off Priority.", backHref);
      }}
    >
      <CheckCheck className="size-4" />
      {label && <span className="text-[0.8125rem]">Done</span>}
    </button>
  );
}

export function SnoozeMenu({ threadId, snoozedUntil, triggerClass, backHref }: { threadId: string; snoozedUntil?: string | null; triggerClass?: string; backHref?: string }) {
  const router = useRouter();
  const run = async (body: Record<string, unknown>, close: () => void) => {
    close();
    if (body.action === "snooze") {
      moveOut(router, threadId, body, { action: "unsnooze" }, `Snoozed until ${fmtWhen(new Date(String(body.until)))}`, backHref);
      return;
    }
    await act(threadId, body).catch((e) => toast(e.message, { tone: "error" }));
    startTransition(() => router.refresh());
  };
  return (
    <Popover label="Snooze" trigger={<AlarmClock className="size-4" />} triggerClass={triggerClass}>
      {(close) => (
        <div>
          <p className="px-3 pt-1.5 pb-1 text-xs font-semibold text-muted">Snooze until…</p>
          {presets().map((p) => (
            <button key={p.key} role="menuitem" className="menu-item justify-between" onClick={() => run({ action: "snooze", until: p.at.toISOString() }, close)}>
              <span>{p.label}</span>
              <span className="text-xs text-faint">{fmtWhen(p.at)}</span>
            </button>
          ))}
          <WhenPicker label="Snooze" onPick={(d) => run({ action: "snooze", until: d.toISOString() }, close)} />
          {snoozedUntil && (
            <button role="menuitem" className="menu-item mt-1 border-t border-line text-accent" onClick={() => run({ action: "unsnooze" }, close)}>
              <RotateCcw className="size-4" /> Unsnooze now
            </button>
          )}
        </div>
      )}
    </Popover>
  );
}

export function LabelMenu({ threadId, labels, current, triggerClass }: { threadId: string; labels: Label[]; current: Label[]; triggerClass?: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const has = new Set(current.map((l) => l.id));
  return (
    <Popover label="Labels" trigger={<Tag className="size-4" />} triggerClass={triggerClass}>
      {(close) => (
        <div>
          <p className="px-3 pt-1.5 pb-1 text-xs font-semibold text-muted">Labels</p>
          {labels.length === 0 && <p className="px-3 pb-2 text-xs text-faint">No labels yet — create one below.</p>}
          {labels.map((l) => (
            <button
              key={l.id}
              role="menuitemcheckbox"
              aria-checked={has.has(l.id)}
              className="menu-item"
              onClick={async () => {
                await act(threadId, { action: has.has(l.id) ? "removeLabel" : "addLabel", labelId: l.id }).catch((e: Error) => toast(e.message, { tone: "error" }));
                startTransition(() => router.refresh());
              }}
            >
              <span className="size-2.5 rounded-full" style={{ background: labelDot(l.color) }} />
              <span className="flex-1">{l.name}</span>
              {has.has(l.id) && <Check className="size-4 text-accent" />}
            </button>
          ))}
          <form
            className="mt-1 flex gap-1.5 border-t border-line px-1.5 pt-2 pb-1"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!name.trim()) return;
              const r = await fetch("/api/labels", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
              const j = await r.json();
              if (j.label) await act(threadId, { action: "addLabel", labelId: j.label.id });
              setName("");
              close();
              router.refresh();
            }}
          >
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New label" maxLength={40} className="input min-h-9 flex-1 py-1 text-xs" aria-label="New label name" />
            <button className="btn min-h-9 px-3 text-xs" disabled={!name.trim()}>Add</button>
          </form>
        </div>
      )}
    </Popover>
  );
}

export function PinButton({ threadId, pinned: serverPinned, className = "icon-btn" }: { threadId: string; pinned: boolean; className?: string }) {
  const router = useRouter();
  const [local, setLocal] = useState<boolean | null>(null);
  const pinned = local ?? serverPinned;
  return (
    <button
      type="button"
      className={`${className} ${pinned ? "text-accent" : ""}`}
      aria-label={pinned ? "Unpin" : "Pin"}
      title={pinned ? "Unpin" : "Pin"}
      aria-pressed={pinned}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setLocal(!pinned);
        act(threadId, { action: pinned ? "unpin" : "pin" })
          .then(() => startTransition(() => router.refresh()))
          .catch((err: Error) => {
            setLocal(null);
            toast(err.message, { tone: "error" });
          });
      }}
    >
      {pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
    </button>
  );
}

/** Hover toolbar on a list row (desktop). */
export function RowActions({
  threadId,
  messageHref,
  pinned,
  snoozedUntil,
  labels,
  current,
  done,
  status,
}: {
  threadId: string;
  messageHref: string;
  pinned: boolean;
  snoozedUntil: string | null;
  labels: Label[];
  current: Label[];
  /** a Priority row: offer Done */
  done?: boolean;
  status?: string | null;
}) {
  const b = "inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg";
  return (
    <div className="flex items-center gap-0.5 rounded-xl border border-line bg-surface p-0.5 shadow-soft">
      <Link href={`${messageHref}#reply`} className={b} aria-label="Reply" title="Reply" onClick={(e) => e.stopPropagation()}>
        <Reply className="size-4" />
      </Link>
      {done && <DoneButton threadId={threadId} prev={status} className={b} />}
      <PinButton threadId={threadId} pinned={pinned} className={b} />
      <SnoozeMenu threadId={threadId} snoozedUntil={snoozedUntil} triggerClass={b} />
      <LabelMenu threadId={threadId} labels={labels} current={current} triggerClass={b} />
      <DeleteButton threadId={threadId} className={b} />
    </div>
  );
}

/**
 * Phone toolbar overflow (HIG toolbars.md: "Add a More menu to contain additional actions"): on a phone the
 * mail toolbar keeps Back and Delete; Mark unread, Pin, Snooze and Labels live in here.
 */
export function MailMoreMenu({
  threadId,
  messageId,
  pinned: serverPinned,
  snoozedUntil,
  labels,
  current,
  backHref,
  triggerClass = "icon-btn",
}: {
  threadId: string;
  messageId: string;
  pinned: boolean;
  snoozedUntil?: string | null;
  labels: Label[];
  current: Label[];
  backHref: string;
  triggerClass?: string;
}) {
  const router = useRouter();
  const [pinned, setPinned] = useState(serverPinned);
  const has = new Set(current.map((l) => l.id));
  const refresh = () => startTransition(() => router.refresh());
  return (
    <Popover label="More actions" trigger={<MoreHorizontal className="size-5" />} triggerClass={triggerClass}>
      {(close) => (
        <div className="w-64">
          <button
            role="menuitem"
            className="menu-item"
            onClick={async () => {
              close();
              await fetch(`/api/messages/${messageId}/read`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ read: false }) });
              router.push(backHref);
            }}
          >
            <MailOpen className="size-4 text-muted" /> Mark as Unread
          </button>
          <button
            role="menuitem"
            className="menu-item"
            onClick={() => {
              close();
              setPinned(!pinned);
              act(threadId, { action: pinned ? "unpin" : "pin" })
                .then(refresh)
                .catch((err: Error) => {
                  setPinned(pinned);
                  toast(err.message, { tone: "error" });
                });
            }}
          >
            {pinned ? <PinOff className="size-4 text-muted" /> : <Pin className="size-4 text-muted" />} {pinned ? "Unpin" : "Pin"}
          </button>

          <p className="mt-1 border-t border-line px-3 pt-2 pb-1 text-xs font-semibold text-muted">Snooze until…</p>
          {presets().map((p) => (
            <button
              key={p.key}
              role="menuitem"
              className="menu-item justify-between"
              onClick={() => {
                close();
                moveOut(router, threadId, { action: "snooze", until: p.at.toISOString() }, { action: "unsnooze" }, `Snoozed until ${fmtWhen(p.at)}`, backHref);
              }}
            >
              <span className="flex items-center gap-2.5">
                <AlarmClock className="size-4 text-muted" /> {p.label}
              </span>
              <span className="text-xs text-faint">{fmtWhen(p.at)}</span>
            </button>
          ))}
          {snoozedUntil && (
            <button
              role="menuitem"
              className="menu-item text-accent"
              onClick={async () => {
                close();
                await act(threadId, { action: "unsnooze" }).catch((e: Error) => toast(e.message, { tone: "error" }));
                refresh();
              }}
            >
              <RotateCcw className="size-4" /> Unsnooze Now
            </button>
          )}

          {labels.length > 0 && (
            <>
              <p className="mt-1 border-t border-line px-3 pt-2 pb-1 text-xs font-semibold text-muted">Labels</p>
              {labels.map((l) => (
                <button
                  key={l.id}
                  role="menuitemcheckbox"
                  aria-checked={has.has(l.id)}
                  className="menu-item"
                  onClick={async () => {
                    close();
                    await act(threadId, { action: has.has(l.id) ? "removeLabel" : "addLabel", labelId: l.id }).catch((e: Error) => toast(e.message, { tone: "error" }));
                    refresh();
                  }}
                >
                  <span className="size-2.5 rounded-full" style={{ background: labelDot(l.color) }} />
                  <span className="flex-1">{l.name}</span>
                  {has.has(l.id) && <Check className="size-4 text-accent" />}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </Popover>
  );
}
