import { and, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { visibleAccounts, type Viewer } from "@/lib/access";

/** Accepts 0 (off) or 1–30 days from a request body. */
export function followUpDays(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 && n <= 30 ? n : 0;
}

const d = schema.drafts;

/** First address of each recipient field, lower-case ("A <a@x.com>, b@y.com" → ["a@x.com","b@y.com"]). */
function emails(...fields: (string | null)[]) {
  return fields
    .flatMap((f) => (f ?? "").split(","))
    .map((s) => (s.match(/<([^>]+)>/)?.[1] ?? s).trim().toLowerCase())
    .filter((s) => s.includes("@"));
}

/**
 * True when anyone we wrote to has written back since we sent: in the same conversation,
 * or any mail from one of those addresses into the same inbox.
 */
const repliedSql = sql<boolean>`exists (
  select 1 from messages r
  where r.is_outgoing = false
    and r.received_at > ${d.sentAt}
    and r.account_id = coalesce(${d.accountId}, (select m.account_id from messages m where m.id = ${d.messageId}))
    and (
      r.thread_id = (select m.thread_id from messages m where m.id = ${d.messageId})
      or r.thread_id = (select s.thread_id from messages s where s.gmail_id = ${d.sentGmailId} limit 1)
      or lower(r.from_email) = any(regexp_split_to_array(btrim(lower(regexp_replace(coalesce(${d.toAddr},'') || ',' || coalesce(${d.ccAddr},''), '[^,]*<([^>]+)>', '\\1', 'g'))), '\\s*,\\s*'))
    )
)`;

/** Worker: every 15 min — mark replied ones, nudge the owner for the rest. Returns those that just became due. */
export async function checkFollowUps() {
  const rows = await db
    .select({ id: d.id, to: d.toAddr, cc: d.ccAddr, subject: d.subject, replied: repliedSql })
    .from(d)
    .where(and(eq(d.status, "sent"), eq(d.followUpState, "waiting"), isNotNull(d.followUpAt), lte(d.followUpAt, new Date())));
  const replied = rows.filter((r) => r.replied).map((r) => r.id);
  const due = rows.filter((r) => !r.replied);
  if (replied.length) await db.update(d).set({ followUpState: "replied" }).where(inArray(d.id, replied));
  if (due.length) await db.update(d).set({ followUpState: "due" }).where(inArray(d.id, due.map((r) => r.id)));
  // a due one that got its reply later drops off by itself
  await db.update(d).set({ followUpState: "replied" }).where(and(eq(d.followUpState, "due"), repliedSql));
  return due.map((r) => ({ id: r.id, to: emails(r.to)[0] ?? r.to ?? "", subject: r.subject ?? "" }));
}

/** Follow-ups the viewer may see: due first, then waiting. Personal inbox ones only for owners. */
export async function listFollowUps(viewer: Viewer) {
  return db
    .select({
      id: d.id,
      to: d.toAddr,
      subject: d.subject,
      sentAt: d.sentAt,
      followUpAt: d.followUpAt,
      state: d.followUpState,
      text: d.finalSentText,
      messageId: d.messageId,
      accountEmail: schema.accounts.email,
      accountLabel: sql<string>`coalesce(${schema.accounts.nickname}, ${schema.accounts.email})`,
      replied: repliedSql,
      /** newest message of the conversation, to open and reply in place */
      openId: sql<string | null>`(select m.id from messages m where m.thread_id = coalesce((select x.thread_id from messages x where x.id = ${d.messageId}), (select s.thread_id from messages s where s.gmail_id = ${d.sentGmailId} limit 1)) order by m.received_at desc limit 1)`,
    })
    .from(d)
    .innerJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${d.accountId}, (select m.account_id from messages m where m.id = ${d.messageId}))`)
    .where(and(eq(d.status, "sent"), inArray(d.followUpState, ["waiting", "due"]), visibleAccounts(viewer)))
    .orderBy(sql`${d.followUpState} = 'due' desc`, d.followUpAt)
    .limit(200);
}

export async function dueFollowUpCount(viewer: Viewer) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(d)
    .innerJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${d.accountId}, (select m.account_id from messages m where m.id = ${d.messageId}))`)
    .where(and(eq(d.status, "sent"), eq(d.followUpState, "due"), visibleAccounts(viewer)));
  return r?.n ?? 0;
}
