// mail clean-up — delete everything from one sender or domain, top-senders list, and a stronger unsubscribe.
//
// Safety rules (deleting reaches the mail server and IMAP has no server-side undo in this app):
// - Only conversations made ENTIRELY of incoming mail from that sender / domain are deleted. A conversation with
//   your reply or anyone else's mail in it is kept (and counted as "kept").
// - The server move waits CLEANUP_DELAY seconds, so the Undo in the toast is complete.
// - Domain scope: owner only, and never a public mail service or your own domain (same guard as "Never show").
import { sql, type SQL } from "drizzle-orm";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { db, schema } from "@/db";
import type { Viewer } from "@/lib/access";
import { audit } from "@/lib/audit";
import { enqueueMailAction } from "@/lib/queue";
import { canBlockDomain, ownDomains } from "@/lib/blocking";

export type Scope = "sender" | "domain" | "similar";

// "similar" = same sender + same subject once Re:/Fwd:, numbers, versions, dates, month and day names are
// ignored ("MyApp Dev 1.8.8 (1131) for iOS is ready to test" → "myapp dev # (#) for ios is ready to test").
// One SQL expression, used both to make the key from the opened mail and to match the others, so they always agree.
const normSubject = (col: SQL): SQL => sql`btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(lower(coalesce(${col}, '')),
  '^(\\s*(re|fwd?|fw|aw|wg)\\s*(\\[\\d+\\])?\\s*:\\s*)+', ''),
  '\\m(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?|sun(day)?)\\M', '#', 'g'),
  '[0-9]+([.,:/-][0-9]+)*(st|nd|rd|th)?', '#', 'g'),
  '\\s+', ' ', 'g'))`;

/** the "similar" key of one mail's subject; null when the subject is too generic to match safely */
export async function similarKey(messageId: string) {
  const [r] = [...(await db.execute<{ k: string }>(sql`select ${normSubject(sql`subject`)} as k from messages where id = ${messageId}`))];
  const k = r?.k ?? "";
  return (k.match(/[a-z]{3,}/g) ?? []).length >= 2 && k.length >= 8 ? k : null;
}

/** the key shown to people: "myapp dev … (…) for ios is ready to test" */
export const showKey = (k: string) => k.replace(/#/g, "…");
export const CLEANUP_DELAY = 60;

const visible = (viewer: Viewer): SQL => (viewer.role === "owner" ? sql`true` : sql`a.is_personal = false`);

function matchSql(scope: Scope, value: string, key?: string): SQL {
  const v = value.toLowerCase();
  if (scope === "similar") return sql`(lower(m.from_email) = ${v} and ${normSubject(sql`m.subject`)} = ${key ?? "\u0001never"})`;
  return scope === "sender"
    ? sql`lower(m.from_email) = ${v}`
    : sql`(split_part(lower(m.from_email), '@', 2) = ${v} or split_part(lower(m.from_email), '@', 2) like ${"%." + v})`;
}

/** Checks the scope / value pair; returns an error text or null. */
export async function checkScope(viewer: Viewer, scope: Scope, value: string) {
  if (scope === "sender" || scope === "similar") return /^[^\s@<>]+@[^\s@<>]+$/.test(value) && value.length < 200 ? null : "That is not a sender address.";
  if (viewer.role !== "owner") return "Only the owner can delete a whole domain.";
  if (!canBlockDomain(value, await ownDomains())) return `Can't delete all of ${value} (a public mail service or your own domain). Delete just this sender instead.`;
  return null;
}

type ThreadRow = { thread_id: string; pure: boolean; trashed: boolean; mails: number };

async function threadsFor(viewer: Viewer, scope: Scope, value: string, key?: string) {
  const match = matchSql(scope, value, key);
  const rows = await db.execute<ThreadRow>(sql`
    select m.thread_id,
      bool_and(not m.is_outgoing and ${match}) as pure,
      bool_and(m.labels && array['TRASH','SPAM','DELETED']::text[]) as trashed,
      count(*)::int as mails
    from messages m join accounts a on a.id = m.account_id
    where ${visible(viewer)} and m.thread_id in (
      select m.thread_id from messages m join accounts a on a.id = m.account_id where ${visible(viewer)} and ${match})
    group by m.thread_id`);
  const live = [...rows].filter((r) => !r.trashed);
  const del = live.filter((r) => r.pure);
  return { del, kept: live.length - del.length };
}

/** What "Delete all" would do, from the same query the delete uses. */
export async function previewDelete(viewer: Viewer, scope: Scope, value: string, key?: string) {
  const { del, kept } = await threadsFor(viewer, scope, value, key);
  return { threads: del.length, mails: del.reduce((n, r) => n + r.mails, 0), kept };
}

/** Moves every pure conversation from this sender / domain to Trash (app now, mail server after CLEANUP_DELAY s). */
export async function deleteAllFrom(viewer: Viewer & { id: string }, scope: Scope, value: string, key?: string) {
  const { del, kept } = await threadsFor(viewer, scope, value, key);
  const threadIds = del.map((r) => r.thread_id);
  const msgIds: string[] = [];
  for (let i = 0; i < threadIds.length; i += 500) {
    const chunk = threadIds.slice(i, i + 500);
    const rows = await db.execute<{ id: string }>(sql`
      update messages set labels = array_append(array_remove(labels, 'TRASH'), 'TRASH')
      where thread_id in (${sql.join(chunk.map((t) => sql`${t}`), sql`, `)}) returning id`);
    msgIds.push(...[...rows].map((r) => r.id));
  }
  for (let i = 0; i < msgIds.length; i += 200) await enqueueMailAction({ kind: "trash", messageIds: msgIds.slice(i, i + 200) }, { delaySeconds: CLEANUP_DELAY });
  await audit("cleanup.delete_all", { userId: viewer.id, target: value, details: { scope, ...(key ? { subject: key } : {}), threads: threadIds.length, mails: msgIds.length, kept } });
  return { threadIds, threads: threadIds.length, mails: msgIds.length, kept };
}

export type TopSender = { key: string; name: string | null; mails: number; threads: number; last: Date; unread: number; canUnsub: boolean; sampleId: string };

/** Who fills the mailbox most (incoming, not deleted), by sender address or by domain. */
export async function topSenders(viewer: Viewer, by: Scope, limit = 100): Promise<TopSender[]> {
  const key = by === "sender" ? sql`lower(m.from_email)` : sql`split_part(lower(m.from_email), '@', 2)`;
  const own = await db.select({ e: schema.accounts.email }).from(schema.accounts);
  const ownEmails = own.map((o) => o.e.toLowerCase());
  const ownDoms = await ownDomains();
  const rows = await db.execute<{ key: string; name: string | null; mails: number; threads: number; last: string; unread: number; can_unsub: boolean; sample_id: string }>(sql`
    select ${key} as key, max(m.from_name) as name, count(*)::int as mails, count(distinct m.thread_id)::int as threads,
      max(m.received_at) as last, (count(*) filter (where not m.is_read))::int as unread,
      bool_or(m.list_unsubscribe is not null) as can_unsub,
      (array_agg(m.id order by (m.list_unsubscribe is not null) desc, m.received_at desc))[1] as sample_id
    from messages m join accounts a on a.id = m.account_id
    where ${visible(viewer)} and not m.is_outgoing and m.from_email is not null and m.from_email like '%@%'
      and not (m.labels && array['TRASH','SPAM','DELETED']::text[])
    group by 1 order by mails desc limit ${limit + 20}`);
  return [...rows]
    .filter((r) => (by === "sender" ? !ownEmails.includes(r.key) : !ownDoms.some((d) => r.key === d || r.key.endsWith(`.${d}`))))
    .slice(0, limit)
    .map((r) => ({ key: r.key, name: r.name, mails: r.mails, threads: r.threads, last: new Date(r.last), unread: r.unread, canUnsub: r.can_unsub, sampleId: r.sample_id }));
}

// ---------- unsubscribe ----------

function privateIp(ip: string) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("::ffff:");
}

async function publicHttps(url: URL) {
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const addrs = await lookup(url.hostname, { all: true });
  return addrs.length > 0 && !addrs.some((a) => privateIp(a.address));
}

/**
 * Opens the List-Unsubscribe HEADER link (never a link scraped from the body) the way a click would: GET, up to
 * 3 redirects, every hop checked to be public https. True = the sender's server accepted the request (not proof).
 */
export async function requestUnsubscribeLink(link: string) {
  let u = new URL(link);
  for (let hop = 0; hop < 4; hop++) {
    if (!(await publicHttps(u))) return false;
    const res = await fetch(u, { method: "GET", headers: { "user-agent": "Mozilla/5.0 (Mail-Unsubscribe)" }, redirect: "manual", signal: AbortSignal.timeout(10_000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      u = new URL(res.headers.get("location")!, u);
      continue;
    }
    return res.status < 400;
  }
  return false;
}

/** The https link and mailto address from the List-Unsubscribe header only. */
export function headerUnsub(listUnsubscribe: string | null) {
  const parts = [...(listUnsubscribe ?? "").matchAll(/<([^>]+)>/g)].map((x) => x[1].trim());
  return { https: parts.find((u) => /^https:\/\//i.test(u)) ?? null, mailto: parts.find((u) => /^mailto:/i.test(u)) ?? null };
}

/** mailto:addr?subject=…&body=… → one recipient, short subject and body; null when it isn't a plain single address. */
export function parseUnsubMailto(mailto: string) {
  let u: URL;
  try {
    u = new URL(mailto);
  } catch {
    return null;
  }
  const to = decodeURIComponent(u.pathname).trim();
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[a-z]{2,}$/i.test(to)) return null;
  const clip = (s: string | null, n: number, d: string) => (s ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, n) || d;
  return { to, subject: clip(u.searchParams.get("subject"), 200, "unsubscribe"), body: clip(u.searchParams.get("body"), 500, "unsubscribe") };
}
