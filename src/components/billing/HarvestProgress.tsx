"use client";

import { startTransition, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, Loader2, MailSearch } from "lucide-react";
import { toast } from "@/components/actions/optimistic";
import { api } from "./shared";

/** Fired after something starts collecting mail, so the progress line starts polling again. */
export const HARVEST_EVENT = "billing:harvest";
export const kickHarvestProgress = () => window.dispatchEvent(new Event(HARVEST_EVENT));

type Harvest = {
  id?: string;
  accountId?: string;
  status: "queued" | "running" | "done" | "failed" | "stalled";
  listed: number;
  stored: number;
  indexed: number;
  error?: string | null;
  createdAt?: string;
};
const isLive = (h: Harvest) => h.status === "queued" || h.status === "running";
const n = (v: number) => v.toLocaleString("en-US");

/**
 * "Reading mail: 1,240 mails with attachments, 380 PDFs read" while any mail collection is running.
 * Polls GET /api/billing/harvest every 5 s and stops once nothing is running; refreshes the page when it finishes.
 */
export function HarvestProgress() {
  const router = useRouter();
  const [live, setLive] = useState<Harvest[]>([]);
  // per mailbox, the latest run when it failed or got stuck: the owner has to act (reconnect, start the worker)
  const [stuck, setStuck] = useState<Harvest[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasLive = useRef(false);

  useEffect(() => {
    let alive = true;
    async function poll() {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      let rows: Harvest[] = [];
      try {
        const j = await api<Harvest[] | { harvests?: Harvest[]; rows?: Harvest[] }>("/api/billing/harvest");
        rows = Array.isArray(j) ? j : (j.harvests ?? j.rows ?? []);
      } catch {
        // the progress line is a nicety; try again on the next kick
      }
      if (!alive) return;
      const running = rows.filter(isLive);
      setLive(running);
      const latest = new Map<string, Harvest>();
      for (const h of rows) if (h.accountId && !latest.has(h.accountId)) latest.set(h.accountId, h); // rows come newest first
      setStuck([...latest.values()].filter((h) => (h.status === "failed" || h.status === "stalled") && h.error));
      if (running.length) {
        wasLive.current = true;
        timer.current = setTimeout(poll, 5000);
      } else if (wasLive.current) {
        // collection just finished: show the newly found invoices / suggestions
        wasLive.current = false;
        startTransition(() => router.refresh());
      }
    }
    const kick = () => void poll();
    const first = setTimeout(kick, 0);
    window.addEventListener(HARVEST_EVENT, kick);
    return () => {
      alive = false;
      clearTimeout(first);
      window.removeEventListener(HARVEST_EVENT, kick);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [router]);

  if (!live.length && !stuck.length) return null;
  const listed = live.reduce((s, h) => s + (h.listed || 0), 0);
  const indexed = live.reduce((s, h) => s + (h.indexed || 0), 0);
  return (
    <>
      {stuck.map((h) => (
        <p key={h.id ?? h.accountId} className="mb-2 flex items-start gap-2 rounded-xl bg-surface-2 px-3 py-2 text-xs" role="alert">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-danger" />
          <span className="min-w-0 flex-1 break-words">
            {h.error}{" "}
            <Link href="/accounts" className="font-medium text-accent">
              Accounts
            </Link>
          </span>
        </p>
      ))}
      {live.length > 0 && (
        <p className="mb-2 flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-xs text-muted" role="status" aria-live="polite">
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
          <span className="min-w-0 flex-1">
            Reading mail: {n(listed)} mails with attachments, {n(indexed)} PDFs read
          </span>
        </p>
      )}
    </>
  );
}

type FindResult = { checked?: number; created?: number; suggested?: number; noInbox?: string[] };

/** Per bank account: look through all mail (sent and received) for the invoices behind its lines. */
export function FindInvoicesInMail({ bankAccountId }: { bankAccountId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<FindResult | null>(null);

  async function run() {
    setBusy(true);
    setRes(null);
    try {
      const r = await api<FindResult>("/api/billing/find-invoices?now=1", { json: { bankAccountId } });
      setRes(r);
      startTransition(() => router.refresh());
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(false);
      // the search also starts collecting older mail for this company
      kickHarvestProgress();
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <button type="button" className="btn-ghost" onClick={run} disabled={busy}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <MailSearch className="size-4" />}
        {busy ? "Searching your mail…" : "Find invoices in mail"}
      </button>
      {res?.noInbox?.length ? (
        <span className="text-xs text-danger" role="alert">
          {res.noInbox.join(". ")}.{" "}
          <Link href="/accounts" className="font-medium text-accent">
            Accounts
          </Link>
        </span>
      ) : (
        res && (
          <span className="text-xs text-muted tabular-nums" role="status">
            Checked {n(res.checked ?? 0)} lines · {n(res.suggested ?? 0)} invoices found · {n(res.created ?? 0)} to review
          </span>
        )
      )}
    </div>
  );
}
