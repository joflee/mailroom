"use client";

import { Select } from "@/components/ui/Select";
import { useEffect, useRef, useState } from "react";
import { BellRing, Undo2 } from "lucide-react";

export const UNDO_SECONDS = 5;

type Job = { run: () => Promise<void>; flush: () => void; timer: ReturnType<typeof setInterval> };

/**
 * Undo Send: the mail waits a few seconds before it really goes. If the page is closed or left
 * during the wait, it is sent right away (keepalive request) — pressing Send is never lost.
 */
export function useUndoSend(seconds: number = UNDO_SECONDS) {
  const [left, setLeft] = useState<number | null>(null);
  const job = useRef<Job | null>(null);

  useEffect(() => {
    const flushNow = () => {
      const j = job.current;
      if (!j) return;
      clearInterval(j.timer);
      job.current = null;
      j.flush();
    };
    window.addEventListener("pagehide", flushNow);
    return () => {
      window.removeEventListener("pagehide", flushNow);
      flushNow();
    };
  }, []);

  function start(run: () => Promise<void>, flush: () => void) {
    if (job.current) return;
    if (seconds <= 0) return void run(); // undo turned off in Settings
    let n = seconds;
    setLeft(n);
    const timer = setInterval(() => {
      n -= 1;
      if (n > 0) return setLeft(n);
      clearInterval(timer);
      const j = job.current;
      job.current = null;
      setLeft(null);
      void j?.run();
    }, 1000);
    job.current = { run, flush, timer };
  }

  function undo() {
    if (!job.current) return;
    clearInterval(job.current.timer);
    job.current = null;
    setLeft(null);
  }

  return { left, pending: left !== null, start, undo };
}

/** Fire-and-forget POST that survives the page closing. */
export function keepaliveJson(url: string, body: unknown) {
  void fetch(url, { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
}

export function UndoBar({ left, onUndo }: { left: number; onUndo: () => void }) {
  return (
    <div role="status" className="flex items-center gap-3 rounded-xl bg-fg px-3 py-2 text-sm text-surface shadow-soft">
      <span className="flex-1">Sending in {left}s…</span>
      <button type="button" onClick={onUndo} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 font-semibold text-accent-soft hover:bg-white/10">
        <Undo2 className="size-4" /> Undo
      </button>
    </div>
  );
}

export const FOLLOW_UP_CHOICES = [
  { days: 0, label: "No reminder" },
  { days: 2, label: "Remind me in 2 days if no reply" },
  { days: 5, label: "Remind me in 5 days if no reply" },
  { days: 7, label: "Remind me in 1 week if no reply" },
] as const;

export function FollowUpPicker({ value, onChange }: { value: number; onChange: (days: number) => void }) {
  return (
    <label className={`inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] ${value ? "bg-accent-soft text-accent" : "text-muted"}`}>
      <BellRing className="size-4 shrink-0" />
      <span className="sr-only">Follow-up reminder</span>
      <Select
        value={String(value)}
        onChange={(v) => onChange(Number(v))}
        aria-label="Follow-up reminder"
        className="min-w-0 bg-transparent py-1 outline-none"
        menuWidth={260}
        options={FOLLOW_UP_CHOICES.map((c) => ({ value: String(c.days), label: c.label }))}
      />
    </label>
  );
}
