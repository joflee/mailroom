import Link from "next/link";
import { Mail, ReceiptText, Search } from "lucide-react";
import { listInvoices, type InvoiceRow } from "@/lib/billing/invoices";
import { formatMoney, toMinor } from "@/lib/billing/money";
import { EmptyState } from "@/components/EmptyState";
import { billingHref, type BillingQuery } from "./query";
import { STATUS_CLASS, STATUS_LABEL, formatDay, isOverdue, statusKey } from "./shared";
import type { BillingCompany } from "./AddInvoice";
import { SourceChip } from "./InvoiceActions";

const STATUS_FILTERS: [string | undefined, string][] = [
  [undefined, "All"],
  ["review", "To review"],
  ["unpaid", "Unpaid"],
  ["overdue", "Overdue"],
  ["paid", "Paid"],
  ["void", "Void"],
];

const statusFor = (s?: string) => (s === "unpaid" || s === "overdue" ? ["open", "partial"] : s && ["review", "paid", "void"].includes(s) ? s : ["review", "open", "partial", "paid"]);

/** One invoice line: counterparty, number, dates, amount, paid / left, status, source mail. */
export function InvoiceLine({ i, showCompany }: { i: InvoiceRow; showCompany: boolean }) {
  const k = statusKey(i);
  const partlyPaid = toMinor(i.paidAmount) > BigInt(0) && i.status !== "paid";
  return (
    <li className="flex items-center gap-2 pr-2">
      <Link href={`/billing/invoices/${i.id}`} className="flex min-w-0 flex-1 items-start gap-3 px-3 py-3 hover:bg-surface-2/60">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-[0.875rem] leading-snug font-medium">
            <span className="truncate">{i.counterpartyName || "Unknown"}</span>
            <SourceChip source={i.source} compact />
          </p>
          <p className="mt-0.5 truncate text-[0.8125rem] text-muted">
            {i.direction === "sent" ? "Sent" : "Bill"}
            {i.invoiceNumber && <> · {i.invoiceNumber}</>}
            {i.issueDate && <> · {formatDay(i.issueDate)}</>}
            {i.dueDate && i.status !== "paid" && i.status !== "void" && <span className={isOverdue(i) ? "text-danger" : ""}> · due {formatDay(i.dueDate)}</span>}
            {showCompany && <> · {i.companyName}</>}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className={`text-[0.875rem] font-semibold tabular-nums ${i.status === "void" ? "text-faint line-through" : ""}`}>{formatMoney(i.total, i.currency)}</p>
          <div className="mt-1 flex items-center justify-end gap-1.5">
            {partlyPaid && <span className="text-xs text-muted tabular-nums">{formatMoney(i.remaining, i.currency)} left</span>}
            <span className={`chip ${STATUS_CLASS[k]}`}>{STATUS_LABEL[k]}</span>
          </div>
        </div>
      </Link>
      {i.messageId ? (
        <Link href={`/m/${i.messageId}`} className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg" aria-label="Open the mail" title="Open the mail">
          <Mail className="size-4" />
        </Link>
      ) : (
        <span className="size-8 shrink-0" aria-hidden />
      )}
    </li>
  );
}

export async function InvoicesTab({ q, companies }: { q: BillingQuery; companies: BillingCompany[] }) {
  const direction = q.dir === "received" || q.dir === "sent" ? q.dir : undefined;
  let list = await listInvoices({ companyId: q.company, direction, status: statusFor(q.status), q: q.q, limit: 300 });
  if (q.status === "overdue") list = list.filter(isOverdue);
  const chip = (on: boolean) => `inline-flex h-8 shrink-0 items-center rounded-full px-3 text-[0.8125rem] font-medium transition ${on ? "bg-fg text-surface" : "bg-fill text-muted hover:text-fg"}`;

  return (
    <div className="space-y-3">
      <div role="tablist" aria-label="Type" className="inline-flex rounded-[10px] bg-fill p-0.5 text-[0.8125rem]">
        {(
          [
            [undefined, "All"],
            ["received", "Received"],
            ["sent", "Sent"],
          ] as const
        ).map(([k, l]) => (
          <Link
            key={l}
            role="tab"
            aria-selected={direction === k}
            scroll={false}
            href={billingHref(q, { dir: k })}
            className={`inline-flex h-9 items-center rounded-lg px-3 font-medium ${direction === k ? "bg-surface text-fg shadow-[0_1px_3px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.04)]" : "text-muted hover:text-fg"}`}
          >
            {l}
          </Link>
        ))}
      </div>
      <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0 [&::-webkit-scrollbar]:hidden">
        {STATUS_FILTERS.map(([k, l]) => (
          <Link key={l} href={billingHref(q, { status: k })} scroll={false} className={chip(q.status === k)} aria-current={q.status === k ? "true" : undefined}>
            {l}
          </Link>
        ))}
      </div>
      {/* plain GET form: works before the page is interactive */}
      <form action="/billing" className="flex items-center gap-2 rounded-[10px] border border-line-strong/70 bg-surface px-3">
        {Object.entries({ ...q, q: undefined }).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
        <Search className="size-4 shrink-0 text-faint" />
        <input
          name="q"
          defaultValue={q.q ?? ""}
          placeholder="Search name, number or description"
          aria-label="Search invoices"
          className="min-h-11 min-w-0 flex-1 bg-transparent text-[0.9375rem] outline-none placeholder:text-faint md:min-h-9 md:text-sm"
        />
      </form>

      {list.length === 0 ? (
        <div className="card">
          <EmptyState icon={ReceiptText} title={q.q || q.status || q.dir ? "No invoices match" : "No invoices yet"}>
            {q.q || q.status || q.dir ? "Try another filter." : "Add one with “Add invoice”, or open a bill in your mail and tap “Add to billing”."}
          </EmptyState>
        </div>
      ) : (
        <ul className="card divide-y divide-line overflow-hidden">
          {list.map((i) => (
            <InvoiceLine key={i.id} i={i} showCompany={!q.company && companies.length > 1} />
          ))}
        </ul>
      )}
    </div>
  );
}
