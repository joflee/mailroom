import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { ChevronLeft, ExternalLink, FileText, Link2, Mail } from "lucide-react";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { getInvoice } from "@/lib/billing/invoices";
import { getInvoiceReader } from "@/lib/settings";
import { formatMoney, toMinor } from "@/lib/billing/money";
import { InvoiceForm } from "@/components/billing/InvoiceForm";
import { DeleteInvoice, InvoiceStatusButtons, MatchButtons, ReadWithAi, SourceChip } from "@/components/billing/InvoiceActions";
import { LinkPayment } from "@/components/billing/LinkPayment";
import { DIRECTION_LABEL, STATUS_CLASS, STATUS_LABEL, formatDay, statusKey } from "@/components/billing/shared";

export default async function InvoicePage({ params }: PageProps<"/billing/invoices/[id]">) {
  await requireOwner();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const data = await getInvoice(id);
  if (!data) notFound();
  const { invoice: inv, company, matches, remaining } = data;

  const [companies, [att], [mail], reader] = await Promise.all([
    db.select({ id: schema.companies.id, name: schema.companies.name, billing: schema.companies.billing }).from(schema.companies).where(eq(schema.companies.kind, "business")).orderBy(schema.companies.name),
    inv.attachmentId ? db.select({ mime: schema.attachments.mime, filename: schema.attachments.filename }).from(schema.attachments).where(eq(schema.attachments.id, inv.attachmentId)) : Promise.resolve([]),
    inv.messageId
      ? db
          .select({ subject: schema.messages.subject, fromName: schema.messages.fromName, fromEmail: schema.messages.fromEmail, receivedAt: schema.messages.receivedAt })
          .from(schema.messages)
          .where(eq(schema.messages.id, inv.messageId))
      : Promise.resolve([]),
    getInvoiceReader(),
  ]);
  // read on this computer, and the AI may be used (key set, Settings → AI → Reading invoices: Automatic)
  const canReadWithAi = inv.source === "rules" && reader === "ai" && !!(inv.messageId || inv.filePath);
  const mime = inv.fileMime ?? att?.mime ?? "";
  const hasFile = !!(inv.attachmentId || inv.filePath);
  const fileUrl = `/api/billing/invoices/${inv.id}/file?inline=1`;
  const k = statusKey(inv);
  const live = matches.filter((m) => m.status !== "rejected");
  const canLink = inv.status !== "void" && inv.status !== "paid";
  const pickable = companies.map((c) => ({ id: c.id, name: c.name, currency: c.billing?.baseCurrency ?? (c.billing?.country === "US" ? "USD" : "INR") }));

  return (
    <div className="mx-auto max-w-5xl space-y-4 px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-5">
      <Link href={`/billing?tab=invoices&company=${inv.companyId}`} className="-ml-2 inline-flex min-h-10 items-center gap-1 rounded-xl px-2 text-sm text-muted hover:text-fg">
        <ChevronLeft className="size-4" /> Invoices
      </Link>

      <header className="flex flex-wrap items-start gap-3 md:pr-12">
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <span className={`chip ${STATUS_CLASS[k]}`}>{STATUS_LABEL[k]}</span>
            <span className="chip bg-(--cat-quiet-bg) text-muted">{DIRECTION_LABEL[inv.direction]}</span>
            <span className="chip bg-(--cat-quiet-bg) text-muted">{company.name}</span>
            <SourceChip source={inv.source} />
          </div>
          <h1 className="truncate text-[1.625rem] leading-tight font-bold tracking-tight">{inv.counterpartyName || "Unknown"}</h1>
          <p className="text-sm text-muted">{[inv.invoiceNumber, inv.issueDate && formatDay(inv.issueDate), inv.dueDate && `due ${formatDay(inv.dueDate)}`].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="text-right">
          <p className="text-[1.375rem] font-bold tabular-nums">{formatMoney(inv.total, inv.currency)}</p>
          {toMinor(inv.paidAmount) > BigInt(0) && (
            <p className="text-sm text-muted tabular-nums">
              {formatMoney(inv.paidAmount, inv.currency)} paid · {formatMoney(remaining, inv.currency)} left
            </p>
          )}
          {inv.tdsAmount && toMinor(inv.tdsAmount) > BigInt(0) && <p className="text-xs text-faint tabular-nums">TDS {formatMoney(inv.tdsAmount, inv.currency)}</p>}
        </div>
      </header>

      <div className="flex flex-wrap gap-2">
        <InvoiceStatusButtons id={inv.id} status={inv.status} />
        {canReadWithAi && <ReadWithAi id={inv.id} />}
        <DeleteInvoice id={inv.id} />
      </div>
      {inv.status === "review" &&
        (inv.source === "rules" ? (
          <p className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-warn-fg">
            Read on this computer (no AI) from {inv.messageId ? "a mail" : "a file"}. Check the number, dates and tax, then confirm.
            {inv.aiConfidence != null && inv.aiConfidence < 0.6 && " It wasn't sure about this one."}
          </p>
        ) : (
          <p className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-warn-fg">AI read this from {inv.messageId ? "a mail" : "a file"}. Check the amounts and dates, then confirm.</p>
        ))}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <section className="card p-4" aria-label="Payments">
            <h2 className="mb-2 flex items-center gap-1.5 text-base font-semibold">
              <Link2 className="size-4 text-accent" /> Payments
            </h2>
            {live.length ? (
              <ul className="mb-3 divide-y divide-line">
                {live.map((m) => (
                  <li key={m.id} className="flex items-start gap-3 py-2.5">
                    <div className="min-w-0 flex-1 text-[0.8125rem]">
                      <p className="flex items-center gap-1.5">
                        <span className={`chip ${m.status === "confirmed" ? "bg-ok-soft text-ok" : "bg-accent-soft text-accent"}`}>{m.status === "confirmed" ? "Paid with" : "Suggested"}</span>
                        <span className="tabular-nums text-muted">{formatDay(m.txn.txnDate)}</span>
                        <span className="ml-auto font-medium tabular-nums">{formatMoney(m.amount, inv.currency)}</span>
                      </p>
                      <p className="mt-1 line-clamp-2 break-words">{m.txn.description}</p>
                      <p className="mt-0.5 truncate text-xs text-faint">
                        {m.bankAccountName}
                        {m.txn.currency !== inv.currency && <> · bank amount {formatMoney(m.txn.amount, m.txn.currency)}</>}
                        {m.status === "suggested" && m.reason && <> · {m.reason}</>}
                      </p>
                    </div>
                    <MatchButtons id={m.id} status={m.status} fx={m.txn.currency !== inv.currency ? { currency: inv.currency, suggested: m.amount } : undefined} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mb-3 text-sm text-muted">{canLink ? "No payment linked yet. Upload a bank statement and it's matched automatically, or link one yourself." : "No payments linked."}</p>
            )}
            {canLink && <LinkPayment invoiceId={inv.id} companyId={inv.companyId} direction={inv.direction} currency={inv.currency} remaining={remaining} />}
          </section>

          <section className="card p-4" aria-label="Details">
            <h2 className="mb-4 text-base font-semibold">Details</h2>
            <InvoiceForm inv={inv} companies={pickable} />
          </section>
        </div>

        <div className="space-y-4">
          {inv.messageId && (
            <Link href={`/m/${inv.messageId}`} className="card flex items-center gap-3 p-3 hover:bg-surface-2">
              <Mail className="size-5 shrink-0 text-accent" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.875rem] font-medium">{mail?.subject || "(no subject)"}</span>
                <span className="block truncate text-xs text-muted">
                  {mail ? `${mail.fromName || mail.fromEmail} · ${mail.receivedAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : "Open the mail"}
                </span>
              </span>
            </Link>
          )}
          {hasFile ? (
            <section className="card overflow-hidden" aria-label="Invoice file">
              <div className="flex items-center gap-2 border-b border-line px-3 py-2">
                <FileText className="size-4 text-faint" />
                <span className="min-w-0 flex-1 truncate text-sm">{inv.fileName ?? att?.filename ?? "Invoice"}</span>
                <a href={fileUrl} target="_blank" rel="noopener" className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-[0.8125rem] font-medium text-accent hover:bg-surface-2">
                  <ExternalLink className="size-4" /> Open
                </a>
              </div>
              {mime.startsWith("image/") ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={fileUrl} alt="Invoice" className="block w-full bg-white" />
              ) : (
                <object data={fileUrl} type="application/pdf" aria-label="Invoice PDF" className="block h-[70dvh] w-full bg-white">
                  <p className="p-4 text-sm text-muted">
                    Your browser can&apos;t show the PDF here.{" "}
                    <a href={fileUrl} target="_blank" rel="noopener" className="font-medium text-accent">
                      Open it
                    </a>
                    .
                  </p>
                </object>
              )}
            </section>
          ) : (
            !inv.messageId && <p className="card p-4 text-sm text-muted">Typed in by hand, so there&apos;s no file.</p>
          )}
        </div>
      </div>
    </div>
  );
}
