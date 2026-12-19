/**
 * Gmail harvest adapter: `has:attachment after:… before:…` over the whole mailbox (no labelIds, so Sent is
 * included; spam / trash / drafts / chats left out), newest first, 100 ids a page. New mails go through the
 * Gmail sync's own fetch + store path (format=full → parseGmailMessage → storeMessage, SENT && !INBOX = outgoing),
 * stored as read, without onNew. Attachments stay on Gmail (attachmentBytes() fetches them by id).
 */
import { fetchAndStore, gmailFor, listMessagePage } from "@/lib/google/gmail";
import { rowsByGmailId, rowIdByGmailId, storeStartedAt, tagHarvested, withBackoff, type HarvestAdapter, type HarvestPage } from "./common";

const PAGE = 100;

type Cursor = { pageToken: string | null; restarted?: boolean };

function parseCursor(s: string | null): Cursor | null {
  if (!s) return null;
  try {
    const c = JSON.parse(s) as Cursor;
    return c && (typeof c.pageToken === "string" || c.pageToken === null) ? c : null;
  } catch {
    return null;
  }
}

export const gmailAdapter: HarvestAdapter = async function* (ctx) {
  const { account } = ctx;
  const gmail = gmailFor(account);
  // epoch seconds: exact, no time-zone guessing (Gmail reads YYYY/MM/DD in the mailbox's zone)
  const q = `has:attachment after:${Math.floor(ctx.fromMs / 1000) - 1} before:${Math.ceil(ctx.toMs / 1000) + 1} -in:chats -in:drafts`;
  const cur = parseCursor(ctx.cursor);
  let pageToken: string | undefined = cur?.pageToken ?? undefined;
  let restarted = !!cur?.restarted;

  for (;;) {
    if (ctx.remaining() <= 0) return;
    let page: { ids: string[]; nextPageToken?: string };
    try {
      page = await withBackoff(ctx.pace, () => listMessagePage(account, gmail, q, pageToken, PAGE));
    } catch (err) {
      // a saved page token from an earlier run can expire: start over once (stored mail is skipped cheaply)
      const status = (err as { response?: { status?: number }; code?: number })?.response?.status ?? (err as { code?: number })?.code;
      if (pageToken && status === 400 && !restarted) {
        pageToken = undefined;
        restarted = true;
        continue;
      }
      throw err;
    }

    let ids = [...new Set(page.ids)];
    let capped: HarvestPage["capped"];
    const room = ctx.remaining();
    if (ids.length > room) {
      capped = { dropped: ids.length - room, oldestKept: null };
      ids = ids.slice(0, room);
    }

    const known = await rowsByGmailId(account.id, ids);
    const messageIds: string[] = [];
    const newIds: string[] = [];
    for (const gid of ids) {
      const k = known.get(gid);
      if (k) {
        messageIds.push(k.id);
        continue;
      }
      // fetchAndStore paces itself (Gmail quota guard) and returns an id only for new incoming mail
      const since = await storeStartedAt();
      const fresh = await withBackoff(ctx.pace, () => fetchAndStore(account, gmail, gid, { isRead: true }));
      const id = fresh ?? (await rowIdByGmailId(account.id, gid)); // outgoing, or skipped (draft / spam / trash / deleted)
      if (!id) continue;
      await tagHarvested(id, !!fresh, since);
      messageIds.push(id);
      newIds.push(id);
    }

    const next = page.nextPageToken;
    const cursor = capped || !next ? null : JSON.stringify({ pageToken: next, restarted } satisfies Cursor);
    yield { cursor, listed: ids.length, stored: newIds.length, messageIds, newIds, capped };
    if (capped || !next) return;
    pageToken = next;
  }
};
