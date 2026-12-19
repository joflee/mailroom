import Link from "next/link";
import { Trash2, BellRing, AlarmClock, AtSign, BookOpenCheck, Bot, Building2, Search, Send, ChevronRight, Clock3, LogOut, Settings, Tag , Users , ListTodo, ReceiptText } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { featureOn } from "@/lib/features";
import { accountCounts, listLabels, navCounts } from "@/lib/inbox";
import { labelDot } from "@/components/labelColors";
import { PageHeader } from "@/components/PageHeader";
import { avatarColors } from "@/components/labels";
import { EnablePush } from "@/components/EnablePush";
import { ThemeSwitch } from "@/components/ThemeSwitch";

/** Mobile "More" tab: companies, settings and log out (the sidebar holds these on bigger screens). */
export default async function MorePage() {
  const user = await requireUser();
  const [{ companies }, labels, accounts, billingOn, contactsOn, followupsOn] = await Promise.all([navCounts(user), listLabels(), accountCounts(user), featureOn("billing"), featureOn("contacts"), featureOn("followups")]);
  const hide = new Set([...(billingOn ? [] : ["/billing"]), ...(contactsOn ? [] : ["/contacts"]), ...(followupsOn ? [] : ["/followups"])]);
  const rowCls = "flex min-h-12 items-center gap-3 px-4 py-2.5 text-[0.9375rem] transition hover:bg-surface-2";

  return (
    <div className="mx-auto max-w-3xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-5">
      <PageHeader title="More" />
      <section className="mb-6">
        <h2 className="section-title mb-2 px-1">Mailboxes</h2>
        <ul className="card divide-y divide-line overflow-hidden">
          {(
            [
              ["/tasks", "Tasks · things to do from mail", ListTodo],
              ...(user.role === "owner" ? ([["/billing", "Billing · invoices & bank", ReceiptText]] as const) : []),
              ["/contacts", "Contacts · clients & vendors", Users],
              ["/followups", "Follow-ups · no reply yet", BellRing],
              ["/sent", "Sent · read status", Send],
              ["/search", "Smart search", Search],
              ["/learned", "What I learned", BookOpenCheck],
              ["/cleanup", "Clean up · delete & unsubscribe in bulk", Trash2],
              ["/?view=hidden", "Promotions", Tag],
              ["/?view=snoozed", "Snoozed", AlarmClock],
              ["/scheduled", "Scheduled", Clock3],
              ["/agents", "Connect other AI apps", Bot],
            ] as const
          ).filter(([href]) => !hide.has(href)).map(([href, label, Icon]) => (
            <li key={href}>
              <Link href={href} className={rowCls}>
                <Icon className="size-5 text-muted" />
                <span className="flex-1">{label}</span>
                <ChevronRight className="size-4 text-faint" />
              </Link>
            </li>
          ))}
        </ul>
      </section>
      {companies.length > 0 && (
        <section className="mb-6">
          <h2 className="section-title mb-2 px-1">Companies</h2>
          <ul className="card divide-y divide-line overflow-hidden">
            {companies.map((c) => (
              <li key={c.id}>
                <Link href={`/?view=all&company=${c.id}`} className={rowCls}>
                  <span className="size-2.5 rounded-full" style={{ background: avatarColors(c.name).fg }} />
                  <span className="flex-1 truncate">{c.name}</span>
                  {c.unread > 0 && (
                    <span className="text-sm text-muted tabular-nums">
                      {c.unread}
                      <span className="sr-only"> unread</span>
                    </span>
                  )}
                  <ChevronRight className="size-4 text-faint" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {accounts.length > 1 && (
        <section className="mb-6">
          <h2 className="section-title mb-2 px-1">Inboxes</h2>
          <ul className="card divide-y divide-line overflow-hidden">
            {accounts.map((a) => (
              <li key={a.id}>
                <Link href={`/?view=all&account=${a.id}`} className={rowCls}>
                  <AtSign className="size-5 text-muted" />
                  <span className="min-w-0 flex-1 truncate">{a.nickname || a.email}</span>
                  {a.unread > 0 && <span className="text-sm text-muted tabular-nums">{a.unread}</span>}
                  <ChevronRight className="size-4 text-faint" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {labels.length > 0 && (
        <section className="mb-6">
          <h2 className="section-title mb-2 px-1">Labels</h2>
          <ul className="card divide-y divide-line overflow-hidden">
            {labels.map((l) => (
              <li key={l.id}>
                <Link href={`/?view=all&label=${l.id}`} className={rowCls}>
                  <span className="size-2.5 rounded-full" style={{ background: labelDot(l.color) }} />
                  <span className="flex-1 truncate">{l.name}</span>
                  <ChevronRight className="size-4 text-faint" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="mb-6">
        <h2 className="section-title mb-2 px-1">Notifications</h2>
        <div className="card space-y-2 p-4">
          <p className="text-sm text-muted">Get an alert on this device for new mail. Which inboxes notify you is chosen on the Accounts page.</p>
          <EnablePush publicKey={process.env.VAPID_PUBLIC_KEY ?? ""} />
        </div>
      </section>
      <section className="mb-6">
        <h2 className="section-title mb-2 px-1">Look</h2>
        <div className="card p-4">
          <ThemeSwitch />
        </div>
      </section>
      <section>
        <h2 className="section-title mb-2 px-1">Settings</h2>
        <ul className="card divide-y divide-line overflow-hidden">
          {user.role === "owner" && (
            <>
              <li>
                <Link href="/accounts" className={rowCls}>
                  <AtSign className="size-5 text-muted" />
                  <span className="flex-1">Accounts</span>
                  <ChevronRight className="size-4 text-faint" />
                </Link>
              </li>
              <li>
                <Link href="/companies" className={rowCls}>
                  <Building2 className="size-5 text-muted" />
                  <span className="flex-1">Companies & Personal</span>
                  <ChevronRight className="size-4 text-faint" />
                </Link>
              </li>
              <li>
                <Link href="/settings" className={rowCls}>
                  <Settings className="size-5 text-muted" />
                  <span className="flex-1">Settings</span>
                  <ChevronRight className="size-4 text-faint" />
                </Link>
              </li>
            </>
          )}
          <li>
            <form action="/api/auth/logout" method="post">
              <button className={`${rowCls} w-full text-left text-danger`}>
                <LogOut className="size-5" />
                <span className="flex-1">Log out</span>
              </button>
            </form>
          </li>
        </ul>
      </section>
    </div>
  );
}
