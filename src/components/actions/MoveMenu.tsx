"use client";

import { startTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, Check, Folder, FolderInput, Inbox, Loader2, ShieldAlert, Trash2 } from "lucide-react";
import { Popover } from "./Popover";
import { hideThread, showThread, toast } from "./optimistic";
import { afterLeaving } from "../mail/splitNav";

/** A folder a conversation can go to (IMAP inboxes): "INBOX" or the server path. */
export type MoveTarget = { id: string; name: string; type: string };

const ICON: Record<string, typeof Folder> = { inbox: Inbox, archive: Archive, trash: Trash2, spam: ShieldAlert };

export async function moveTo(ids: string[], folder: string) {
  const r = await fetch("/api/threads/move", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, folder }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Failed");
  return j as { moved: number; skipped: number; threads: number };
}

function Targets({ targets, current, onPick }: { targets: MoveTarget[]; current?: string; onPick: (t: MoveTarget) => void }) {
  return (
    <div className="max-h-80 w-60 max-w-[calc(100vw-2rem)] overflow-y-auto">
      <p className="px-3 pt-1.5 pb-1 text-xs font-semibold text-muted">Move to…</p>
      {targets.map((t) => {
        const Icon = ICON[t.type] ?? Folder;
        const here = t.id === current;
        return (
          <button key={t.id} role="menuitem" className="menu-item justify-between" disabled={here} onClick={() => onPick(t)}>
            <span className="flex min-w-0 items-center gap-2">
              <Icon className="size-4 shrink-0 text-muted" />
              <span className="truncate">{t.name}</span>
            </span>
            {here && <Check className="size-4 text-accent" />}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Move the open conversation to another folder of its inbox, on the mail server too. It leaves the list right away
 * (the next mail opens in the split view); Undo moves it back.
 */
export function MoveMenu({ threadId, targets, current, backHref, triggerClass }: { threadId: string; targets: MoveTarget[]; current: string; backHref?: string; triggerClass?: string }) {
  const router = useRouter();
  if (targets.length < 2) return null;
  function pick(t: MoveTarget, close: () => void) {
    close();
    const next = backHref ? afterLeaving(threadId, backHref) : null;
    hideThread(threadId);
    if (next) router.push(next);
    const first = moveTo([threadId], t.id);
    first
      .then((r) => {
        if (r.skipped && !r.moved) toast("The mail server no longer has this mail where the app expected it. Sync the inbox and try again.", { tone: "error" });
        startTransition(() => router.refresh());
        setTimeout(() => showThread(threadId), 5000);
      })
      .catch((e: Error) => {
        showThread(threadId);
        toast(`Couldn't move: ${e.message}`, { tone: "error" });
      });
    toast(`Moved to ${t.name}`, {
      undo: () => {
        showThread(threadId);
        first
          .catch(() => {})
          .then(() => moveTo([threadId], current))
          .then(() => startTransition(() => router.refresh()))
          .catch(() => toast("Undo failed. Try again.", { tone: "error" }));
      },
    });
  }
  return (
    <Popover label="Move to folder" trigger={<FolderInput className="size-4" />} triggerClass={triggerClass}>
      {(close) => <Targets targets={targets} current={current} onPick={(t) => pick(t, close)} />}
    </Popover>
  );
}

/** Bulk bar: move the ticked conversations (all from one inbox) to a folder. Loads that inbox's folders on open. */
export function BulkMove({ ids, onDone, className }: { ids: () => string[]; onDone: () => void; className: string }) {
  const router = useRouter();
  const [targets, setTargets] = useState<MoveTarget[] | null>(null);
  const [busy, setBusy] = useState(false);
  async function load() {
    setTargets(null);
    const r = await fetch(`/api/threads/move?ids=${ids().slice(0, 500).join(",")}`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      toast(j.error || "Couldn't load folders", { tone: "error" });
      return;
    }
    setTargets(j.targets);
  }
  async function pick(t: MoveTarget, close: () => void) {
    close();
    const list = ids();
    setBusy(true);
    list.forEach(hideThread);
    try {
      const r = await moveTo(list, t.id);
      onDone();
      toast(`Moved ${r.threads} ${r.threads === 1 ? "conversation" : "conversations"} to ${t.name}${r.skipped ? ` (${r.skipped} mails skipped)` : ""}`);
      startTransition(() => router.refresh());
      setTimeout(() => list.forEach(showThread), 6000);
    } catch (e) {
      list.forEach(showThread);
      toast(`Couldn't move: ${(e as Error).message}`, { tone: "error" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <span onPointerDown={() => void load()} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && void load()}>
      <Popover
        label="Move to folder"
        align="start"
        triggerClass={className}
        trigger={
          <>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <FolderInput className="size-4" />} <span className="hidden sm:inline">Move</span>
          </>
        }
      >
        {(close) =>
          targets === null ? (
            <p className="flex items-center gap-2 px-3 py-2 text-sm text-muted">
              <Loader2 className="size-4 animate-spin" /> Loading folders…
            </p>
          ) : targets.length ? (
            <Targets targets={targets} onPick={(t) => void pick(t, close)} />
          ) : (
            <p className="w-60 px-3 py-2 text-sm text-muted">Moving to folders works for IMAP inboxes. Gmail uses labels.</p>
          )
        }
      </Popover>
    </span>
  );
}
