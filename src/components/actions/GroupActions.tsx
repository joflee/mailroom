"use client";

import { startTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Minus, Tag, Trash2 } from "lucide-react";
import { Popover } from "./Popover";
import { hideThread, showThread, toast } from "./optimistic";
import { labelDot } from "../labelColors";

type Label = { id: string; name: string; color: string };
/** one conversation of the group and the labels it already has */
export type GroupThread = { threadId: string; labels: Label[] };

async function bulk(ids: string[], action: string, labelId?: string) {
  const r = await fetch("/api/threads/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, action, labelId }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Failed");
}

/**
 * Quick actions for a whole group (e.g. one sender's bundle in Promotions): Delete every conversation in it
 * (Undo in the toast, Trash keeps it 30 days) and add / remove a label on all of them.
 */
export function GroupActions({ threads, labels, name, buttonClass }: { threads: GroupThread[]; labels: Label[]; name: string; buttonClass: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const ids = [...new Set(threads.map((t) => t.threadId))];
  const what = ids.length === 1 ? "1 conversation" : `${ids.length} conversations`;

  async function remove() {
    setBusy(true);
    ids.forEach(hideThread);
    try {
      await bulk(ids, "trash");
      toast(`Deleted ${what} from ${name}. Kept in Trash for 30 days.`, {
        undo: () => {
          ids.forEach(showThread);
          bulk(ids, "untrash")
            .then(() => startTransition(() => router.refresh()))
            .catch(() => toast("Undo failed. Try again.", { tone: "error" }));
        },
      });
      startTransition(() => router.refresh());
      setTimeout(() => ids.forEach(showThread), 6000);
    } catch (e) {
      ids.forEach(showThread);
      toast(`Couldn't delete: ${(e as Error).message}`, { tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function label(labelId: string, add: boolean, labelName: string) {
    try {
      await bulk(ids, add ? "addLabel" : "removeLabel", labelId);
      toast(add ? `Labelled ${what} “${labelName}”` : `Removed “${labelName}” from ${what}`);
      startTransition(() => router.refresh());
    } catch (e) {
      toast(`Couldn't update: ${(e as Error).message}`, { tone: "error" });
    }
  }

  // how many conversations of the group already carry each label
  const count = (id: string) => threads.filter((t) => t.labels.some((l) => l.id === id)).length;

  return (
    <>
      <Popover label={`Label all ${what}`} trigger={<Tag className="size-4" />} triggerClass={buttonClass}>
        {(close) => (
          <div>
            <p className="px-3 pt-1.5 pb-1 text-xs font-semibold text-muted">Label all {what}</p>
            {labels.length === 0 && <p className="px-3 pb-2 text-xs text-faint">No labels yet — create one below.</p>}
            {labels.map((l) => {
              const n = count(l.id);
              const all = n === threads.length;
              return (
                <button
                  key={l.id}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={all ? true : n > 0 ? "mixed" : false}
                  className="menu-item"
                  onClick={() => label(l.id, !all, l.name)}
                >
                  <span className="size-2.5 rounded-full" style={{ background: labelDot(l.color) }} />
                  <span className="flex-1">{l.name}</span>
                  {all ? <Check className="size-4 text-accent" /> : n > 0 ? <Minus className="size-4 text-muted" /> : null}
                </button>
              );
            })}
            <form
              className="mt-1 flex gap-1.5 border-t border-line px-1.5 pt-2 pb-1"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newLabel.trim()) return;
                const r = await fetch("/api/labels", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: newLabel }) });
                const j = await r.json().catch(() => ({}));
                if (j.label) await label(j.label.id, true, j.label.name);
                else toast(j.error ?? "Couldn't create the label.", { tone: "error" });
                setNewLabel("");
                close();
              }}
            >
              <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder="New label" maxLength={40} className="input min-h-9 flex-1 py-1 text-xs" aria-label="New label name" />
              <button className="btn min-h-9 px-3 text-xs" disabled={!newLabel.trim()}>Add</button>
            </form>
          </div>
        )}
      </Popover>
      <button type="button" className={buttonClass} onClick={remove} disabled={busy} aria-label={`Delete all ${what}`} title={`Delete all ${what}`}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
      </button>
    </>
  );
}
