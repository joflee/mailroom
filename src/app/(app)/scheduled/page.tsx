import Link from "next/link";
import { and, asc, eq } from "drizzle-orm";
import { Clock3 } from "lucide-react";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth/session";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { formatFull, shortAddress } from "@/components/labels";

export default async function ScheduledPage() {
  const user = await requireUser();
  const rows = await db
    .select({ id: schema.drafts.id, at: schema.drafts.scheduledAt, to: schema.drafts.toAddr, text: schema.drafts.draftText, messageId: schema.drafts.messageId, subject: schema.messages.subject, ownSubject: schema.drafts.subject })
    .from(schema.drafts)
    .leftJoin(schema.messages, eq(schema.messages.id, schema.drafts.messageId))
    .where(and(eq(schema.drafts.status, "scheduled"), eq(schema.drafts.createdByUserId, user.id)))
    .orderBy(asc(schema.drafts.scheduledAt));

  return (
    <div className="mx-auto max-w-3xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-5">
      <PageHeader title="Scheduled" subtitle="Replies waiting to go out at the time you picked. Open one to change or cancel it." />
      {rows.length === 0 ? (
        <div className="card">
          <EmptyState icon={Clock3} title="Nothing scheduled">Use the arrow next to Send to send a reply later.</EmptyState>
        </div>
      ) : (
        <ul className="card divide-y divide-line overflow-hidden">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={r.messageId ? `/m/${r.messageId}#reply` : `/compose?draft=${r.id}`} className="flex items-start gap-3 px-4 py-3 transition hover:bg-surface-2">
                <Clock3 className="mt-0.5 size-4 shrink-0 text-accent" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate text-[0.875rem] font-medium" title={r.to ?? ""}>To {shortAddress(r.to)}</span>
                    <span className="ml-auto shrink-0 text-xs font-medium text-accent">{r.at ? formatFull(r.at) : ""}</span>
                  </div>
                  <div className="truncate text-[0.8125rem] text-muted">{r.messageId ? `Re: ${r.subject ?? ""}` : r.ownSubject || "(no subject)"}</div>
                  <div className="truncate text-[0.8125rem] text-faint">{r.text}</div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
