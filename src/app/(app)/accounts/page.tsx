import Link from "next/link";
import { sql } from "drizzle-orm";
import { CheckCircle2, TriangleAlert } from "lucide-react";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { PageHeader } from "@/components/PageHeader";
import { AccountsList } from "@/components/accounts/AccountsList";
import { AddAccountMenu } from "@/components/accounts/AddAccountMenu";
import { unreadCounts } from "@/lib/inbox";

export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  const user = await requireOwner();
  const sp = await searchParams;
  const [rows, comps, counts] = await Promise.all([
    db
      .select({
        id: schema.accounts.id,
        email: schema.accounts.email,
        nickname: schema.accounts.nickname,
        provider: schema.accounts.provider,
        imapHost: sql<string | null>`${schema.accounts.imap}->>'imapHost'`,
        companyId: schema.accounts.companyId,
        alsoCompanyIds: schema.accounts.alsoCompanyIds,
        status: schema.accounts.status,
        lastError: schema.accounts.lastError,
        lastSyncedAt: schema.accounts.lastSyncedAt,
        backfillDoneAt: schema.accounts.backfillDoneAt,
        watchExpiry: schema.accounts.watchExpiry,
        notify: schema.accounts.notify,
        total: sql<number>`(select count(*)::int from messages m where m.account_id = "accounts"."id")`,
      })
      .from(schema.accounts)
      .orderBy(schema.accounts.sortOrder, schema.accounts.email),
    db.select({ id: schema.companies.id, name: schema.companies.name, kind: schema.companies.kind }).from(schema.companies).orderBy(schema.companies.name),
    unreadCounts(user),
  ]);
  // same count as the sidebar: unread conversations in the Inbox
  const unread = new Map(counts.map((c) => [c.accountId, c.n]));
  const accts = rows.map((a) => ({ ...a, unread: unread.get(a.id) ?? 0 }));
  const attention = accts.filter((a) => a.status !== "ok").length;

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Accounts"
        subtitle={`${accts.length} ${accts.length === 1 ? "inbox" : "inboxes"} connected${attention ? ` · ${attention} need${attention === 1 ? "s" : ""} attention` : ""}`}
        action={<AddAccountMenu />}
      />

      {typeof sp.connected === "string" && (
        <p className="mb-4 flex items-start gap-2 rounded-2xl bg-ok-soft px-4 py-3 text-sm text-ok">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
          <span>
            Connected <b>{sp.connected}</b>. The last 30 days are loading in the background — mail shows up in the inbox as it arrives.
          </span>
        </p>
      )}
      {typeof sp.error === "string" && (
        <p className="mb-4 flex items-start gap-2 rounded-2xl bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          {sp.error}
        </p>
      )}

      <AccountsList
        companies={comps}
        accounts={accts.map((a) => ({
          ...a,
          lastSyncedAt: a.lastSyncedAt?.toISOString() ?? null,
          backfillDoneAt: a.backfillDoneAt?.toISOString() ?? null,
          watchExpiry: a.watchExpiry?.toISOString() ?? null,
          notify: a.notify,
        }))}
      />
      <p className="mt-6 text-xs text-faint">
        Turn notifications on for this phone or computer in <Link href="/settings?tab=notifications" className="underline">Settings</Link>, then open an inbox above to choose which of its mail notifies you (important only, all new mail, or off). Gmail inboxes get new mail instantly once the app is online; other inboxes are checked every 2 minutes.
      </p>
    </div>
  );
}
