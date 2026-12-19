import Link from "next/link";
import { and, desc, eq, sql } from "drizzle-orm";
import { Eye, EyeOff, Send } from "lucide-react";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth/session";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { Avatar } from "@/components/Avatar";
import { formatWhen, shortAddress } from "@/components/labels";
import { publicAppUrl, trackingEnabled } from "@/lib/tracking";

function ago(d: Date) {
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

export default async function SentPage() {
  const user = await requireUser();
  const rows = await db
    .select({
      id: schema.drafts.id,
      to: schema.drafts.toAddr,
      subject: schema.drafts.subject,
      text: schema.drafts.finalSentText,
      sentAt: schema.drafts.sentAt,
      messageId: schema.drafts.messageId,
      account: sql<string>`coalesce(${schema.accounts.nickname}, ${schema.accounts.email})`,
      openCount: schema.mailOpens.openCount,
      firstOpenedAt: schema.mailOpens.firstOpenedAt,
      lastOpenedAt: schema.mailOpens.lastOpenedAt,
      lastClient: schema.mailOpens.lastClient,
      tracked: sql<boolean>`${schema.mailOpens.id} is not null`,
      sentCopyId: sql<string | null>`(select m.id from messages m where m.gmail_id = ${schema.drafts.sentGmailId} or m.gmail_id = 'sent:' || ${schema.drafts.sentGmailId} limit 1)`,
    })
    .from(schema.drafts)
    .leftJoin(schema.messages, eq(schema.messages.id, schema.drafts.messageId))
    .leftJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${schema.drafts.accountId}, ${schema.messages.accountId})`)
    .leftJoin(schema.mailOpens, eq(schema.mailOpens.draftId, schema.drafts.id))
    .where(and(eq(schema.drafts.status, "sent"), eq(schema.drafts.createdByUserId, user.id)))
    .orderBy(desc(schema.drafts.sentAt))
    .limit(200);
  const opened = rows.filter((r) => (r.openCount ?? 0) > 0).length;
  const tracked = rows.filter((r) => r.tracked).length;
  const live = !!publicAppUrl() && (await trackingEnabled());

  return (
    <div className="mx-auto max-w-3xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-5">
      <PageHeader title="Sent" subtitle={tracked ? `${opened} of ${tracked} tracked mails opened` : "Mail you sent from this app, with read status"} />
      {!live && tracked === 0 && (
        <p className="mb-4 rounded-xl bg-warn-bg px-3 py-2 text-[0.8125rem] text-warn-fg">
          Read status starts once the app is live on mail.example.com (right now it runs only on this computer). You can switch it off in Settings.
        </p>
      )}
      {rows.length === 0 ? (
        <div className="card">
          <EmptyState icon={Send} title="Nothing sent yet">Replies and new mails you send from the app show up here.</EmptyState>
        </div>
      ) : (
        <ul className="card divide-y divide-line overflow-hidden">
          {rows.map((r) => {
            const href = r.messageId ? `/m/${r.messageId}` : r.sentCopyId ? `/m/${r.sentCopyId}` : null;
            const status = !r.tracked ? (
              <span className="chip bg-surface-2 text-faint">Not tracked</span>
            ) : r.openCount && r.lastOpenedAt ? (
              <span className="chip bg-ok-soft text-ok" title={`First opened ${r.firstOpenedAt?.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}`}>
                <Eye className="size-3" /> Opened{r.openCount > 1 ? ` ${r.openCount}×` : ""} · {ago(r.lastOpenedAt)}
                {r.lastClient === "apple" ? " (Apple Mail may auto-open)" : ""}
              </span>
            ) : (
              <span className="chip bg-surface-2 text-muted">
                <EyeOff className="size-3" /> Not opened yet
              </span>
            );
            const body = (
              <div className="flex items-start gap-3 px-3 py-3">
                <Avatar name={r.to?.replace(/<.*>/, "").replace(/"/g, "").trim()} email={r.to} size={34} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate text-[0.875rem] font-medium" title={r.to ?? ""}>{shortAddress(r.to)}</span>
                    <span className="ml-auto shrink-0 text-xs text-faint tabular-nums">{r.sentAt ? formatWhen(r.sentAt) : ""}</span>
                  </div>
                  <div className="truncate text-[0.8438rem]">{r.subject || "(no subject)"}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                    {status}
                    <span>from {r.account}</span>
                  </div>
                </div>
              </div>
            );
            return <li key={r.id}>{href ? <Link href={href} className="block transition hover:bg-surface-2">{body}</Link> : body}</li>;
          })}
        </ul>
      )}
    </div>
  );
}
