import { Suspense } from "react";
import { AlertTriangle } from "lucide-react";
import { and, count, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth/session";
import { dueFollowUpCount } from "@/lib/followups";
import { openTaskCount } from "@/lib/tasks";
import { featureOn } from "@/lib/features";
import { accountCounts, accountsNeedingReconnect, listLabels, navCounts } from "@/lib/inbox";
import { RegisterSW } from "@/components/RegisterSW";
import { AutoRefresh } from "@/components/AutoRefresh";
import { BottomBar, Sidebar, type NavData } from "@/components/AppNav";
import { UserMenu } from "@/components/UserMenu";
import { Toaster } from "@/components/actions/optimistic";
import { Shortcuts } from "@/components/Shortcuts";
import { BulkBar } from "@/components/actions/BulkBar";
import { CommandPalette } from "@/components/CommandPalette";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [broken, counts, accts, labels, [sched], followUps, taskCount, billingCount, billingOn, contactsOn, followupsOn] = await Promise.all([
    accountsNeedingReconnect(user),
    navCounts(user),
    accountCounts(user),
    listLabels(),
    db.select({ n: count() }).from(schema.drafts).where(and(eq(schema.drafts.status, "scheduled"), eq(schema.drafts.createdByUserId, user.id))),
    dueFollowUpCount(user),
    openTaskCount(user),
    // Billing badge: invoices the AI found, waiting for the owner
    user.role === "owner" ? db.select({ n: count() }).from(schema.invoices).where(eq(schema.invoices.status, "review")).then(([r]) => r?.n ?? 0) : Promise.resolve(0),
    featureOn("billing"),
    featureOn("contacts"),
    featureOn("followups"),
  ]);
  const nav: NavData = {
    role: user.role,
    importantCount: counts.importantUnread,
    companies: counts.companies,
    accounts: accts,
    labels,
    scheduledCount: sched?.n ?? 0,
    followUpCount: followUps,
    taskCount,
    billingCount,
    // sections whose background feature is off are left out of the menu (pages still open by URL / Ctrl+K)
    hide: [...(billingOn ? [] : ["/billing"]), ...(contactsOn ? [] : ["/contacts"]), ...(followupsOn ? [] : ["/followups"])],
  };

  return (
    <div className="flex min-h-dvh bg-surface md:bg-side-bg">
      <Suspense>
        <Sidebar data={nav} />
      </Suspense>

      <div className="min-w-0 flex-1 md:py-2 md:pr-2">
        <div className="relative min-h-dvh bg-surface md:min-h-[calc(100dvh-16px)] md:overflow-hidden md:rounded-2xl md:shadow-soft md:ring-1 md:ring-line/70">
          <div className="absolute top-3 right-4 z-30 hidden md:block">
            <UserMenu name={user.name} email={user.email} isOwner={user.role === "owner"} photo={user.photo} />
          </div>
          {broken.length > 0 && (
            <div className="flex items-start gap-2 bg-warn-bg px-4 pt-[calc(env(safe-area-inset-top,0px)+10px)] pb-2.5 text-sm text-warn-fg md:pt-2.5" role="status">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                Sign-in expired for{" "}
                {broken.map((a, i) => (
                  <span key={a.id}>
                    {i > 0 && ", "}
                    <a className="font-semibold underline" href={a.provider === "imap" ? `/accounts/imap?id=${a.id}` : a.provider === "zoho_mcp" ? `/api/zoho/connect?id=${a.id}` : `/api/google/connect?hint=${encodeURIComponent(a.email)}`}>
                      {a.email}
                    </a>
                  </span>
                ))}
                . Reconnect (or update the password) to keep mail coming in.
              </span>
            </div>
          )}
          {children}
        </div>
      </div>

      <Suspense>
        <BottomBar data={nav} />
      </Suspense>
      <AutoRefresh />
      <Toaster />
      <Suspense>
        <BulkBar />
      </Suspense>
      <Suspense>
        <Shortcuts />
      </Suspense>
      <CommandPalette nav={nav} />
      <RegisterSW />
    </div>
  );
}
