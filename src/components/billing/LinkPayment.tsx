"use client";

import { startTransition, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Link2, Loader2, Search } from "lucide-react";
import { toast } from "@/components/actions/optimistic";
import { absMinor, formatMoney, toMinor } from "@/lib/billing/money";
import { api, formatDay } from "./shared";

type Txn = { id: string; txnDate: string; description: string; amount: string; currency: string; bankAccountName?: string | null; counterparty?: string | null; remaining?: string };

/**
 * "Link a payment": bank lines of the same company with something still not linked (so one payment can cover
 * several invoices), money out for bills and money in for sent invoices.
 */
export function LinkPayment({ invoiceId, companyId, direction, currency, remaining }: { invoiceId: string; companyId: string; direction: "received" | "sent"; currency: string; remaining: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Txn[] | null>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // a payment in another currency: the owner says how much of the invoice it settles
  const [fx, setFx] = useState<{ txn: Txn; amount: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(
      async () => {
        setErr(null);
        try {
          // bills are paid with money going out; sent invoices come back as money in (filtered on the server, before the limit)
          const qs = new URLSearchParams({ status: "open", sign: direction === "received" ? "debit" : "credit", companyId, limit: "60" });
          if (q.trim()) qs.set("q", q.trim());
          const j = await api<Txn[] | { rows?: Txn[]; transactions?: Txn[] }>(`/api/billing/transactions?${qs}`);
          const rows = Array.isArray(j) ? j : (j.rows ?? j.transactions ?? []);
          if (live) setList(rows.filter((r) => r.remaining == null || toMinor(r.remaining) > BigInt(0)));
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
  }, [open, q, companyId, direction]);

  async function link(t: Txn, amount?: string) {
    // same currency: no amount, so the server can settle the invoice in full when it was paid net of TDS / fees
    if (t.currency !== currency && amount == null) {
      setFx({ txn: t, amount: remaining });
      return;
    }
    setBusy(t.id);
    try {
      await api("/api/billing/matches", { json: { invoiceId, transactionId: t.id, amount } });
      toast("Payment linked");
      setFx(null);
      setOpen(false);
      startTransition(() => router.refresh());
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  if (!open)
    return (
      <button type="button" className="btn-ghost" onClick={() => setOpen(true)}>
        <Link2 className="size-4" /> Link a payment
      </button>
    );
  return (
    <div className="rounded-2xl border border-line p-3">
      <div className="mb-2 flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-line-strong/70 px-3">
          <Search className="size-4 shrink-0 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search bank lines…" aria-label="Search bank lines" className="min-h-10 min-w-0 flex-1 bg-transparent text-sm outline-none" autoFocus />
        </label>
        <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {fx && (
        <form
          className="mb-2 rounded-xl bg-surface-2 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void link(fx.txn, fx.amount.trim());
          }}
        >
          <p className="mb-2 text-[0.8125rem]">
            This payment is {formatMoney(fx.txn.amount, fx.txn.currency)}. How much of this {currency} invoice does it settle?
          </p>
          <div className="flex items-center gap-2">
            <input
              value={fx.amount}
              onChange={(e) => setFx({ ...fx, amount: e.target.value })}
              inputMode="decimal"
              aria-label={`Amount settled, in ${currency}`}
              className="min-h-10 min-w-0 flex-1 rounded-[10px] border border-line-strong/70 bg-transparent px-3 text-sm tabular-nums outline-none"
              autoFocus
            />
            <span className="text-sm text-muted">{currency}</span>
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
          <Loader2 className="size-4 animate-spin" /> Loading bank lines…
        </p>
      ) : !list.length ? (
        <p className="px-1 py-3 text-sm text-muted">No unlinked {direction === "received" ? "payments out" : "payments in"} for this company. Upload a bank statement on the Bank tab.</p>
      ) : (
        <ul className="max-h-80 divide-y divide-line overflow-y-auto">
          {list.map((t) => (
            <li key={t.id}>
              <button type="button" disabled={!!busy} onClick={() => link(t)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-surface-2 disabled:opacity-60">
                <span className="w-14 shrink-0 text-xs text-muted tabular-nums">{formatDay(t.txnDate, false)}</span>
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-1 text-[0.8125rem]">{t.counterparty || t.description}</span>
                  <span className="block truncate text-xs text-faint">
                    {[t.bankAccountName, t.remaining != null && toMinor(t.remaining) !== absMinor(toMinor(t.amount)) && `${formatMoney(t.remaining, t.currency)} not linked yet`].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span className={`shrink-0 text-sm font-medium tabular-nums ${toMinor(t.amount) > BigInt(0) ? "text-ok" : ""}`}>{formatMoney(t.amount, t.currency)}</span>
                {busy === t.id ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <Link2 className="size-4 shrink-0 text-faint" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
