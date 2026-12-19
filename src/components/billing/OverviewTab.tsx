import Link from "next/link";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, ChevronRight, Landmark, Link2, Sparkles } from "lucide-react";
import type { BillingCompanySummary } from "@/lib/billing/summary";
import type { BillingProfile } from "@/db/schema";
import { formatMoney, toMinor } from "@/lib/billing/money";
import { avatarColors } from "@/components/labels";
import { billingHref, type BillingQuery } from "./query";
import { COUNTRY_LABEL, ENTITY_LABEL } from "./shared";

/** One card per company: what it owes and is owed (per currency, never added across currencies) and what needs a look. */
export function OverviewTab({ q, companies, summary }: { q: BillingQuery; companies: { id: string; name: string; billing: BillingProfile }[]; summary: BillingCompanySummary[] | null }) {
  const by = new Map((summary ?? []).map((s) => [s.companyId, s]));
  const shown = companies.filter((c) => !q.company || c.id === q.company);

  return (
    <div className="grid gap-3 md:grid-cols-2">
      {shown.map((c) => {
        const s = by.get(c.id);
        const b = c.billing ?? {};
        const facts = [b.entityType && ENTITY_LABEL[b.entityType], b.country && (COUNTRY_LABEL[b.country] ?? b.country), b.gstin && `GSTIN ${b.gstin}`].filter(Boolean);
        const cur = (s?.currencies ?? []).filter((x) => toMinor(x.payableOutstanding) || toMinor(x.receivableOutstanding) || x.overduePayableCount || x.overdueReceivableCount);
        const overdue = (s?.currencies ?? []).reduce((n, x) => n + x.overduePayableCount + x.overdueReceivableCount, 0);
        const go = (patch: Partial<BillingQuery>) => billingHref({ company: c.id }, patch);
        const needs: [number, string, string, typeof Sparkles][] = [
          [s?.counts.review ?? 0, "invoices to check", go({ tab: "review" }), Sparkles],
          [s?.counts.suggestedMatches ?? 0, "payments to confirm", go({ tab: "review" }), Link2],
          [s?.counts.unmatchedTxns ?? 0, "bank lines without an invoice", go({ tab: "bank", txn: "unmatched" }), Landmark],
        ];
        return (
          <section key={c.id} className="card flex flex-col p-4" aria-label={c.name}>
            <header className="mb-3 flex items-start gap-2.5">
              <span className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: avatarColors(c.name).fg }} />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-base font-semibold">{c.name}</h2>
                {facts.length ? (
                  <p className="truncate text-xs text-muted">{facts.join(" · ")}</p>
                ) : (
                  <Link href={`/companies/${c.id}?tab=billing`} className="text-xs font-medium text-accent hover:underline">
                    Add legal &amp; tax details
                  </Link>
                )}
              </div>
            </header>

            {cur.length ? (
              <dl className="space-y-2">
                {cur.map((x) => (
                  <div key={x.currency} className="grid grid-cols-2 gap-2">
                    <Link href={go({ tab: "invoices", dir: "received", status: "unpaid" })} className="rounded-xl bg-surface-2 px-3 py-2 hover:brightness-95">
                      <dt className="flex items-center gap-1 text-xs text-muted">
                        <ArrowUpRight className="size-3.5" /> To pay
                      </dt>
                      <dd className="text-[0.9375rem] font-semibold tabular-nums">{formatMoney(x.payableOutstanding, x.currency)}</dd>
                      {x.overduePayableCount > 0 && <dd className="text-xs text-danger tabular-nums">{formatMoney(x.overduePayable, x.currency)} overdue</dd>}
                    </Link>
                    <Link href={go({ tab: "invoices", dir: "sent", status: "unpaid" })} className="rounded-xl bg-surface-2 px-3 py-2 hover:brightness-95">
                      <dt className="flex items-center gap-1 text-xs text-muted">
                        <ArrowDownLeft className="size-3.5" /> To collect
                      </dt>
                      <dd className="text-[0.9375rem] font-semibold tabular-nums">{formatMoney(x.receivableOutstanding, x.currency)}</dd>
                      {x.overdueReceivableCount > 0 && <dd className="text-xs text-danger tabular-nums">{formatMoney(x.overdueReceivable, x.currency)} overdue</dd>}
                    </Link>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm text-muted">Nothing unpaid.</p>
            )}

            {overdue > 0 && (
              <Link href={go({ tab: "invoices", status: "overdue" })} className="mt-2 flex items-center gap-1.5 text-[0.8125rem] font-medium text-danger hover:underline">
                <AlertTriangle className="size-4" /> {overdue} overdue {overdue === 1 ? "invoice" : "invoices"}
              </Link>
            )}

            {needs.some(([n]) => n > 0) && (
              <ul className="mt-3 -mb-1 border-t border-line pt-2">
                {needs
                  .filter(([n]) => n > 0)
                  .map(([n, label, href, Icon]) => (
                    <li key={label}>
                      <Link href={href} className="-mx-2 flex min-h-10 items-center gap-2 rounded-lg px-2 text-[0.8125rem] hover:bg-surface-2">
                        <Icon className="size-4 text-accent" />
                        <span className="flex-1">
                          <span className="font-semibold tabular-nums">{n}</span> {label}
                        </span>
                        <ChevronRight className="size-4 text-faint" />
                      </Link>
                    </li>
                  ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
