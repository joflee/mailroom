import Link from "next/link";
import { eq } from "drizzle-orm";
import { Building2, Inbox, Landmark, ReceiptText, LayoutGrid, type LucideIcon } from "lucide-react";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { AddInvoice } from "@/components/billing/AddInvoice";
import { OverviewTab } from "@/components/billing/OverviewTab";
import { InvoicesTab } from "@/components/billing/InvoicesTab";
import { BankTab } from "@/components/billing/BankTab";
import { ReviewTab } from "@/components/billing/ReviewTab";
import { billingHref, type BillingQuery } from "@/components/billing/query";
import { billingSummary } from "@/lib/billing/match";
import { needsYou } from "@/components/billing/summary";

const TABS = ["overview", "invoices", "bank", "review"] as const;
type Tab = (typeof TABS)[number];

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/** Bills received and invoices sent for every business, their bank statements, and which payment settles which invoice. */
export default async function BillingPage({ searchParams }: PageProps<"/billing">) {
  await requireOwner();
  const sp = await searchParams;
  const companies = await db
    .select({ id: schema.companies.id, name: schema.companies.name, billing: schema.companies.billing })
    .from(schema.companies)
    .where(eq(schema.companies.kind, "business"))
    .orderBy(schema.companies.name);
  const companyId = companies.some((c) => c.id === one(sp.company)) ? one(sp.company) : undefined;
  const tab: Tab = (TABS as readonly string[]).includes(one(sp.tab) ?? "") ? (one(sp.tab) as Tab) : "overview";
  const q: BillingQuery = { tab, company: companyId, dir: one(sp.dir), status: one(sp.status), q: one(sp.q), txn: one(sp.txn), account: one(sp.account) };
  const pickable = companies.map((c) => ({ id: c.id, name: c.name, currency: c.billing?.baseCurrency ?? (c.billing?.country === "US" ? "USD" : "INR") }));
  const summary = companies.length ? await billingSummary(companyId) : null;
  const need = needsYou(summary);

  return (
    <div className="mx-auto max-w-4xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-5">
      <div className="md:pr-12">
        <PageHeader title="Billing" subtitle="Bills to pay, invoices to collect, and the bank lines that settle them." action={<AddInvoice companies={pickable} companyId={companyId} />} />
      </div>

      {!companies.length ? (
        <div className="card">
          <EmptyState icon={Building2} title="No business yet">
            Add your companies on the{" "}
            <Link href="/companies" className="font-medium text-accent hover:underline">
              Companies
            </Link>{" "}
            page first. Billing keeps each one&apos;s invoices and bank accounts apart.
          </EmptyState>
        </div>
      ) : (
        <>
          {companies.length > 1 && (
            <nav aria-label="Company" className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0 [&::-webkit-scrollbar]:hidden">
              {[{ id: undefined, name: "All companies" }, ...companies].map((c) => {
                const on = companyId === c.id;
                return (
                  <Link
                    key={c.id ?? "all"}
                    href={billingHref(q, { company: c.id, account: undefined })}
                    scroll={false}
                    aria-current={on ? "page" : undefined}
                    className={`inline-flex h-9 shrink-0 items-center rounded-full border px-3.5 text-[0.8125rem] font-medium transition ${on ? "border-accent bg-accent-soft text-accent" : "border-line text-muted hover:text-fg"}`}
                  >
                    {c.name}
                  </Link>
                );
              })}
            </nav>
          )}

          <nav
            role="tablist"
            aria-label="Billing sections"
            className="sticky top-[env(safe-area-inset-top,0px)] z-10 -mx-4 mb-4 flex gap-1 overflow-x-auto border-b border-line bg-surface/95 px-4 backdrop-blur md:-mx-8 md:px-8 [&::-webkit-scrollbar]:hidden"
          >
            {(
              [
                ["overview", "Overview", LayoutGrid, null],
                ["invoices", "Invoices", ReceiptText, null],
                ["bank", "Bank", Landmark, need.unmatched || null],
                ["review", "Review", Inbox, need.review + need.suggested || null],
              ] as [Tab, string, LucideIcon, number | null][]
            ).map(([key, label, Icon, n]) => (
              <Link
                key={key}
                href={billingHref({ tab: key, company: companyId })}
                role="tab"
                aria-selected={tab === key}
                scroll={false}
                className={`-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-3 text-sm font-medium transition ${tab === key ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg"}`}
              >
                <Icon className="size-4" />
                {label}
                {n ? <span className={`rounded-full px-1.5 text-xs ${key === "review" ? "bg-badge font-semibold text-white" : "bg-surface-2 text-muted"}`}>{n}</span> : null}
              </Link>
            ))}
          </nav>

          {tab === "overview" && <OverviewTab q={q} companies={companies} summary={summary} />}
          {tab === "invoices" && <InvoicesTab q={q} companies={pickable} />}
          {tab === "bank" && <BankTab q={q} companies={pickable} />}
          {tab === "review" && <ReviewTab q={q} />}
        </>
      )}
    </div>
  );
}
