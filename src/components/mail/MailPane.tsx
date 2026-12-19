import Link from "next/link";
import { PenLine, Search, SlidersHorizontal, X, AtSign } from "lucide-react";
import type { SessionUser } from "@/lib/auth/session";
import { BROWSABLE_FOLDER_KINDS, CATEGORIES, PAGE_SIZE, filterOptions, listInbox, listLabels, summaryBar, type View } from "@/lib/inbox";
import { STATUSES, filterQuery, parseFilters } from "@/lib/filters";
import { CATEGORY_LABEL, CATEGORY_PLURAL, avatarColors, daysAgo } from "../labels";
import { labelDot } from "../labelColors";
import { AutoSubmitSelect } from "../AutoSubmitSelect";
import { EmptyState } from "../EmptyState";
import { MailList, type Bundles } from "./MailList";
import { aiEnabled } from "@/lib/settings";

const VIEW_TITLE: Record<View, [string, string]> = {
  important: ["Inbox", "Smart inbox · leads, orders, inquiries and urgent mail"],
  all: ["All mail", "Every conversation from every inbox and folder"],
  hidden: ["Promotions", "Newsletters, offers and spam, bundled by sender"],
  pinned: ["Pinned", "Conversations you pinned"],
  snoozed: ["Snoozed", "They come back to the inbox at the time you picked"],
};

/** The list column: header, summary, filters and the grouped list. `split`: shown as the left column of the split view (lg+). */
export async function MailPane({
  user,
  searchParams,
  split = false,
  selectedThreadId,
}: {
  user: SessionUser;
  searchParams: Record<string, string | string[] | undefined>;
  split?: boolean;
  selectedThreadId?: string;
}) {
  const f = parseFilters(searchParams);
  const plainInbox = f.view === "important" && !f.accountId && !f.companyId && !f.labelId && !f.category && !f.status && !f.olderThan;
  // everything in one round (no second wave for the bundles)
  const [rows, summary, opts, labels, pinned, newsletters, billing, aiOn] = await Promise.all([
    listInbox(user, f),
    f.view === "important" ? summaryBar(user) : Promise.resolve([]),
    filterOptions(user),
    listLabels(),
    plainInbox ? listInbox(user, { view: "pinned", limit: 30 }) : null,
    plainInbox ? listInbox(user, { view: "hidden", limit: 40, after: daysAgo(7) }) : null,
    plainInbox ? listInbox(user, { view: "all", category: "vendor_billing", limit: 30, after: daysAgo(14) }) : null,
    aiEnabled(),
  ]);
  const bundles: Bundles | undefined = plainInbox && pinned && newsletters && billing ? { pinned, newsletters, billing } : undefined;

  const company = opts.companies.find((c) => c.id === f.companyId);
  const account = opts.accounts.find((a) => a.id === f.accountId);
  const label = labels.find((l) => l.id === f.labelId);
  // Zoho folders of the selected inbox (Inbox, Notification, Newsletter, own folders, Archive)
  const folders = (account?.folders ?? []).filter((x) => (BROWSABLE_FOLDER_KINDS as readonly string[]).includes(x.kind));
  const folder = f.folder ? folders.find((x) => x.id === f.folder) : undefined;
  const [viewTitle, viewHint] = VIEW_TITLE[f.view];
  const title = folder?.name ?? label?.name ?? company?.name ?? (account ? account.nickname || account.email : undefined) ?? viewTitle;
  const shownCount = rows.length >= PAGE_SIZE ? `${PAGE_SIZE}+` : String(rows.length);
  // paging — "Older" continues from the last mail on this page, "Newest" goes back to the top
  const last = rows.at(-1);
  const olderHref = rows.length >= PAGE_SIZE && last ? `/${filterQuery(f, { older: new Date(last.receivedAt.getTime()).toISOString() })}` : null;
  const newestHref = f.olderThan ? `/${filterQuery(f, { older: undefined })}` : null;
  const hint = folder
    ? `${account!.nickname || account!.email} · ${shownCount} ${rows.length === 1 ? "conversation" : "conversations"}`
    : label || company || account ? [account?.nickname ? account.email : null, viewTitle, `${shownCount} ${rows.length === 1 ? "conversation" : "conversations"}`].filter(Boolean).join(" · ") : viewHint;
  // same rule as the sidebar badges: unread (the Snoozed view shows no "new" count)
  const unread = f.view === "snoozed" ? 0 : rows.filter((r) => !r.isRead).length;
  const activeFilters = [f.category, f.status].filter(Boolean).length;
  const hrefFor = (id: string) => `/m/${id}${filterQuery(f)}`;
  const clearHref = `/${filterQuery({ ...f, companyId: undefined, accountId: undefined, labelId: undefined, folder: undefined, olderThan: undefined })}`;
  const folderHref = (id?: string) => `/${filterQuery({ view: "all", accountId: account!.id, folder: id })}`;

  return (
    <div className={`relative flex min-h-dvh flex-col md:min-h-[calc(100dvh-16px)] ${split ? "lg:min-h-full" : ""}`}>
      {/* the account menu floats top-right of the page; in the split view it sits over the mail, not the list */}
      <header className={`flex items-start gap-1 px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-2 md:px-5 md:pt-3 md:pr-16 ${split ? "lg:pr-3" : ""}`}>
        <div className="min-w-0 flex-1 md:pt-0.5">
          <h1 className="flex items-center gap-2 truncate text-[1.375rem] leading-tight font-bold tracking-tight md:text-[1.25rem]">
            {label && <span className="size-3 shrink-0 rounded-full" style={{ background: labelDot(label.color) }} />}
            {company && <span className="size-3 shrink-0 rounded-full" style={{ background: avatarColors(company.name).fg }} />}
            <span className="truncate">{title}</span>
            {unread > 0 && <span className="text-sm font-medium text-accent tabular-nums">{unread} new</span>}
          </h1>
          <p className="truncate text-[0.8125rem] text-muted">{hint}</p>
        </div>
        {(company || account || label) && (
          <Link href={clearHref} className="icon-btn" aria-label="Clear filter" title="Clear filter">
            <X className="size-4" />
          </Link>
        )}
        {/* phone only: on desktop Smart search lives in the sidebar (and the / key) */}
        <Link href="/search" className="icon-btn md:hidden" aria-label="Search" title="Search (/)">
          <Search className="size-[18px]" />
        </Link>
        <details className="group relative">
          <summary className="icon-btn relative cursor-pointer list-none [&::-webkit-details-marker]:hidden" aria-label="Filters" title="Filters">
            <SlidersHorizontal className="size-[18px]" />
            {activeFilters > 0 && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-accent" />}
          </summary>
          <form method="get" className="menu absolute right-0 z-30 mt-1 grid w-64 gap-2 p-3">
            <input type="hidden" name="view" value={f.view} />
            {f.companyId && <input type="hidden" name="company" value={f.companyId} />}
            {f.accountId && <input type="hidden" name="account" value={f.accountId} />}
            {f.labelId && <input type="hidden" name="label" value={f.labelId} />}
            {f.folder && <input type="hidden" name="folder" value={f.folder} />}
            <AutoSubmitSelect
              name="category"
              defaultValue={f.category ?? ""}
              aria-label="Category"
              options={[{ value: "", label: "All categories" }, ...CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))]}
            />
            <AutoSubmitSelect
              name="status"
              defaultValue={f.status ?? ""}
              aria-label="Status"
              options={[{ value: "", label: "Any status" }, ...STATUSES.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }))]}
            />
            {activeFilters > 0 && (
              <Link href={`/${filterQuery({ ...f, category: undefined, status: undefined, olderThan: undefined })}`} className="btn-ghost min-h-9 text-[0.8125rem]">
                Clear filters
              </Link>
            )}
          </form>
        </details>
      </header>

      {account && folders.length > 0 && (
        <nav aria-label="Folders" className="-mt-0.5 flex snap-x scroll-px-4 gap-1.5 overflow-x-auto px-4 pb-2 md:scroll-px-5 md:px-5 [&::-webkit-scrollbar]:hidden">
          {[{ id: undefined, name: "All mail", unread: 0 }, ...folders].map((x) => {
            const active = (f.folder ?? undefined) === x.id;
            return (
              <Link
                key={x.id ?? "all"}
                href={folderHref(x.id)}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-8 shrink-0 snap-start items-center rounded-full border px-3 text-[0.7812rem] transition ${active ? "border-accent bg-accent-soft font-medium text-accent" : "border-line text-muted hover:bg-surface-2 hover:text-fg"}`}
              >
                {x.name}
              </Link>
            );
          })}
        </nav>
      )}

      {(company || account || label) && (
        <form action="/search" method="get" role="search" className="px-4 pb-2 md:px-5">
          {/* searches only this inbox / company / label; Smart search can widen it again */}
          {account && <input type="hidden" name="in" value={`a:${account.id}`} />}
          {company && <input type="hidden" name="in" value={`c:${company.id}`} />}
          {label && <input type="hidden" name="in" value={`l:${label.id}`} />}
          <label className="relative block">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <input
              name="q"
              type="search"
              enterKeyHint="search"
              aria-label={`Search in ${title}`}
              placeholder={`Search in ${title}…`}
              className="input h-10 rounded-xl pl-9 text-[0.875rem]"
            />
          </label>
        </form>
      )}

      {summary.length > 0 && (
        <div className="-mt-1 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 pb-2 md:scroll-px-5 md:px-5 [&::-webkit-scrollbar]:hidden">
          {summary.map((s) => (
            <Link
              key={s.companyId ?? s.company}
              href={s.companyId ? `/?view=all&company=${s.companyId}` : "/"}
              className="flex min-h-9 shrink-0 snap-start items-center gap-2 rounded-full border border-line px-3 py-1 text-[0.7812rem] transition hover:bg-surface-2"
            >
              <span className="size-2 rounded-full" style={{ background: avatarColors(s.company).fg }} />
              <span className="font-medium">{s.company}</span>
              <span className="text-muted">
                {s.items
                  .map((it) => {
                    const [one, many] = CATEGORY_PLURAL[it.category] ?? [it.category, it.category];
                    return `${it.n} ${it.n === 1 ? one : many}`;
                  })
                  .join(" · ")}
              </span>
            </Link>
          ))}
        </div>
      )}

      <div className="flex-1 px-1 pb-24 md:px-3">
        {opts.accounts.length === 0 ? (
          <EmptyState icon={AtSign} title="No inbox connected">
            <Link href="/accounts" className="font-medium text-accent">Connect a Google account</Link> to see your mail here.
          </EmptyState>
        ) : (
          <MailList
            rows={rows}
            view={f.view}
            hrefFor={hrefFor}
            split={split}
            selectedThreadId={selectedThreadId}
            labels={labels}
            bundles={bundles}
            aiOn={aiOn}
            emptyText={company && !opts.accounts.length ? undefined : company ? "No mail here yet. If this company has no inbox, link one on the Accounts page." : undefined}
          />
        )}
        {(olderHref || newestHref) && (
          <nav aria-label="More mail" className="flex items-center justify-between gap-2 px-3 pt-3">
            {newestHref ? (
              <Link href={newestHref} className="btn-ghost text-[0.8125rem]">
                ← Newest
              </Link>
            ) : (
              <span />
            )}
            {olderHref && (
              <Link href={olderHref} className="btn-ghost text-[0.8125rem]">
                Older →
              </Link>
            )}
          </nav>
        )}
      </div>

      {/* compose button (phones) */}
      <Link
        href={f.accountId ? `/compose?from=${f.accountId}` : "/compose"}
        aria-label="Compose"
        className="fixed right-4 bottom-[calc(env(safe-area-inset-bottom,0px)+92px)] z-20 inline-flex size-14 items-center justify-center rounded-full bg-accent-fill text-accent-fg shadow-[var(--glass-shadow)] active:scale-95 md:hidden"
      >
        <PenLine className="size-6" />
      </Link>

    </div>
  );
}
