"use client";

import { startTransition, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ExternalLink, FileText, Inbox, Link2, Loader2, RefreshCw, Search, Send } from "lucide-react";
import { toast } from "@/components/actions/optimistic";
import { formatMoney, toMinor } from "@/lib/billing/money";
import { Sheet } from "./Sheet";
import { kickHarvestProgress } from "./HarvestProgress";
import { billingHref } from "./query";
import { api, formatDay } from "./shared";

/** One bank line, as the Bank tab lists it. */
export type FinderTxn = { id: string; companyId: string; txnDate: string; description: string; counterparty: string | null; amount: string; currency: string; remaining: string };

/** Mirrors FinderCandidate in src/lib/billing/finder/search.ts (JSON over the wire). */
type Candidate = {
  messageId: string;
  attachmentId: string | null;
  filename: string | null;
  subject: string | null;
  from: string | null;
  to: string | null;
  isOutgoing: boolean;
  receivedAt: string;
  amountMinor: string;
  matchKind: "exact_total" | "exact" | "tds" | "fee" | "wire_fee";
  context: string;
  score: number;
  reasons: string[];
  alreadyInvoiceId: string | null;
};
type HarvestInfo = {
  status: "queued" | "running" | "done" | "failed" | "stalled";
  listed: number;
  stored: number;
  indexed: number;
  /** mailboxes whose mail can't be collected right now (sign-in expired, collection failed or stuck) */
  problems?: { email: string; error: string }[];
} | null;
type Inv = { id: string; counterpartyName: string | null; invoiceNumber: string | null; issueDate: string | null; total: string; remaining: string; currency: string };

const STRONG = 0.75;
const ymd = (iso: string) => (iso || "").slice(0, 10);

/** The "Find invoice" sheet for a bank line: mail first (sent and received, matched on the amount in the attachment), then a manual pick. */
export function FindInvoice({ txn }: { txn: FinderTxn }) {
  return (
    <Sheet
      title="Find invoice"
      triggerClass="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-accent hover:bg-surface-2"
      trigger={
        <>
          <Search className="size-3.5" /> Find invoice
        </>
      }
    >
      {(close) => (
        <div className="space-y-5">
          <TxnSummary txn={txn} />
          <MailCandidates txn={txn} close={close} />
          <ManualPick txn={txn} close={close} />
        </div>
      )}
    </Sheet>
  );
}

function TxnSummary({ txn }: { txn: FinderTxn }) {
  const credit = toMinor(txn.amount) > BigInt(0);
  return (
    <div className="flex items-start gap-3 rounded-xl bg-surface-2 px-3 py-2.5">
      <span className="w-12 shrink-0 pt-0.5 text-xs text-muted tabular-nums">{formatDay(txn.txnDate, false)}</span>
      <div className="min-w-0 flex-1">
        <p className="line-clamp-2 text-[0.8125rem] leading-snug break-words">{txn.counterparty || txn.description}</p>
        <p className="mt-0.5 text-xs text-faint">{credit ? "Money in · looking for an invoice you sent" : "Money out · looking for a bill you received"}</p>
      </div>
      <span className={`shrink-0 text-[0.875rem] font-semibold tabular-nums ${credit ? "text-ok" : ""}`}>
        {credit ? "+" : ""}
        {formatMoney(txn.amount, txn.currency)}
      </span>
    </div>
  );
}

function MailCandidates({ txn, close }: { txn: FinderTxn; close: () => void }) {
  const router = useRouter();
  const [data, setData] = useState<{ candidates: Candidate[]; harvest: HarvestInfo; noInbox: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  // the invoice is in another currency: the owner says how much of it this payment settles
  const [fx, setFx] = useState<{ invoiceId: string; currency: string; amount: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const j = await api<{ candidates?: Candidate[]; harvest?: HarvestInfo; noInbox?: string | null }>(`/api/billing/transactions/${txn.id}/find-invoice`);
      setData({ candidates: j.candidates ?? [], harvest: j.harvest ?? null, noInbox: j.noInbox ?? null });
      if (j.harvest && (j.harvest.status === "queued" || j.harvest.status === "running")) kickHarvestProgress();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [txn.id]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  function done(msg: string) {
    toast(msg);
    close();
    startTransition(() => router.refresh());
  }

  async function use(c: Candidate) {
    const key = `${c.messageId}:${c.attachmentId ?? ""}`;
    setBusy(key);
    setFx(null);
    try {
      // the mail is already an invoice in billing: just link it; otherwise read it into an invoice and link that
      if (c.alreadyInvoiceId) {
        try {
          await api("/api/billing/matches", { json: { invoiceId: c.alreadyInvoiceId, transactionId: txn.id } });
        } catch (e) {
          const cur = /enter the amount it settles, in ([A-Z]{3})/.exec((e as Error).message)?.[1];
          if (!cur) throw e;
          setFx({ invoiceId: c.alreadyInvoiceId, currency: cur, amount: "" });
          return;
        }
        done("Payment linked");
        return;
      }
      const r = await fetch(`/api/billing/transactions/${txn.id}/use-mail`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId: c.messageId, attachmentId: c.attachmentId }),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string; needsAmount?: boolean; invoiceId?: string; currency?: string; remaining?: string; reader?: "ai" | "rules" | null };
      if (r.ok) {
        done(j.reader === "rules" ? "Invoice read on this computer and linked. Check it on the Review tab." : "Invoice added and linked");
        return;
      }
      if (j.needsAmount && j.invoiceId && j.currency) {
        setFx({ invoiceId: j.invoiceId, currency: j.currency, amount: j.remaining ?? "" });
        return;
      }
      throw new Error(j.error || "Something went wrong. Try again.");
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function linkFx() {
    if (!fx) return;
    setBusy("fx");
    try {
      await api("/api/billing/matches", { json: { invoiceId: fx.invoiceId, transactionId: txn.id, amount: fx.amount.trim() } });
      done("Invoice added and linked");
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  const running = data?.harvest && (data.harvest.status === "queued" || data.harvest.status === "running");
  return (
    <section aria-label="Found in your mail">
      <div className="mb-1 flex items-center gap-2 px-1">
        <h3 className="section-title flex-1">Found in your mail</h3>
        {data && !loading && (
          <button type="button" className="icon-btn" onClick={() => void load()} aria-label="Search again" title="Search again">
            <RefreshCw className="size-4" />
          </button>
        )}
      </div>
      {data?.harvest?.problems?.map((p) => (
        <div key={p.email} className="mb-2 flex items-start gap-2 rounded-xl bg-surface-2 px-3 py-2 text-xs" role="alert">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-danger" />
          <span className="min-w-0 flex-1 break-words">
            {p.error}{" "}
            <Link href="/accounts" className="font-medium text-accent">
              Accounts
            </Link>
          </span>
        </div>
      ))}
      {fx && (
        <form
          className="mb-2 rounded-xl bg-surface-2 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void linkFx();
          }}
        >
          <p className="mb-2 text-[0.8125rem]">
            The invoice was saved. It is in {fx.currency} and this payment is {formatMoney(txn.amount, txn.currency)}: how much of the invoice does it settle?
          </p>
          <div className="flex items-center gap-2">
            <input
              value={fx.amount}
              onChange={(e) => setFx({ ...fx, amount: e.target.value })}
              inputMode="decimal"
              aria-label={`Amount settled, in ${fx.currency}`}
              className="min-h-10 min-w-0 flex-1 rounded-[10px] border border-line-strong/70 bg-transparent px-3 text-sm tabular-nums outline-none"
              autoFocus
            />
            <span className="text-sm text-muted">{fx.currency}</span>
            <button type="submit" className="btn" disabled={!!busy || !fx.amount.trim()}>
              {busy === "fx" ? <Loader2 className="size-4 animate-spin" /> : <Link2 className="size-4" />} Link
            </button>
            <button type="button" className="btn-ghost" onClick={() => setFx(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {running && (
        <div className="mb-2 flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-xs text-muted" role="status">
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
          <span className="min-w-0 flex-1">Still reading older mail — {(data.harvest!.listed || data.harvest!.stored || 0).toLocaleString("en-US")} mails so far</span>
          <button type="button" className="font-medium text-accent" onClick={() => void load()} disabled={loading}>
            Refresh
          </button>
        </div>
      )}
      {loading && !data ? (
        <p className="flex items-center gap-2 px-1 py-3 text-sm text-muted">
          <Loader2 className="size-4 animate-spin" /> Searching your mail…
        </p>
      ) : err ? (
        <p className="px-1 py-3 text-sm text-danger" role="alert">
          {err}
        </p>
      ) : data?.noInbox ? (
        <p className="flex items-start gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm" role="status">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn-fg" />
          <span className="min-w-0 flex-1 break-words">
            {data.noInbox}.{" "}
            <Link href="/accounts" className="font-medium text-accent">
              Accounts
            </Link>
          </span>
        </p>
      ) : !data?.candidates.length ? (
        <p className="px-1 py-3 text-sm text-muted">No mail with this amount yet{running ? "." : ". Pick an invoice below, or upload it on the Invoices tab."}</p>
      ) : (
        <ul className={`divide-y divide-line rounded-2xl border border-line ${loading ? "opacity-60" : ""}`}>
          {data.candidates.map((c) => {
            const key = `${c.messageId}:${c.attachmentId ?? ""}`;
            const strong = c.score >= STRONG;
            const who = c.isOutgoing ? (c.to ? `To ${c.to}` : "Sent") : c.from ? `From ${c.from}` : "Received";
            return (
              <li key={key} className="px-3 py-2.5">
                <div className="flex items-start gap-2.5">
                  <span className="pt-0.5 text-faint" title={c.isOutgoing ? "Sent" : "Received"}>
                    {c.isOutgoing ? <Send className="size-4" aria-label="Sent" /> : <Inbox className="size-4" aria-label="Received" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-1 text-[0.8125rem] font-medium">{c.subject || "(no subject)"}</p>
                    <p className="truncate text-xs text-muted">{[who, formatDay(ymd(c.receivedAt))].filter(Boolean).join(" · ")}</p>
                  </div>
                  <span className={`chip shrink-0 ${strong ? "bg-ok-soft text-ok" : "bg-surface-2 text-muted"}`}>{strong ? "Strong" : "Possible"}</span>
                </div>
                <div className="mt-1.5 pl-[26px]">
                  <p className="text-[0.8125rem]">
                    <span className="font-semibold tabular-nums">{formatMoney(/^-?\d+$/.test(c.amountMinor) ? BigInt(c.amountMinor) : BigInt(0), txn.currency)}</span>
                    {c.filename && <span className="text-muted"> in {c.filename}</span>}
                  </p>
                  {/* text from the attachment: shown as plain text, never as markup */}
                  {c.context && <p className="mt-0.5 line-clamp-2 rounded-lg bg-surface-2 px-2 py-1 font-mono text-[0.6875rem] break-words text-muted">{c.context}</p>}
                  {c.reasons.length > 0 && <p className="mt-1 text-[0.6875rem] text-faint">{c.reasons.join(" · ")}</p>}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <button type="button" className="btn min-h-8 px-3 text-xs" disabled={!!busy} onClick={() => use(c)}>
                      {busy === key ? <Loader2 className="size-3.5 animate-spin" /> : <Link2 className="size-3.5" />} Use this
                    </button>
                    {c.attachmentId && (
                      <a
                        href={`/api/attachments/${c.attachmentId}?inline=1`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-accent hover:bg-surface-2"
                      >
                        <FileText className="size-3.5" /> Preview PDF
                      </a>
                    )}
                    <Link href={`/m/${c.messageId}`} className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-accent hover:bg-surface-2">
                      <ExternalLink className="size-3.5" /> Open mail
                    </Link>
                    {c.alreadyInvoiceId && (
                      <Link href={`/billing/invoices/${c.alreadyInvoiceId}`} className="inline-flex min-h-8 items-center rounded-lg px-2 text-xs text-muted hover:bg-surface-2">
                        Already in billing
                      </Link>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The manual picker: unpaid invoices of the same company and direction. */
function ManualPick({ txn, close }: { txn: FinderTxn; close: () => void }) {
  const router = useRouter();
  const credit = toMinor(txn.amount) > BigInt(0);
  const direction = credit ? "sent" : "received";
  const [list, setList] = useState<Inv[] | null>(null);
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // an invoice in another currency: the owner says how much of it this payment settles
  const [fx, setFx] = useState<{ inv: Inv; amount: string } | null>(null);

  useEffect(() => {
    let live = true;
    const t = setTimeout(
      async () => {
        setErr(null);
        try {
          const qs = new URLSearchParams({ companyId: txn.companyId, direction, status: "open,partial,review", limit: "40" });
          if (q.trim()) qs.set("q", q.trim());
          const j = await api<{ invoices?: Inv[] }>(`/api/billing/invoices?${qs}`);
          if (live) setList(j.invoices ?? []);
        } catch (e) {
          if (live) setErr((e as Error).message);
        }
      },
      q ? 300 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, txn.companyId, direction]);

  async function link(inv: Inv, amount?: string) {
    if (inv.currency !== txn.currency && amount == null) {
      setFx({ inv, amount: inv.remaining });
      return;
    }
    setBusy(inv.id);
    try {
      await api("/api/billing/matches", { json: { invoiceId: inv.id, transactionId: txn.id, amount } });
      toast("Payment linked");
      close();
      startTransition(() => router.refresh());
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Pick an invoice">
      <h3 className="section-title mb-1 px-1">Or pick an invoice</h3>
      <label className="mb-2 flex items-center gap-2 rounded-[10px] border border-line-strong/70 px-3">
        <Search className="size-4 shrink-0 text-faint" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search invoices…" aria-label="Search invoices" className="min-h-10 min-w-0 flex-1 bg-transparent text-sm outline-none" />
      </label>
      {fx && (
        <form
          className="mb-2 rounded-xl bg-surface-2 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void link(fx.inv, fx.amount.trim());
          }}
        >
          <p className="mb-2 text-[0.8125rem]">
            This payment is {formatMoney(txn.amount, txn.currency)}. How much of this {fx.inv.currency} invoice does it settle?
          </p>
          <div className="flex items-center gap-2">
            <input
              value={fx.amount}
              onChange={(e) => setFx({ ...fx, amount: e.target.value })}
              inputMode="decimal"
              aria-label={`Amount settled, in ${fx.inv.currency}`}
              className="min-h-10 min-w-0 flex-1 rounded-[10px] border border-line-strong/70 bg-transparent px-3 text-sm tabular-nums outline-none"
              autoFocus
            />
            <span className="text-sm text-muted">{fx.inv.currency}</span>
            <button type="submit" className="btn" disabled={!!busy || !fx.amount.trim()}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Link2 className="size-4" />} Link
            </button>
            <button type="button" className="btn-ghost" onClick={() => setFx(null)}>
              Back
            </button>
          </div>
        </form>
      )}
      {err ? (
        <p className="px-1 py-3 text-sm text-danger" role="alert">
          {err}
        </p>
      ) : !list ? (
        <p className="flex items-center gap-2 px-1 py-3 text-sm text-muted">
          <Loader2 className="size-4 animate-spin" /> Loading invoices…
        </p>
      ) : !list.length ? (
        <p className="px-1 py-3 text-sm text-muted">No unpaid {credit ? "invoices sent" : "bills"} for this company.</p>
      ) : (
        <ul className="max-h-72 divide-y divide-line overflow-y-auto">
          {list.map((i) => (
            <li key={i.id}>
              <button type="button" disabled={!!busy} onClick={() => link(i)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-surface-2 disabled:opacity-60">
                <span className="w-14 shrink-0 text-xs text-muted tabular-nums">{formatDay(i.issueDate, false)}</span>
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-1 text-[0.8125rem]">{i.counterpartyName || "Unknown"}</span>
                  {i.invoiceNumber && <span className="block truncate text-xs text-faint">{i.invoiceNumber}</span>}
                </span>
                <span className="shrink-0 text-sm font-medium tabular-nums">{formatMoney(i.remaining, i.currency)}</span>
                {busy === i.id ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <Link2 className="size-4 shrink-0 text-faint" />}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Link href={billingHref({ tab: "invoices", company: txn.companyId, dir: direction, status: "unpaid" })} className="mt-1 inline-flex min-h-8 items-center px-1 text-xs font-medium text-accent">
        See all unpaid {credit ? "invoices" : "bills"}
      </Link>
    </section>
  );
}
