import Link from "next/link";
import { ChevronRight, ReceiptText } from "lucide-react";
import { formatMoney } from "@/lib/billing/money";
import { STATUS_CLASS, STATUS_LABEL, statusKey } from "./shared";

type Inv = { id: string; direction: string; status: string; invoiceNumber: string | null; counterpartyName: string | null; total: string; currency: string; dueDate: string | null };

/** Mail view: invoices already made from this mail, with their status. */
export function MailInvoices({ invoices }: { invoices: Inv[] }) {
  if (!invoices.length) return null;
  return (
    <section aria-label="Invoices from this mail" className="mt-4 rounded-2xl border border-line p-1.5">
      <h2 className="flex items-center gap-1.5 px-2 pt-1.5 pb-1 text-[0.8125rem] font-semibold">
        <ReceiptText className="size-4 text-accent" /> In billing
      </h2>
      <ul>
        {invoices.map((i) => {
          const k = statusKey(i);
          return (
            <li key={i.id}>
              <Link href={`/billing/invoices/${i.id}`} className="flex min-h-11 items-center gap-2.5 rounded-xl px-2 py-1.5 text-sm hover:bg-surface-2">
                <span className="min-w-0 flex-1 truncate">
                  {i.direction === "sent" ? "Invoice to " : "Bill from "}
                  <span className="font-medium">{i.counterpartyName || "unknown"}</span>
                  {i.invoiceNumber && <span className="text-muted"> · {i.invoiceNumber}</span>}
                </span>
                <span className="shrink-0 tabular-nums">{formatMoney(i.total, i.currency)}</span>
                <span className={`chip ${STATUS_CLASS[k]}`}>{STATUS_LABEL[k]}</span>
                <ChevronRight className="size-4 shrink-0 text-faint" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
