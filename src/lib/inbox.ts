import { and, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { cache } from "react";
import { db, schema } from "@/db";
import { visibleAccounts, type Viewer } from "@/lib/access";

const { messages, accounts, companies, classifications, threadStatus } = schema;

export const CATEGORIES = ["lead", "order", "inquiry", "support", "vendor_billing", "personal", "promotion", "spam", "other"] as const;
export type Category = (typeof CATEGORIES)[number];
export const VIEWS = ["important", "all", "hidden", "pinned", "snoozed"] as const;
export type View = (typeof VIEWS)[number];

const IMPORTANT_CATS: Category[] = ["lead", "order", "inquiry", "support"];
const HIDDEN_CATS: Category[] = ["promotion", "spam"];

export type InboxFilters = {
  view: View;
  accountId?: string;
  companyId?: string;
  category?: Category;
  status?: "new" | "assigned" | "replied";
  q?: string;
  labelId?: string;
  /** provider folder (Zoho) inside `accountId`: lists everything in that folder, whatever the AI sorting */
  folder?: string;
  // smart search
  from?: string;
  after?: Date;
  before?: Date;
  hasAttachment?: boolean;
  unreadOnly?: boolean;
  keywords?: string[];
  limit?: number;
  /** list paging — only mail received before this moment ("Older" link at the bottom of a list) */
  olderThan?: Date;
  /** Clean up — every conversation with mail from this exact address or domain (their newest mail in each) */
  sender?: { by: "sender" | "domain"; key: string };
};

/** conversations per list page ("Older" pages further back) */
export const PAGE_SIZE = 150;

const notSnoozed = sql`(${threadStatus.snoozedUntil} is null or ${threadStatus.snoozedUntil} <= now())`;

/** Binned or deleted in Gmail: never listed. */
const notBinned = sql`not (${messages.labels} && array['TRASH','SPAM','DELETED']::text[])`;

/** Not muted and not sorted as promotion / spam (the Inbox and the unread badges). */
const notHidden = and(eq(messages.hidden, false), or(isNull(classifications.category), sql`${classifications.category} not in ('promotion','spam')`));

function viewFilter(view: View): SQL | undefined {
  const isHidden = or(eq(messages.hidden, true), inArray(classifications.category, HIDDEN_CATS));
  if (view === "pinned") return eq(threadStatus.pinned, true);
  if (view === "snoozed") return sql`${threadStatus.snoozedUntil} > now()`;
  if (view === "hidden") return and(isHidden, notSnoozed, eq(messages.blocked, false));
  // All mail = every conversation, promotions / spam-sorted / muted / snoozed included (only Trash, Spam and
  // "Never show" senders stay out)
  if (view === "all") return eq(messages.blocked, false);
  // important: business categories, anything urgent/today, and anything not sorted yet (so nothing is missed)
  return and(
    notHidden,
    notSnoozed,
    or(
      isNull(classifications.category),
      inArray(classifications.category, IMPORTANT_CATS),
      inArray(classifications.priority, ["urgent", "today"]),
    ),
  );
}

function searchFilter(q: string) {
  const like = `%${q.replace(/[%_\\]/g, (c) => "\\" + c)}%`;
  return or(
    ilike(messages.subject, like),
    ilike(messages.fromName, like),
    ilike(messages.fromEmail, like),
    ilike(messages.snippet, like),
    ilike(classifications.summaryOneLine, like),
  );
}

/** Newest incoming message of each thread — the list shows conversations, not single mails. */
const latestPerThread = sql`${messages.id} in (select t.last_incoming_id from threads t where t.last_incoming_id is not null)`;

/** Their newest mail in each conversation, so a thread where someone else wrote last still shows. */
function senderLatest(s: NonNullable<InboxFilters["sender"]>) {
  const key = s.key.toLowerCase();
  const match = s.by === "sender" ? sql`lower(m2.from_email) = ${key}` : sql`split_part(lower(m2.from_email), '@', 2) = ${key}`;
  return sql`${messages.id} in (select distinct on (m2.thread_id) m2.id from messages m2 where ${match} and not m2.is_outgoing order by m2.thread_id, m2.received_at desc)`;
}

export async function listInbox(viewer: Viewer, f: InboxFilters) {
  const where = and(
    visibleAccounts(viewer),
    eq(messages.isOutgoing, false),
    f.sender ? senderLatest(f.sender) : latestPerThread,
    notBinned,
    // a provider folder shows all of its mail (Zoho's Newsletter folder is mostly "promotions" to the AI)
    f.folder && f.accountId ? and(eq(messages.folder, f.folder), eq(messages.blocked, false)) : viewFilter(f.view),
    f.labelId ? sql`exists (select 1 from thread_labels tl where tl.thread_id = ${messages.threadId} and tl.label_id = ${f.labelId})` : undefined,
    f.from ? or(ilike(messages.fromEmail, `%${f.from.replace(/[%_\\]/g, "")}%`), ilike(messages.fromName, `%${f.from.replace(/[%_\\]/g, "")}%`)) : undefined,
    f.after ? gte(messages.receivedAt, f.after) : undefined,
    f.before ? lte(messages.receivedAt, f.before) : undefined,
    f.olderThan ? lt(messages.receivedAt, f.olderThan) : undefined,
    f.hasAttachment ? eq(messages.hasAttachments, true) : undefined,
    f.unreadOnly ? eq(messages.isRead, false) : undefined,
    ...(f.keywords ?? []).filter(Boolean).slice(0, 6).map((k) => searchFilter(k)),
    f.accountId ? eq(messages.accountId, f.accountId) : undefined,
    f.companyId ? eq(accounts.companyId, f.companyId) : undefined,
    f.category ? eq(classifications.category, f.category) : undefined,
    f.status ? eq(threadStatus.status, f.status) : undefined,
    f.q ? searchFilter(f.q) : undefined,
  );

  return db
    .select({
      id: messages.id,
      fromName: messages.fromName,
      fromEmail: messages.fromEmail,
      subject: messages.subject,
      snippet: messages.snippet,
      receivedAt: messages.receivedAt,
      isRead: messages.isRead,
      hasAttachments: messages.hasAttachments,
      accountEmail: accounts.email,
      isPersonal: accounts.isPersonal,
      companyName: companies.name,
      companyId: companies.id,
      category: classifications.category,
      priority: classifications.priority,
      summary: classifications.summaryOneLine,
      status: threadStatus.status,
      threadId: messages.threadId,
      pinned: sql<boolean>`coalesce(${threadStatus.pinned}, false)`,
      snoozedUntil: threadStatus.snoozedUntil,
      threadCount: sql<number>`(select t.message_count from threads t where t.id = "messages"."thread_id")`,
      labels: sql<{ id: string; name: string; color: string }[]>`coalesce((select json_agg(json_build_object('id', l.id, 'name', l.name, 'color', l.color) order by l.name) from thread_labels tl join labels l on l.id = tl.label_id where tl.thread_id = ${messages.threadId}), '[]'::json)`,
    })
    .from(messages)
    .innerJoin(accounts, eq(accounts.id, messages.accountId))
    .leftJoin(companies, eq(companies.id, accounts.companyId))
    .leftJoin(classifications, eq(classifications.messageId, messages.id))
    .leftJoin(threadStatus, eq(threadStatus.threadId, messages.threadId))
    .where(where)
    .orderBy(desc(sql`greatest(${messages.receivedAt}, coalesce(${threadStatus.snoozedUntil}, ${messages.receivedAt}))`))
    .limit(f.limit ?? PAGE_SIZE);
}

/** Cached per request (layout, list and mail page all ask). */
export const listLabels = cache(async () => db.select().from(schema.labels).orderBy(schema.labels.name));

/**
 * Unread conversations per account and company (All mail) plus the Inbox total. One query for
 * every count on screen (sidebar, headers, Accounts page), so the numbers always agree.
 */
export const unreadCounts = cache(async (viewer: Viewer) => {
  // n = unread, not-done mail in "All mail" (what an inbox / company link opens); imp = of those, the Inbox ones
  return db
    .select({
      accountId: messages.accountId,
      companyId: accounts.companyId,
      n: sql<number>`count(*)::int`,
      imp: sql<number>`(count(*) filter (where (${classifications.category} is null or ${classifications.category} in ('lead','order','inquiry','support') or ${classifications.priority} in ('urgent','today'))))::int`,
    })
    .from(messages)
    .innerJoin(accounts, eq(accounts.id, messages.accountId))
    .leftJoin(classifications, eq(classifications.messageId, messages.id))
    .leftJoin(threadStatus, eq(threadStatus.threadId, messages.threadId))
    .where(and(visibleAccounts(viewer), eq(messages.isOutgoing, false), eq(messages.isRead, false), latestPerThread, notBinned, notHidden, notSnoozed))
    .groupBy(messages.accountId, accounts.companyId);
});

/** Folders shown for an inbox (Zoho): Inbox-type ones (Inbox, Notification, Newsletter), own folders, Archive. */
export const BROWSABLE_FOLDER_KINDS = ["inbox", "custom", "archive"] as const;

/** Accounts with unread counts, for the sidebar (nested under Inbox), plus their folders with unread counts. */
export async function accountCounts(viewer: Viewer) {
  const [list, counts, folderCounts] = await Promise.all([
    db
      .select({ id: accounts.id, email: accounts.email, nickname: accounts.nickname, status: accounts.status, folders: accounts.folders })
      .from(accounts)
      .where(visibleAccounts(viewer))
      .orderBy(accounts.sortOrder, accounts.email),
    unreadCounts(viewer),
    // same rules as a folder list: unread conversations in that folder, AI sorting ignored
    db
      .select({ accountId: messages.accountId, folder: messages.folder, n: sql<number>`count(*)::int` })
      .from(messages)
      .innerJoin(accounts, eq(accounts.id, messages.accountId))
      .where(and(visibleAccounts(viewer), sql`${messages.folder} is not null`, eq(messages.isOutgoing, false), eq(messages.isRead, false), eq(messages.blocked, false), latestPerThread, notBinned))
      .groupBy(messages.accountId, messages.folder),
  ]);
  const by = new Map(counts.map((c) => [c.accountId, c.n]));
  const byFolder = new Map(folderCounts.map((c) => [`${c.accountId}:${c.folder}`, c.n]));
  return list.map(({ folders, ...a }) => ({
    ...a,
    unread: by.get(a.id) ?? 0,
    folders: (folders ?? [])
      .filter((f) => (BROWSABLE_FOLDER_KINDS as readonly string[]).includes(f.kind))
      .map((f) => ({ id: f.id, name: f.name, kind: f.kind, unread: byFolder.get(`${a.id}:${f.id}`) ?? 0 })),
  }));
}

/** "Acme: 3 new leads, 1 order · Bright: 2 inquiries" — unread business mail from the last 7 days. */
export async function summaryBar(viewer: Viewer) {
  const since = new Date(Date.now() - 7 * 24 * 3600_000);
  const rows = await db
    .select({
      company: sql<string>`coalesce(${companies.name}, case when ${accounts.isPersonal} then 'Personal' else 'Unassigned' end)`,
      companyId: companies.id,
      category: classifications.category,
      n: sql<number>`count(*)::int`,
    })
    .from(messages)
    .innerJoin(accounts, eq(accounts.id, messages.accountId))
    .leftJoin(companies, eq(companies.id, accounts.companyId))
    .innerJoin(classifications, eq(classifications.messageId, messages.id))
    .where(
      and(
        visibleAccounts(viewer),
        eq(messages.isOutgoing, false),
        eq(messages.isRead, false),
        eq(messages.hidden, false),
        gte(messages.receivedAt, since),
        inArray(classifications.category, IMPORTANT_CATS),
      ),
    )
    .groupBy(sql`1`, companies.id, classifications.category);

  const byCompany = new Map<string, { company: string; companyId: string | null; items: { category: string; n: number }[] }>();
  for (const r of rows) {
    const key = r.companyId ?? r.company;
    const entry = byCompany.get(key) ?? { company: r.company, companyId: r.companyId, items: [] };
    entry.items.push({ category: r.category!, n: r.n });
    byCompany.set(key, entry);
  }
  return [...byCompany.values()];
}

export async function getMessageForViewer(viewer: Viewer, id: string) {
  const [row] = await db
    .select({ m: messages, account: accounts, company: companies, c: classifications, status: threadStatus.status })
    .from(messages)
    .innerJoin(accounts, eq(accounts.id, messages.accountId))
    .leftJoin(companies, eq(companies.id, accounts.companyId))
    .leftJoin(classifications, eq(classifications.messageId, messages.id))
    .leftJoin(threadStatus, eq(threadStatus.threadId, messages.threadId))
    .where(and(eq(messages.id, id), visibleAccounts(viewer)));
  if (!row) return null;

  const thread = await db
    .select({
      id: messages.id,
      fromName: messages.fromName,
      fromEmail: messages.fromEmail,
      receivedAt: messages.receivedAt,
      snippet: messages.snippet,
      isOutgoing: messages.isOutgoing,
    })
    .from(messages)
    .where(eq(messages.threadId, row.m.threadId))
    .orderBy(messages.receivedAt);

  const files = await db.select().from(schema.attachments).where(eq(schema.attachments.messageId, id));
  return { ...row, thread, files };
}

export async function filterOptions(viewer: Viewer) {
  const accts = await db
    .select({ id: accounts.id, email: accounts.email, nickname: accounts.nickname, status: accounts.status, folders: accounts.folders })
    .from(accounts)
    .where(visibleAccounts(viewer))
    .orderBy(accounts.sortOrder, accounts.email);
  const comps = await db.select({ id: companies.id, name: companies.name }).from(companies).orderBy(companies.name);
  return { accounts: accts, companies: comps };
}

export async function accountsNeedingReconnect(viewer: Viewer) {
  return db
    .select({ id: accounts.id, email: accounts.email, provider: accounts.provider })
    .from(accounts)
    .where(and(visibleAccounts(viewer), eq(accounts.status, "reconnect_needed")));
}

/** Sidebar data: companies with unread counts, and the unread count of the Important view. */
export async function navCounts(viewer: Viewer) {
  const [list, counts] = await Promise.all([
    db
      .select({ id: companies.id, name: companies.name, kind: companies.kind })
      .from(companies)
      .orderBy(sql`${companies.kind} = 'personal' desc`, companies.name),
    unreadCounts(viewer),
  ]);
  const byCompany = new Map<string, number>();
  for (const c of counts) if (c.companyId) byCompany.set(c.companyId, (byCompany.get(c.companyId) ?? 0) + c.n);
  // staff never see the personal profile
  const visible = viewer.role === "owner" ? list : list.filter((c) => c.kind !== "personal");
  return {
    companies: visible.map((c) => ({ id: c.id, name: c.name, unread: byCompany.get(c.id) ?? 0 })),
    importantUnread: counts.reduce((n, c) => n + c.imp, 0),
  };
}
