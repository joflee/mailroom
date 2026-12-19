"use client";

import { startTransition, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ListTodo, Loader2, Plus, X } from "lucide-react";
import { Select } from "../ui/Select";
import { toast } from "../actions/optimistic";
import { dueLabel } from "@/lib/due";

const patch = (id: string, body: Record<string, unknown>) =>
  fetch(`/api/tasks/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => {
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Couldn't update");
  });

const p2 = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

function useDueOptions() {
  return useMemo(() => {
    const out = [{ value: "", label: "No date" }];
    for (let i = 0; i < 45; i++) {
      const d = new Date();
      d.setDate(d.getDate() + i);
      out.push({ value: ymd(d), label: i === 0 ? "Today" : i === 1 ? "Tomorrow" : d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }) });
    }
    return out;
  }, []);
}

/** Round tick: marks the task done (Undo in the toast). */
export function TaskCheck({ id, done, title }: { id: string; done: boolean; title: string }) {
  const router = useRouter();
  const [on, setOn] = useState(done);
  return (
    <button
      type="button"
      aria-label={on ? `Mark "${title}" not done` : `Mark "${title}" done`}
      aria-pressed={on}
      onClick={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const next = !on;
        setOn(next);
        try {
          await patch(id, { status: next ? "done" : "open" });
          if (next)
            toast("Task done", {
              undo: () =>
                patch(id, { status: "open" })
                  .then(() => startTransition(() => router.refresh()))
                  .catch(() => toast("Undo failed", { tone: "error" })),
            });
          startTransition(() => router.refresh());
        } catch (err) {
          setOn(!next);
          toast((err as Error).message, { tone: "error" });
        }
      }}
      className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full border-2 transition ${on ? "border-ok bg-ok text-surface" : "border-faint/60 text-transparent hover:border-ok hover:text-ok"}`}
    >
      <Check className="size-3.5" strokeWidth={3} />
    </button>
  );
}

export function DismissTask({ id }: { id: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      aria-label="Not a task (remove)"
      title="Not a task"
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-faint hover:bg-surface-2 hover:text-fg"
      onClick={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        await patch(id, { status: "dismissed" }).catch((err) => toast(err.message, { tone: "error" }));
        toast("Removed", {
          undo: () =>
            patch(id, { status: "open" })
              .then(() => startTransition(() => router.refresh()))
              .catch(() => {}),
        });
        startTransition(() => router.refresh());
      }}
    >
      <X className="size-4" />
    </button>
  );
}

/** "What needs doing?" + due day. Optionally linked to the open mail. */
export function AddTask({ messageId, compact = false, onDone }: { messageId?: string; compact?: boolean; onDone?: () => void }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const days = useDueOptions();
  return (
    <form
      className={`flex flex-wrap items-center gap-2 ${compact ? "" : "rounded-2xl border border-line bg-surface p-2"}`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!title.trim()) return;
        setBusy(true);
        try {
          const r = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, due, messageId }) });
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Couldn't add");
          setTitle("");
          setDue("");
          onDone?.();
          startTransition(() => router.refresh());
        } catch (err) {
          toast((err as Error).message, { tone: "error" });
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="flex min-w-48 flex-1 items-center gap-2 px-2">
        <Plus className="size-4 shrink-0 text-faint" />
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task… e.g. Send revised estimate to Acme Apps" aria-label="New task" maxLength={200} className="min-h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint" autoFocus={compact} />
      </label>
      <Select value={due} onChange={setDue} options={days} aria-label="Due" className="input min-h-10 w-36 py-1 text-[0.8125rem]" />
      <button className="btn min-h-10 text-[0.8125rem]" disabled={busy || !title.trim()}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : null} Add
      </button>
    </form>
  );
}

/** In the open mail: its tasks, tick them off, or add one. */
export function ThreadTasks({ tasks, messageId }: { tasks: { id: string; title: string; due: string | null }[]; messageId: string }) {
  const [adding, setAdding] = useState(false);
  if (!tasks.length && !adding)
    return (
      <button type="button" onClick={() => setAdding(true)} className="btn-ghost border border-line">
        <ListTodo className="size-4" /> Add task
      </button>
    );
  return (
    <section aria-label="Tasks from this mail" className="mt-4 w-full rounded-2xl border border-ok/25 bg-ok-soft/40 p-3">
      <h2 className="mb-1.5 flex items-center gap-1.5 text-[0.8125rem] font-semibold text-ok">
        <ListTodo className="size-4" /> To do
      </h2>
      <ul className="space-y-1">
        {tasks.map((t) => {
          const d = dueLabel(t.due);
          return (
            <li key={t.id} className="flex items-center gap-2.5 rounded-xl px-1 py-1">
              <TaskCheck id={t.id} done={false} title={t.title} />
              <span className="min-w-0 flex-1 text-[0.875rem]">{t.title}</span>
              {d && <span className={`shrink-0 text-xs ${d.late ? "font-semibold text-danger" : "text-muted"}`}>{d.text}</span>}
              <DismissTask id={t.id} />
            </li>
          );
        })}
      </ul>
      {adding ? (
        <div className="mt-2">
          <AddTask messageId={messageId} compact onDone={() => setAdding(false)} />
        </div>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="mt-1 inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] font-medium text-ok hover:bg-ok-soft">
          <Plus className="size-4" /> Add another
        </button>
      )}
    </section>
  );
}

/** Tick a whole group (e.g. old overdue ones that were already handled). */
export function DoneAll({ ids }: { ids: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg"
      onClick={async () => {
        setBusy(true);
        await Promise.all(ids.map((id) => patch(id, { status: "done" }).catch(() => {})));
        toast(`${ids.length} marked done`, {
          undo: () =>
            Promise.all(ids.map((id) => patch(id, { status: "open" })))
              .then(() => startTransition(() => router.refresh()))
              .catch(() => {}),
        });
        startTransition(() => router.refresh());
        setBusy(false);
      }}
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />} All done
    </button>
  );
}
