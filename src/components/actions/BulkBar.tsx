"use client";

import { startTransition, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CheckCheck, CheckSquare, Loader2, MailOpen, Trash2, X } from "lucide-react";
import { clearSelection, selectMany, selectedIds, useSelectionCount } from "./selection";
import { hideThread, showThread, toast } from "./optimistic";
import { BulkMove } from "./MoveMenu";

async function bulk(ids: string[], action: string) {
  const r = await fetch("/api/threads/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, action }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Failed");
}

const visibleRowIds = () =>
  [...document.querySelectorAll<HTMLElement>("li[data-row]:not([data-bundle])")]
    .filter((r) => r.checkVisibility?.() ?? r.offsetParent !== null)
    .map((r) => r.dataset.row!)
    .filter((id) => /^[0-9a-f-]{36}$/i.test(id));

/** Shown while conversations are ticked: Select all · Read · Done · Move · Delete. Bottom of the screen = easy to reach. */
export function BulkBar() {
  const n = useSelectionCount();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const route = `${usePathname()}?${useSearchParams()}`;

  useEffect(() => clearSelection(), [route]); // a new list starts with nothing ticked

  async function run(action: "trash" | "read" | "done", undo?: "untrash") {
    const ids = selectedIds();
    if (!ids.length) return;
    setBusy(true);
    if (undo) ids.forEach(hideThread);
    try {
      await bulk(ids, action);
      clearSelection();
      const label = ids.length === 1 ? "1 conversation" : `${ids.length} conversations`;
      if (undo)
        toast(`Deleted ${label}. Kept in Trash for 30 days.`, {
          undo: () => {
            ids.forEach(showThread);
            bulk(ids, undo)
              .then(() => startTransition(() => router.refresh()))
              .catch(() => toast("Undo failed. Try again.", { tone: "error" }));
          },
        });
      else toast(action === "done" ? `Marked ${label} done. Off Priority.` : `Marked ${label} as read`);
      startTransition(() => router.refresh());
      if (undo) setTimeout(() => ids.forEach(showThread), 6000);
    } catch (e) {
      ids.forEach(showThread);
      toast(`Couldn't update: ${(e as Error).message}`, { tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  // keyboard: Esc clears, # deletes, shift+i = read (while something is ticked)
  useEffect(() => {
    if (!n) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || e.metaKey || e.ctrlKey) return;
      if (e.key === "Escape") clearSelection();
      else if (e.key === "#" || e.key === "Delete") void run("trash", "untrash");
      else if (e.key === "I") void run("read");
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!n) return null;
  const b = "inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-[0.8125rem] font-semibold hover:bg-white/10 disabled:opacity-50";
  return (
    <div className="fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+72px)] z-40 flex justify-center px-3 md:bottom-6">
      <div role="toolbar" aria-label={`${n} selected`} className="flex max-w-full animate-[toast-in_160ms_ease-out] items-center gap-0.5 overflow-x-auto rounded-2xl bg-fg p-1.5 text-surface shadow-soft">
        <button type="button" className={b} onClick={clearSelection} aria-label="Clear selection">
          <X className="size-4" />
        </button>
        <span className="px-1.5 text-[0.8125rem] font-semibold tabular-nums whitespace-nowrap">{n} selected</span>
        <button type="button" className={b} onClick={() => selectMany(visibleRowIds())} disabled={busy} aria-label="Select all">
          <CheckSquare className="size-4" /> <span className="hidden sm:inline">Select all</span>
        </button>
        <button type="button" className={b} onClick={() => run("read")} disabled={busy} aria-label="Mark read">
          <MailOpen className="size-4" /> <span className="hidden sm:inline">Read</span>
        </button>
        <button type="button" className={b} onClick={() => run("done")} disabled={busy} aria-label="Mark done" title="Done: handled, take off Priority">
          <CheckCheck className="size-4" /> <span className="hidden sm:inline">Done</span>
        </button>
        <BulkMove ids={selectedIds} onDone={clearSelection} className={b} />
        <button type="button" className={b} onClick={() => run("trash", "untrash")} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Delete
        </button>
      </div>
    </div>
  );
}
