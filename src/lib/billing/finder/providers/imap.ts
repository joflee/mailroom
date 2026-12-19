/**
 * IMAP harvest adapter: INBOX + the Sent folder, SEARCH SINCE/BEFORE the period, keep only messages whose
 * BODYSTRUCTURE has an attachment, newest first in chunks of 50. New mails go through the IMAP sync's store
 * path (ingestRaw: raw parser, attachments cached to disk), as read, without onNew.
 *
 * Ids: INBOX mail uses the sync's own "imap:<uidvalidity>:<uid>" (so read / archive actions still reach it);
 * Sent mail uses "imap-sent:<uidvalidity>:<uid>", which the mail-action code deliberately does not parse.
 */
import type { MessageStructureObject } from "imapflow";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { completeFromRaw, ingestRaw } from "@/lib/mail/raw";
import { accountImap, imapClient, isAuthFail } from "@/lib/imap/client";
import { markAuthFailure } from "@/lib/imap/sync";
import { markOutgoing, rowsByGmailId, rowIdByGmailId, storeStartedAt, tagHarvested, withBackoff, type HarvestAdapter, type HarvestPage } from "./common";

const CHUNK = 50;
const SOURCE_BATCH = 10;

/** box = index into [INBOX, Sent], below = only UIDs lower than this are left (newest first) */
type Cursor = { box: number; validity: string; below: number | null };

function parseCursor(s: string | null): Cursor | null {
  if (!s) return null;
  try {
    const c = JSON.parse(s) as Cursor;
    return Number.isInteger(c?.box) && typeof c.validity === "string" ? c : null;
  } catch {
    return null;
  }
}

/** a real attachment somewhere in the tree (not the text / html bodies, not cid: images embedded in the html) */
export function hasAttachment(node: MessageStructureObject | undefined): boolean {
  if (!node) return false;
  if (node.childNodes?.length) return node.childNodes.some(hasAttachment);
  const type = (node.type ?? "").toLowerCase();
  if (type.startsWith("multipart/")) return false;
  const disp = (node.disposition ?? "").toLowerCase();
  const named = !!(node.dispositionParameters?.filename || node.parameters?.name);
  if (disp === "attachment") return true;
  if (type === "message/rfc822") return true;
  if (disp === "inline" && node.id && type.startsWith("image/")) return false; // embedded logo / signature
  return named && !type.startsWith("text/");
}

export class ImapAuthFailed extends Error {}

export const imapAdapter: HarvestAdapter = async function* (ctx) {
  const { account } = ctx;
  const { settings, password } = accountImap(account);
  const client = imapClient(settings, password);
  try {
    await ctx.pace();
    await client.connect(); // an ImapFlow client can't reconnect: a failed run is retried by the job instead
  } catch (err) {
    if (isAuthFail(err)) {
      await markAuthFailure(account);
      throw new ImapAuthFailed(`The mail server rejected the password for ${account.email}. Update it on the Accounts page.`);
    }
    throw err;
  }

  try {
    const list = await client.list();
    const sent =
      (settings.sentFolder && list.some((f) => f.path === settings.sentFolder) ? settings.sentFolder : null) ??
      list.find((f) => f.specialUse === "\\Sent")?.path ??
      list.find((f) => /^(inbox\.)?sent( items| messages)?$/i.test(f.path))?.path ??
      null;
    const boxes: { path: string; outgoing: boolean }[] = [{ path: "INBOX", outgoing: false }, ...(sent ? [{ path: sent, outgoing: true }] : [])];

    const cur = parseCursor(ctx.cursor) ?? { box: 0, validity: "", below: null };
    const since = new Date(ctx.fromMs);
    const before = new Date(ctx.toMs + 1); // IMAP BEFORE is exclusive and day-granular: the server rounds to dates

    for (let b = cur.box; b < boxes.length; b++) {
      const box = boxes[b];
      const lock = await client.getMailboxLock(box.path);
      try {
        const mb = client.mailbox;
        if (!mb) continue;
        const validity = String(mb.uidValidity);
        const below = b === cur.box && cur.validity === validity ? cur.below : null;
        const found = (await withBackoff(ctx.pace, async () => (await client.search({ since, before }, { uid: true })) || [])) as number[];
        const uids = found.filter((u) => below === null || u < below).sort((x, y) => y - x);
        const gidOf = (uid: number) => (box.outgoing ? `imap-sent:${validity}:${uid}` : `imap:${validity}:${uid}`);

        for (let i = 0; i < uids.length; i += CHUNK) {
          if (ctx.remaining() <= 0) return;
          const chunk = uids.slice(i, i + CHUNK);
          // 1. structure only: which of these carry an attachment, and when they arrived
          const meta: { uid: number; date: Date | null; rfcId: string | null }[] = [];
          await withBackoff(ctx.pace, async () => {
            meta.length = 0;
            for await (const msg of client.fetch(chunk.join(","), { uid: true, bodyStructure: true, envelope: true, internalDate: true }, { uid: true })) {
              if (!hasAttachment(msg.bodyStructure)) continue;
              const raw = msg.internalDate ?? msg.envelope?.date ?? null;
              const d = raw ? new Date(raw) : null;
              if (d && Number.isNaN(d.getTime())) continue;
              // SINCE/BEFORE are whole days on the server: trim to the exact window
              if (d && (d.getTime() < ctx.fromMs || d.getTime() > ctx.toMs)) continue;
              meta.push({ uid: msg.uid, date: d, rfcId: msg.envelope?.messageId ?? null });
            }
          });
          meta.sort((x, y) => y.uid - x.uid);
          let capped: HarvestPage["capped"];
          const room = ctx.remaining();
          let keep = meta;
          if (keep.length > room) {
            keep = meta.slice(0, room);
            capped = { dropped: meta.length - room, oldestKept: keep.at(-1)?.date ?? null };
          }

          const known = await rowsByGmailId(account.id, keep.map((m) => gidOf(m.uid)));
          const messageIds: string[] = [];
          const newIds: string[] = [];
          const todo = keep.filter((m) => {
            const k = known.get(gidOf(m.uid));
            if (k) messageIds.push(k.id);
            return !k;
          });

          // 2. full source of the new ones, a few per command
          for (let j = 0; j < todo.length; j += SOURCE_BATCH) {
            const batch = todo.slice(j, j + SOURCE_BATCH);
            const sources = new Map<number, { source: Buffer; date: Date | null }>();
            await withBackoff(ctx.pace, async () => {
              sources.clear();
              for await (const msg of client.fetch(batch.map((m) => m.uid).join(","), { uid: true, source: true, internalDate: true }, { uid: true })) {
                if (msg.source) sources.set(msg.uid, { source: msg.source, date: msg.internalDate ? new Date(msg.internalDate) : null });
              }
            });
            for (const m of batch) {
              const s = sources.get(m.uid);
              if (!s) continue;
              const gid = gidOf(m.uid);
              if (box.outgoing && m.rfcId) {
                // a mail the app itself sent over SMTP is already stored (as "sent:<Message-ID>", without its files):
                // fill that copy in from the server's Sent copy instead of storing a second one
                const [own] = await db
                  .select({ id: schema.messages.id, hasAttachments: schema.messages.hasAttachments })
                  .from(schema.messages)
                  .where(and(eq(schema.messages.accountId, account.id), eq(schema.messages.rfcMessageId, m.rfcId), eq(schema.messages.isOutgoing, true)))
                  .limit(1);
                if (own) {
                  if (!own.hasAttachments) await completeFromRaw(own.id, s.source);
                  messageIds.push(own.id);
                  continue;
                }
              }
              const since = await storeStartedAt();
              const fresh = await ingestRaw(account, { id: gid, source: s.source, isRead: true, receivedAt: s.date ?? m.date ?? undefined, threadPrefix: "imap:" });
              const id = fresh ?? (await rowIdByGmailId(account.id, gid));
              if (!id) continue; // same Message-ID already stored under another id
              await tagHarvested(id, !!fresh, since); // before markOutgoing: only a row this store created
              if (box.outgoing) await markOutgoing(id);
              messageIds.push(id);
              newIds.push(id);
            }
          }

          const lowest = chunk.at(-1)!;
          const moreHere = i + CHUNK < uids.length;
          const nextCursor: Cursor | null = capped ? null : moreHere ? { box: b, validity, below: lowest } : b + 1 < boxes.length ? { box: b + 1, validity: "", below: null } : null;
          yield { cursor: nextCursor ? JSON.stringify(nextCursor) : null, listed: keep.length, stored: newIds.length, messageIds, newIds, capped };
          if (capped) return;
        }
      } finally {
        lock.release();
      }
    }
  } finally {
    await client.logout().catch(() => {});
  }
};
