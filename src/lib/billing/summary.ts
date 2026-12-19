// Billing overview per company: what we owe, what we're owed, what's overdue, what needs a look.
// A handful of grouped queries (no per-company loop); money is summed in SQL numeric, which is exact.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { BillingProfile } from "@/db/schema";

export type BillingCurrencySummary = {
  currency: string;
  /** open/partial bills we still have to pay (remaining = total − paid) */
  payableOutstanding: string;
  /** open/partial invoices customers still owe us */
  receivableOutstanding: string;
  overduePayable: string;
  overdueReceivable: string;
  overduePayableCount: number;
  overdueReceivableCount: number;
  /** confirmed payments against bills, bank date in the current month */
  paidThisMonth: string;
  /** confirmed receipts against our invoices, bank date in the current month */
  receivedThisMonth: string;
};

export type BillingCompanySummary = {
  companyId: string;
  name: string;
  slug: string;
  kind: "business" | "personal";
  billing: BillingProfile;
  currencies: BillingCurrencySummary[];
  counts: { review: number; open: number; suggestedMatches: number; unmatchedTxns: number };
};

type Row = Record<string, unknown>;
const n = (v: unknown) => Number(v ?? 0);
const s = (v: unknown) => String(v ?? "0.00");

export async function billingSummary(companyId?: string): Promise<BillingCompanySummary[]> {
  const only = (col: string) => (companyId ? sql`and ${sql.raw(col)} = ${companyId}` : sql``);

  // business companies, plus the personal profile only if it has billing data
  const companies = await db.execute<Row>(sql`
    select c.id, c.name, c.slug, c.kind, c.billing from companies c
    where (c.kind = 'business'
       or exists (select 1 from invoices i where i.company_id = c.id)
       or exists (select 1 from bank_accounts a where a.company_id = c.id)) ${only("c.id")}
    order by c.name`);

  const money = await db.execute<Row>(sql`
    select i.company_id, i.currency,
      coalesce(sum(i.total - i.paid_amount) filter (where i.direction = 'received'), 0)::text as payable,
      coalesce(sum(i.total - i.paid_amount) filter (where i.direction = 'sent'), 0)::text as receivable,
      coalesce(sum(i.total - i.paid_amount) filter (where i.direction = 'received' and i.due_date < current_date), 0)::text as overdue_payable,
      coalesce(sum(i.total - i.paid_amount) filter (where i.direction = 'sent' and i.due_date < current_date), 0)::text as overdue_receivable,
      count(*) filter (where i.direction = 'received' and i.due_date < current_date)::int as overdue_payable_count,
      count(*) filter (where i.direction = 'sent' and i.due_date < current_date)::int as overdue_receivable_count
    from invoices i
    where i.status in ('open', 'partial') and i.total > i.paid_amount ${only("i.company_id")}
    group by i.company_id, i.currency`);

  const month = await db.execute<Row>(sql`
    select i.company_id, i.currency,
      coalesce(sum(m.amount) filter (where i.direction = 'received'), 0)::text as paid,
      coalesce(sum(m.amount) filter (where i.direction = 'sent'), 0)::text as received
    from invoice_matches m
    join invoices i on i.id = m.invoice_id
    join bank_transactions t on t.id = m.transaction_id
    where m.status = 'confirmed' and i.status <> 'void' and t.txn_date >= date_trunc('month', current_date)::date ${only("i.company_id")}
    group by i.company_id, i.currency`);

  const statusCounts = await db.execute<Row>(sql`
    select i.company_id,
      count(*) filter (where i.status = 'review')::int as review,
      count(*) filter (where i.status in ('open', 'partial'))::int as open
    from invoices i
    where i.status in ('review', 'open', 'partial') ${only("i.company_id")}
    group by i.company_id`);

  const suggested = await db.execute<Row>(sql`
    select i.company_id, count(*)::int as suggested
    from invoice_matches m join invoices i on i.id = m.invoice_id
    where m.status = 'suggested' and i.status <> 'void' ${only("i.company_id")}
    group by i.company_id`);

  const unmatched = await db.execute<Row>(sql`
    select a.company_id, count(*)::int as unmatched
    from bank_transactions t join bank_accounts a on a.id = t.bank_account_id
    where t.ignored = false and t.txn_date > current_date - 180 ${only("a.company_id")}
      and not exists (select 1 from invoice_matches m where m.transaction_id = t.id and m.status = 'confirmed')
    group by a.company_id`);

  const byCompany = <T extends Row>(rows: Iterable<T>) => {
    const m = new Map<string, T[]>();
    for (const r of rows) {
      const k = String(r.company_id);
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r);
    }
    return m;
  };
  const moneyBy = byCompany(money);
  const monthBy = byCompany(month);
  const statusBy = byCompany(statusCounts);
  const suggestedBy = byCompany(suggested);
  const unmatchedBy = byCompany(unmatched);

  return [...companies].map((c) => {
    const id = String(c.id);
    const cur = new Map<string, BillingCurrencySummary>();
    const slot = (currency: string) => {
      if (!cur.has(currency)) {
        cur.set(currency, {
          currency,
          payableOutstanding: "0.00",
          receivableOutstanding: "0.00",
          overduePayable: "0.00",
          overdueReceivable: "0.00",
          overduePayableCount: 0,
          overdueReceivableCount: 0,
          paidThisMonth: "0.00",
          receivedThisMonth: "0.00",
        });
      }
      return cur.get(currency)!;
    };
    for (const r of moneyBy.get(id) ?? []) {
      Object.assign(slot(String(r.currency)), {
        payableOutstanding: s(r.payable),
        receivableOutstanding: s(r.receivable),
        overduePayable: s(r.overdue_payable),
        overdueReceivable: s(r.overdue_receivable),
        overduePayableCount: n(r.overdue_payable_count),
        overdueReceivableCount: n(r.overdue_receivable_count),
      });
    }
    for (const r of monthBy.get(id) ?? []) Object.assign(slot(String(r.currency)), { paidThisMonth: s(r.paid), receivedThisMonth: s(r.received) });
    const st = statusBy.get(id)?.[0];
    return {
      companyId: id,
      name: String(c.name),
      slug: String(c.slug),
      kind: c.kind as "business" | "personal",
      billing: (c.billing ?? {}) as BillingProfile,
      currencies: [...cur.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
      counts: {
        review: n(st?.review),
        open: n(st?.open),
        suggestedMatches: n(suggestedBy.get(id)?.[0]?.suggested),
        unmatchedTxns: n(unmatchedBy.get(id)?.[0]?.unmatched),
      },
    };
  });
}
