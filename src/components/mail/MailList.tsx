import Link from "next/link";
import { ChevronRight, Layers, MailCheck, Newspaper, Pin, Receipt, Search as SearchIcon, Zap } from "lucide-react";
import { MessageRow, type Row, type RowLabel } from "./MessageRow";
import { RowShell } from "../actions/optimistic";
import { UnsubscribeButton } from "../actions/SenderTools";
import { GroupActions } from "../actions/GroupActions";
import { EmptyState } from "../EmptyState";
import { Avatar } from "../Avatar";
import { dayBucket, formatWhen, inPriority } from "../labels";
import type { View } from "@/lib/inbox";
import { receiptsForThreads, type Receipt as ReadReceipt } from "@/lib/receipts";

type Ctx = { hrefFor: (id: string) => string; selectedId?: string; selectedThreadId?: string; labels: RowLabel[]; aiOn: boolean; split: boolean; receipts: Map<string, ReadReceipt> };

/** the open conversation: by message, or by thread (when another mail of the thread is open) */
const isOpen = (r: Row, ctx: Ctx) => r.id === ctx.selectedId || (!!ctx.selectedThreadId && r.threadId === ctx.selectedThreadId);
export type Bundles = { pinned: Row[]; newsletters: Row[]; billing: Row[] };

function Rows({ rows, ctx }: { rows: Row[]; ctx: Ctx }) {
  return (
    <ul className="space-y-px">
      {rows.map((r) => (
        <RowShell key={r.id} threadId={r.threadId} href={ctx.hrefFor(r.id)}>
          <MessageRow r={r} href={ctx.hrefFor(r.id)} selected={isOpen(r, ctx)} allLabels={ctx.labels} aiOn={ctx.aiOn} split={ctx.split} receipt={ctx.receipts.get(r.threadId)} />
        </RowShell>
      ))}
    </ul>
  );
}

function GroupTitle({ children, count }: { children: React.ReactNode; count?: number }) {
  return (
    <h2 className="sticky top-[env(safe-area-inset-top,0px)] z-10 flex items-center gap-2 bg-surface/95 px-3 py-2 backdrop-blur md:top-0">
      <span className="text-[0.8125rem] font-semibold text-muted">{children}</span>
      {count !== undefined && <span className="text-[0.6875rem] text-faint tabular-nums">{count}</span>}
    </h2>
  );
}

function byDay(rows: Row[]) {
  const order = ["Today", "Yesterday", "This week", "Earlier"];
  const map = new Map<string, Row[]>();
  for (const r of rows) map.set(dayBucket(r.receivedAt), [...(map.get(dayBucket(r.receivedAt)) ?? []), r]);
  return order.filter((k) => map.has(k)).map((k) => ({ title: k, rows: map.get(k)! }));
}

/** One row standing for many mails: avatar stack + sender chips, links to the full list. */
function BundleRow({ icon: Icon, title, rows, href, tone }: { icon: typeof Pin; title: string; rows: Row[]; href: string; tone: string }) {
  if (!rows.length) return null;
  const senders = new Map<string, { name: string; email: string | null; n: number; unread: boolean }>();
  for (const r of rows) {
    const k = r.fromEmail ?? r.fromName ?? r.id;
    const s = senders.get(k) ?? { name: r.fromName || r.fromEmail || "?", email: r.fromEmail, n: 0, unread: false };
    s.n++;
    s.unread ||= !r.isRead;
    senders.set(k, s);
  }
  const anyUnread = rows.some((r) => !r.isRead);
  return (
    <li data-row={`bundle:${title}`} data-href={href} data-bundle="">
      <Link href={href} className="group flex min-h-12 items-center gap-3 rounded-xl py-2 pr-3 pl-2 transition hover:bg-surface md:py-1">
        <span className={`size-1.5 shrink-0 rounded-full ${anyUnread ? "bg-accent" : ""}`} aria-hidden />
        <span className={`inline-flex size-8 shrink-0 items-center justify-center rounded-xl ${tone}`}>
          <Icon className="size-4" />
        </span>
        <span className={`w-28 shrink-0 text-[0.875rem] md:w-40 xl:w-48 ${anyUnread ? "font-semibold" : "text-muted"}`}>
          {title} <span className="text-xs font-normal text-faint">{rows.length}</span>
        </span>
        {/* names that don't fit wrap onto a hidden second line — never half a name */}
        <span className="flex h-6 min-w-0 flex-1 flex-wrap items-center gap-x-3 overflow-hidden text-[0.8125rem] whitespace-nowrap">
          {[...senders.values()].slice(0, 8).map((s) => (
            <span key={s.email ?? s.name} className="flex h-6 max-w-full shrink-0 items-center gap-1.5">
              {s.unread && <span className="size-1.5 rounded-full bg-accent" aria-hidden />}
              <Avatar name={s.name} email={s.email} size={18} />
              <span className={`max-w-40 truncate ${s.unread ? "font-medium" : "text-muted"}`}>{s.name}</span>
              {s.n > 1 && <span className="text-[0.6875rem] text-faint">{s.n}</span>}
            </span>
          ))}
        </span>
        <ChevronRight className="size-4 shrink-0 text-faint" />
      </Link>
    </li>
  );
}

function PriorityCard({ rows, ctx }: { rows: Row[]; ctx: Ctx }) {
  if (!rows.length) return null;
  const first = rows.slice(0, 3);
  const rest = rows.slice(3);
  return (
    <section aria-label="Priority" className="mx-1 mb-2 rounded-2xl bg-priority-bg p-1.5 md:mx-2">
      <h2 className="flex items-center gap-1.5 px-2.5 pt-1.5 pb-1 text-[0.8125rem] font-semibold text-priority-fg">
        <Zap className="size-3.5 fill-current" /> Priority
      </h2>
      <Rows rows={first} ctx={ctx} />
      {rest.length > 0 && (
        <details className="group/p">
          <summary data-row="priority-more" data-bundle="" data-kbd-self="" className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-xl px-3 text-[0.8125rem] font-medium text-priority-fg [&::-webkit-details-marker]:hidden">
            <span className="flex -space-x-1.5">
              {rest.slice(0, 3).map((r) => (
                <span key={r.id} className="rounded-full ring-2 ring-priority-bg">
                  <Avatar name={r.fromName} email={r.fromEmail} size={18} />
                </span>
              ))}
            </span>
            <span className="group-open/p:hidden">View all ({rows.length})</span>
            <span className="hidden group-open/p:inline">Show less</span>
          </summary>
          <Rows rows={rest} ctx={ctx} />
        </details>
      )}
    </section>
  );
}

/** Promotions: one collapsible bundle per sender when they sent more than one. */
function SenderBundles({ rows, ctx }: { rows: Row[]; ctx: Ctx }) {
  const bySender = new Map<string, Row[]>();
  for (const r of rows) bySender.set(r.fromEmail ?? r.fromName ?? r.id, [...(bySender.get(r.fromEmail ?? r.fromName ?? r.id) ?? []), r]);
  return (
    <ul className="space-y-px">
      {[...bySender.values()].map((list) =>
        list.length === 1 ? (
          <RowShell key={list[0].id} threadId={list[0].threadId} href={ctx.hrefFor(list[0].id)}>
            <MessageRow r={list[0]} href={ctx.hrefFor(list[0].id)} selected={isOpen(list[0], ctx)} allLabels={ctx.labels} aiOn={ctx.aiOn} split={ctx.split} receipt={ctx.receipts.get(list[0].threadId)} />
          </RowShell>
        ) : (
          <li key={list[0].fromEmail ?? list[0].id} className="group/g relative">
            <details className="group/b" open={list.some((r) => isOpen(r, ctx))}>
              <summary data-row={`sender:${list[0].fromEmail ?? list[0].id}`} data-bundle="" data-kbd-self="" className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-xl py-2 pr-3 pl-2 hover:bg-surface-2 md:py-0 [&::-webkit-details-marker]:hidden">
                <span className="size-1.5 shrink-0" aria-hidden />
                <Avatar name={list[0].fromName} email={list[0].fromEmail} size={28} />
                <span className="w-40 shrink-0 truncate text-[0.875rem] font-medium xl:w-48">{list[0].fromName || list[0].fromEmail}</span>
                <span className="chip bg-(--cat-quiet-bg) text-(--cat-quiet)">
                  <Layers className="size-3" /> {list.length}
                </span>
                <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-faint">{list[0].subject}</span>
                <span className="text-xs text-faint tabular-nums">{formatWhen(list[0].receivedAt)}</span>
                <ChevronRight className="size-4 shrink-0 text-faint transition group-open/b:rotate-90" />
              </summary>
              <div className="ml-6 border-l border-line pl-1">
                {list[0].fromEmail && (
                  <div className="flex flex-wrap gap-2 px-2 pt-1 pb-2">
                    <UnsubscribeButton messageId={list[0].id} sender={list[0].fromEmail} className="btn-ghost min-h-9 border border-line text-[0.8125rem]" />
                    {/* phones have no hover toolbar: the group's Label and Delete live here */}
                    <span className="contents md:hidden">
                      <GroupActions threads={list} labels={ctx.labels} name={list[0].fromName || list[0].fromEmail} buttonClass="btn-ghost min-h-9 min-w-9 justify-center border border-line" />
                    </span>
                  </div>
                )}
                <Rows rows={list} ctx={ctx} />
              </div>
            </details>
            {/* hover toolbar for the whole group (wide screens); outside <summary> so a click never opens / closes it */}
            <div className="absolute top-1.5 right-9 hidden opacity-0 transition group-hover/g:opacity-100 group-focus-within/g:opacity-100 md:block">
              <div className="flex items-center gap-0.5 rounded-xl border border-line bg-surface p-0.5 shadow-soft">
                <GroupActions
                  threads={list}
                  labels={ctx.labels}
                  name={list[0].fromName || list[0].fromEmail || "this sender"}
                  buttonClass="inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg"
                />
              </div>
            </div>
          </li>
        ),
      )}
    </ul>
  );
}

export async function MailList({
  rows,
  view,
  hrefFor,
  selectedId,
  selectedThreadId,
  split = false,
  flat,
  emptyText,
  labels,
  aiOn = true,
  bundles,
}: {
  rows: Row[];
  view: View;
  hrefFor: (id: string) => string;
  selectedId?: string;
  selectedThreadId?: string;
  split?: boolean;
  flat?: boolean;
  emptyText?: string;
  labels: RowLabel[];
  aiOn?: boolean;
  bundles?: Bundles;
}) {
  // read status of our newest tracked mail per conversation; left out once they wrote back (the row then shows their mail)
  const receipts = new Map<string, ReadReceipt>();
  const answered = new Set<string>();
  for (const x of await receiptsForThreads(rows.map((r) => r.threadId))) {
    if (receipts.has(x.threadId) || answered.has(x.threadId)) continue;
    if (x.replied) answered.add(x.threadId);
    else receipts.set(x.threadId, x);
  }
  const ctx: Ctx = { hrefFor, selectedId, selectedThreadId, labels, aiOn, split, receipts };
  // a real boolean: `0 && …` in JSX would print a stray "0"
  const hasBundles = !!bundles && (bundles.pinned.length > 0 || bundles.newsletters.length > 0 || bundles.billing.length > 0);
  if (rows.length === 0 && !hasBundles) {
    return flat ? (
      <EmptyState icon={SearchIcon} title="No matches">{emptyText ?? "Try other words."}</EmptyState>
    ) : (
      <EmptyState icon={MailCheck} title="All caught up">{emptyText ?? "Nothing waiting here."}</EmptyState>
    );
  }
  if (flat) return <Rows rows={rows} ctx={ctx} />;
  if (view === "hidden") return <SenderBundles rows={rows} ctx={ctx} />;

  // Priority = real work still waiting (see inPriority: Done, replied and stale mail drop out)
  const priority = view === "important" ? rows.filter((r) => inPriority(r)) : [];
  const pIds = new Set(priority.map((r) => r.id));
  const rest = rows.filter((r) => !pIds.has(r.id));
  const days = byDay(rest);

  return (
    <div className="space-y-1">
      <PriorityCard rows={priority} ctx={ctx} />
      {hasBundles && bundles && (
        <ul aria-label="Bundles" className="mx-1 mb-2 space-y-px rounded-2xl border border-line bg-surface-2/50 p-1 md:mx-2">
          <BundleRow icon={Pin} title="Pinned" rows={bundles.pinned} href="/?view=pinned" tone="bg-accent-soft text-accent" />
          <BundleRow icon={Receipt} title="Billing" rows={bundles.billing} href="/?view=all&category=vendor_billing" tone="bg-(--cat-billing-bg) text-(--cat-billing)" />
          <BundleRow icon={Newspaper} title="Newsletters" rows={bundles.newsletters} href="/?view=hidden" tone="bg-priority-bg text-priority-fg" />
        </ul>
      )}
      {days.map((d) => (
        <section key={d.title} aria-label={d.title}>
          <GroupTitle count={d.rows.length}>{d.title}</GroupTitle>
          <Rows rows={d.rows} ctx={ctx} />
        </section>
      ))}
    </div>
  );
}
