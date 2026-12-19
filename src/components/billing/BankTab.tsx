import Link from "next/link";
import { AlertCircle, CheckCircle2, FileSpreadsheet, Landmark, Loader2, Search } from "lucide-react";
import { listBankAccounts, listStatements, listTransactions, type TxnStatus } from "@/lib/billing/statements";
import { formatMoney, toMinor } from "@/lib/billing/money";
import { EmptyState } from "@/components/EmptyState";
import { formatWhen } from "@/components/labels";
import { ArchiveAccount, BankAccountSheet, DeleteStatement, IgnoreTxn, RefreshWhileReading, RetryStatement, StatementUpload } from "./BankBits";
import { FindInvoice } from "./FindInMail";
import { FindInvoicesInMail, HarvestProgress } from "./HarvestProgress";
import { billingHref, type BillingQuery } from "./query";
import { formatDay } from "./shared";
import type { BillingCompany } from "./AddInvoice";

const TXN_FILTERS: [TxnStatus | undefined, string][] = [
  [undefined, "All"],
  ["unmatched", "Unmatched"],
  ["suggested", "Suggested"],
  ["matched", "Matched"],
  ["ignored", "Ignored"],
];
const KIND_LABEL: Record<string, string> = { bank: "Bank", card: "Card", wallet: "Wallet", gateway: "Gateway" };

export async function BankTab({ q, companies }: { q: BillingQuery; companies: BillingCompany[] }) {
  const txnStatus = TXN_FILTERS.some(([k]) => k && k === q.txn) ? (q.txn as TxnStatus) : "all";
  const [accounts, statements, txns] = await Promise.all([
    listBankAccounts(q.company),
    listStatements({ companyId: q.company, bankAccountId: q.account, limit: 20 }),
    listTransactions({ companyId: q.company, bankAccountId: q.account, status: txnStatus, q: q.q, limit: 150 }),
  ]);
  const account = accounts.find((a) => a.id === q.account);
  const showCompany = !q.company && companies.length > 1;
  const chip = (on: boolean) => `inline-flex h-8 shrink-0 items-center rounded-full px-3 text-[0.8125rem] font-medium transition ${on ? "bg-fg text-surface" : "bg-fill text-muted hover:text-fg"}`;

  return (
    <div className="space-y-6">
      <section>
        <div className="mb-1 flex items-center gap-2 px-1">
          <h2 className="section-title flex-1">Accounts · {accounts.length}</h2>
          <BankAccountSheet companies={companies} companyId={q.company} />
        </div>
        <HarvestProgress />
        {accounts.length === 0 ? (
          <div className="card">
            <EmptyState icon={Landmark} title="No bank accounts yet">
              Add the account, then upload its statement (CSV, Excel or PDF). Lines are matched to your invoices automatically.
            </EmptyState>
          </div>
        ) : (
          <ul className="card divide-y divide-line overflow-hidden">
            {accounts.map((a) => (
              <li key={a.id} className={`px-3 py-3 ${a.archived ? "opacity-60" : ""}`}>
                <div className="flex items-start gap-2">
                  <Link href={billingHref(q, { account: q.account === a.id ? undefined : a.id })} scroll={false} className="min-w-0 flex-1" aria-current={q.account === a.id ? "true" : undefined}>
                    <p className={`flex items-center gap-1.5 text-[0.875rem] font-medium ${q.account === a.id ? "text-accent" : ""}`}>
                      <span className="truncate">{a.name}</span>
                      {a.accountLast4 && <span className="shrink-0 text-muted tabular-nums">··{a.accountLast4}</span>}
                      {a.archived && <span className="chip bg-surface-2 text-muted">Archived</span>}
                    </p>
                    <p className="mt-0.5 truncate text-[0.8125rem] text-muted">
                      {[a.bankName, KIND_LABEL[a.kind] ?? a.kind, a.currency, showCompany && a.companyName, a.lastTxnDate && `up to ${formatDay(a.lastTxnDate)}`].filter(Boolean).join(" · ")}
                    </p>
                    {a.unmatchedCount > 0 && <p className="mt-0.5 text-xs text-warn-fg">{a.unmatchedCount} lines without an invoice</p>}
                  </Link>
                  <BankAccountSheet companies={companies} account={a} />
                  <ArchiveAccount id={a.id} archived={a.archived} />
                </div>
                {!a.archived && (
                  <div className="mt-2 space-y-1">
                    <StatementUpload bankAccountId={a.id} />
                    {a.lastTxnDate && <FindInvoicesInMail bankAccountId={a.id} />}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {statements.length > 0 && (
        <section>
          <RefreshWhileReading active={statements.some((s) => (s.status === "queued" || s.status === "parsing") && !s.stuck)} />
          <h2 className="section-title mb-1 px-1">Statements{account ? ` · ${account.name}` : ""}</h2>
          <ul className="card divide-y divide-line overflow-hidden">
            {statements.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-3 py-2.5">
                <FileSpreadsheet className="size-5 shrink-0 text-faint" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[0.875rem]">{s.filename}</p>
                  <p className="truncate text-xs text-muted">
                    {[!account && s.bankAccountName, s.periodFrom && s.periodTo && `${formatDay(s.periodFrom, false)} – ${formatDay(s.periodTo)}`, `uploaded ${formatWhen(s.createdAt)}`].filter(Boolean).join(" · ")}
                  </p>
                </div>
                {s.status === "parsed" ? (
                  <span className="flex shrink-0 items-center gap-1 text-xs text-ok">
                    <CheckCircle2 className="size-3.5" /> {s.txnCount} lines{s.duplicateCount ? `, ${s.duplicateCount} repeats` : ""}
                  </span>
                ) : s.status === "failed" ? (
                  <span className="flex max-w-40 shrink-0 items-center gap-1 truncate text-xs text-danger" title={s.error ?? undefined}>
                    <AlertCircle className="size-3.5 shrink-0" /> {s.error || "Couldn't read"}
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
                    <Loader2 className="size-3.5 animate-spin" /> Reading…
                  </span>
                )}
                {(s.status === "failed" || s.stuck) && <RetryStatement id={s.id} />}
                <DeleteStatement id={s.id} name={s.filename} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {accounts.length > 0 && (
        <section className="space-y-2">
          <h2 className="section-title px-1">
            Bank lines{account ? ` · ${account.name}` : ""} · {txns.total}
          </h2>
          <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0 [&::-webkit-scrollbar]:hidden">
            {TXN_FILTERS.map(([k, l]) => (
              <Link key={l} href={billingHref(q, { txn: k })} scroll={false} className={chip(k ? txnStatus === k : txnStatus === "all")}>
                {l}
              </Link>
            ))}
          </div>
          <form action="/billing" className="flex items-center gap-2 rounded-[10px] border border-line-strong/70 bg-surface px-3">
            {Object.entries({ ...q, q: undefined }).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
            <Search className="size-4 shrink-0 text-faint" />
            <input
              name="q"
              defaultValue={q.q ?? ""}
              placeholder="Search narration, reference or amount"
              aria-label="Search bank lines"
              className="min-h-11 min-w-0 flex-1 bg-transparent text-[0.9375rem] outline-none placeholder:text-faint md:min-h-9 md:text-sm"
            />
          </form>
          {txns.rows.length === 0 ? (
            <div className="card">
              <EmptyState icon={FileSpreadsheet} title={txnStatus === "all" && !q.q ? "No bank lines yet" : "Nothing here"}>
                {txnStatus === "all" && !q.q ? "Upload a statement for one of the accounts above." : "Try another filter."}
              </EmptyState>
            </div>
          ) : (
            <ul className="card divide-y divide-line overflow-hidden">
              {txns.rows.map((t) => {
                const credit = toMinor(t.amount) > BigInt(0);
                return (
                  <li key={t.id} className={`px-3 py-2.5 ${t.ignored ? "opacity-60" : ""}`}>
                    <div className="flex items-start gap-3">
                      <span className="w-12 shrink-0 pt-0.5 text-xs text-muted tabular-nums">{formatDay(t.txnDate, false)}</span>
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-[0.8125rem] leading-snug break-words">{t.description}</p>
                        <p className="mt-0.5 truncate text-xs text-faint">{[t.counterparty, !account && t.bankAccountName, showCompany && t.companyName, t.reference].filter(Boolean).join(" · ")}</p>
                      </div>
                      <span className={`shrink-0 text-[0.875rem] font-semibold tabular-nums ${credit ? "text-ok" : ""}`}>
                        {credit ? "+" : ""}
                        {formatMoney(t.amount, t.currency)}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-15">
                      {t.matches.map((m) => (
                        <Link
                          key={m.id}
                          href={`/billing/invoices/${m.invoiceId}`}
                          className={`chip ${m.status === "confirmed" ? "bg-ok-soft text-ok" : "border border-dashed border-accent/50 text-accent"}`}
                          title={m.status === "confirmed" ? "Pays this invoice" : "Suggested — open to confirm"}
                        >
                          {m.status === "suggested" && "? "}
                          {m.counterpartyName || "Invoice"}
                          {m.invoiceNumber && ` · ${m.invoiceNumber}`}
                        </Link>
                      ))}
                      {t.ignored && t.ignoreReason && <span className="chip bg-surface-2 text-muted">{t.ignoreReason}</span>}
                      {t.status === "matched" && toMinor(t.remaining) > BigInt(0) && <span className="text-xs text-muted tabular-nums">{formatMoney(t.remaining, t.currency)} not linked</span>}
                      <span className="ml-auto flex items-center gap-0.5">
                        {!t.ignored && toMinor(t.remaining) > BigInt(0) && (
                          <FindInvoice
                            txn={{ id: t.id, companyId: t.companyId, txnDate: t.txnDate, description: t.description, counterparty: t.counterparty ?? null, amount: t.amount, currency: t.currency, remaining: t.remaining }}
                          />
                        )}
                        {t.status !== "matched" && <IgnoreTxn id={t.id} ignored={t.ignored} />}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {txns.total > txns.rows.length && (
            <p className="px-1 text-xs text-muted">
              Showing the newest {txns.rows.length} of {txns.total}. Search or pick an account to narrow it down.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
