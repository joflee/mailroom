import Link from "next/link";
import { and, desc, eq, ne } from "drizzle-orm";
import { ArrowRight, CheckCircle2, Mail, Pencil, Sparkles } from "lucide-react";
import { db, schema } from "@/db";
import { listInvoices } from "@/lib/billing/invoices";
import { formatMoney } from "@/lib/billing/money";
import { EmptyState } from "@/components/EmptyState";
import { InvoiceStatusButtons, MatchButtons, RunMatching, SourceChip } from "./InvoiceActions";
import { formatDay } from "./shared";
import type { BillingQuery } from "./query";

/** Payments the matcher thinks settle an invoice, waiting for a yes / no. */
async function suggestedMatches(companyId?: string) {
  const i = schema.invoices;
  const t = schema.bankTransactions;
  return db
    .select({
      id: schema.invoiceMatches.id,
      amount: schema.invoiceMatches.amount,
      score: schema.invoiceMatches.score,
      reason: schema.invoiceMatches.reason,
      invoiceId: i.id,
      direction: i.direction,
      counterpartyName: i.counterpartyName,
      invoiceNumber: i.invoiceNumber,
      total: i.total,
      currency: i.currency,
      txnDate: t.txnDate,
      description: t.description,
      txnAmount: t.amount,
      txnCurrency: t.currency,
      accountName: schema.bankAccounts.name,
    })
    .from(schema.invoiceMatches)
    .innerJoin(i, eq(i.id, schema.invoiceMatches.invoiceId))
    .innerJoin(t, eq(t.id, schema.invoiceMatches.transactionId))
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, t.bankAccountId))
    .where(and(eq(schema.invoiceMatches.status, "suggested"), ne(i.status, "void"), companyId ? eq(i.companyId, companyId) : undefined))
    .orderBy(desc(schema.invoiceMatches.score))
    .limit(100);
}

export async function ReviewTab({ q }: { q: BillingQuery }) {
  const [found, matches] = await Promise.all([listInvoices({ companyId: q.company, status: "review", limit: 100 }), suggestedMatches(q.company)]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">AI reads bills in your mail and pairs invoices with bank lines. Check its work here.</p>
        <RunMatching companyId={q.company} />
      </div>

      {!found.length && !matches.length && (
        <div className="card">
          <EmptyState icon={CheckCircle2} title="All checked">
            New invoices from mail and suggested payments show up here.
          </EmptyState>
        </div>
      )}

      {found.length > 0 && (
        <section>
          <h2 className="section-title mb-1 px-1">Found in mail · {found.length}</h2>
          <ul className="card divide-y divide-line overflow-hidden">
            {found.map((i) => (
              <li key={i.id} className="px-3 py-3">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 text-[0.875rem] font-medium">
                      <Sparkles className="size-3.5 shrink-0 text-accent" />
                      <span className="truncate">
                        {i.direction === "sent" ? "Invoice to " : "Bill from "}
                        {i.counterpartyName || "unknown"}
                      </span>
                    </p>
                    <p className="mt-0.5 truncate text-[0.8125rem] text-muted">
                      {[i.invoiceNumber, i.issueDate && formatDay(i.issueDate), i.dueDate && `due ${formatDay(i.dueDate)}`, !q.company && i.companyName].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <p className="shrink-0 text-[0.875rem] font-semibold tabular-nums">{formatMoney(i.total, i.currency)}</p>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <InvoiceStatusButtons id={i.id} status={i.status} compact />
                  <Link href={`/billing/invoices/${i.id}`} className="inline-flex min-h-9 items-center gap-1 rounded-full bg-fill px-3 text-[0.8125rem] font-medium">
                    <Pencil className="size-3.5" /> Edit
                  </Link>
                  {i.messageId && (
                    <Link href={`/m/${i.messageId}`} className="inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-[0.8125rem] font-medium text-muted hover:bg-fill hover:text-fg">
                      <Mail className="size-3.5" /> Mail
                    </Link>
                  )}
                  <SourceChip source={i.source} compact />
                  {i.aiConfidence != null && i.aiConfidence < 0.6 && <span className="chip bg-warn-bg text-warn-fg">{i.source === "rules" ? "Unsure" : "AI unsure"} — check amounts</span>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {matches.length > 0 && (
        <section>
          <h2 className="section-title mb-1 px-1">Is this the payment? · {matches.length}</h2>
          <ul className="card divide-y divide-line overflow-hidden">
            {matches.map((m) => (
              <li key={m.id} className="flex items-start gap-3 px-3 py-3">
                <div className="min-w-0 flex-1 text-[0.8125rem]">
                  <Link href={`/billing/invoices/${m.invoiceId}`} className="block truncate text-[0.875rem] font-medium hover:underline">
                    {m.counterpartyName || "Unknown"}
                    {m.invoiceNumber && <span className="font-normal text-muted"> · {m.invoiceNumber}</span>}
                    <span className="font-normal text-muted"> · {formatMoney(m.total, m.currency)}</span>
                  </Link>
                  <p className="mt-1 flex min-w-0 items-center gap-1.5 text-muted">
                    <ArrowRight className="size-3.5 shrink-0 text-faint" />
                    <span className="shrink-0 tabular-nums">{formatDay(m.txnDate, false)}</span>
                    <span className="truncate">{m.description}</span>
                    <span className={`shrink-0 font-medium tabular-nums ${m.txnAmount.startsWith("-") ? "text-fg" : "text-ok"}`}>{formatMoney(m.txnAmount, m.txnCurrency)}</span>
                  </p>
                  <p className="mt-0.5 truncate text-xs text-faint">
                    {m.accountName}
                    {m.reason && <> · {m.reason}</>} · {Math.round(m.score * 100)}% sure
                  </p>
                </div>
                <MatchButtons id={m.id} status="suggested" fx={m.txnCurrency !== m.currency ? { currency: m.currency, suggested: m.amount } : undefined} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
