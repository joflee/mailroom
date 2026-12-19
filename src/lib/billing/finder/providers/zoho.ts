/**
 * Zoho Mail (MCP) harvest adapter: every mail WITH ATTACHMENTS in the period, received and sent.
 *
 * Zoho's MCP server has no search, so we page ZohoMail_list_mails (hasAttachment, newest first, 200 a page)
 * until the mails are older than the period. The Sent folder(s) are paged FIRST by folderId (sent invoices are
 * what money coming in is matched to, and they must not be starved by a busy inbox; they may take at most
 * 60 % of the per-harvest cap), then the folder-less listing (Inbox-type folders), then Archive and owner-made
 * folders. Mails already seen are deduped by messageId (in memory for this run, and by the stored "zoho:<id>"
 * row across runs). Pages overlap by 25 mails: the list can shift while we page (mail archived or deleted
 * meanwhile), and an offset that jumps a full page would then skip mails.
 *
 * New mails are stored exactly like the Zoho sync stores them (get original → raw parser → storeMessage with
 * attachments cached to disk; list preview if the raw mail can't be read — then its PDFs / .docx files are
 * downloaded one by one so the invoice in them can still be read), as read and without onNew.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { MailFolder } from "@/db/schema";
import { completeFromRaw, ingestRaw } from "@/lib/mail/raw";
import { ZohoAuthError, ZohoMcp } from "@/lib/zoho/mcp";
import { getOriginal, listAttachmentMails, listFolders, type ZohoListedMail } from "@/lib/zoho/mail";
import { storeFromListing, zohoId } from "@/lib/zoho/sync";
import { parseAddress } from "@/lib/google/parse";
import { GaveUpError, isRetryable, markOutgoing, rowsByGmailId, rowIdByGmailId, setFolderIfEmpty, storeStartedAt, tagHarvested, withBackoff, type HarvestAdapter, type HarvestPage } from "./common";

const PAGE = 200;
/** mails re-listed at the start of each next page, in case the list shifted (mail moved / deleted meanwhile) */
const OVERLAP = 25;
/** most of the per-harvest cap the Sent folder(s) may take, so received bills are still collected */
const SENT_SHARE = 3000;
/** attachment downloads for a mail stored from its list preview */

/** f = folder being paged ("*" = the folder-less listing), start = 1-based offset, done = folders finished, s = Sent mails taken */
type Cursor = { f: string; start: number; done: string[]; s?: number };

function parseCursor(s: string | null): Cursor | null {
  if (!s) return null;
  try {
    const c = JSON.parse(s) as Cursor;
    return typeof c?.f === "string" && Number.isFinite(c.start) && Array.isArray(c.done) ? c : null;
  } catch {
    return null;
  }
}

const isSentFolder = (f: MailFolder | undefined) => !!f && (f.type === "Sent" || f.type === "Outbox");

export const zohoAdapter: HarvestAdapter = async function* (ctx) {
  const { account } = ctx;
  const z = new ZohoMcp(account);
  const own = account.email.toLowerCase();

  const folders = await withBackoff(ctx.pace, () => listFolders(z));
  const byId = new Map(folders.map((f) => [f.id, f]));
  const sentIds = folders.filter((f) => isSentFolder(f)).map((f) => f.id);
  // Sent first, then the folder-less listing (Inbox-type folders), then Archive and own folders
  const phases = [...sentIds, "*", ...folders.filter((f) => !isSentFolder(f) && (f.kind === "archive" || f.kind === "custom")).map((f) => f.id)];

  const cur = parseCursor(ctx.cursor) ?? { f: phases[0], start: 1, done: [] };
  const done = new Set(cur.done);
  const seen = new Set<string>();
  let sentTaken = cur.s ?? 0;

  for (const phase of phases) {
    if (done.has(phase)) continue;
    let start = phase === cur.f ? Math.max(1, cur.start) : 1;
    const phaseFolder = phase === "*" ? undefined : byId.get(phase);
    const sentPhase = sentIds.includes(phase);

    for (;;) {
      if (ctx.remaining() <= 0) return;
      const mails = await withBackoff(ctx.pace, () =>
        // no Sent folder found: ask Zoho to mix Sent into the folder-less listing
        listAttachmentMails(z, { start, limit: PAGE, ...(phase === "*" ? (sentIds.length ? {} : { includeSent: true }) : { folderId: phase }) }),
      );
      const times = mails.map((m) => Number(m.receivedTime) || 0);
      const oldest = times.length ? Math.min(...times) : 0;
      let last = mails.length < PAGE || oldest < ctx.fromMs;

      // in the period, really with an attachment (in case the server ignored the filter), not seen this run
      let inWindow = mails.filter((m) => {
        const t = Number(m.receivedTime) || 0;
        return t >= ctx.fromMs && t <= ctx.toMs && m.hasAttachment !== "0" && !seen.has(m.messageId);
      });
      inWindow = [...new Map(inWindow.map((m) => [m.messageId, m])).values()];
      let capped: HarvestPage["capped"];
      const room = ctx.remaining();
      const sentRoom = sentPhase ? Math.max(0, SENT_SHARE - sentTaken) : Infinity;
      if (sentPhase && inWindow.length > sentRoom && sentRoom < room) {
        // the Sent share is used up: keep the newest, then move on to received mail
        console.warn(`[finder] ${account.email}: Sent share of ${SENT_SHARE} mails reached; ${inWindow.length - sentRoom}+ older sent mails in the period not collected`);
        inWindow = inWindow.slice(0, sentRoom);
        last = true;
      } else if (inWindow.length > room) {
        const kept = inWindow.slice(0, room); // newest first
        capped = { dropped: inWindow.length - room, oldestKept: kept.length ? new Date(Number(kept.at(-1)!.receivedTime)) : null };
        inWindow = kept;
      }
      for (const m of inWindow) seen.add(m.messageId);
      if (sentPhase) sentTaken += inWindow.length;

      const known = await rowsByGmailId(account.id, inWindow.map((m) => zohoId(m.messageId)));
      const messageIds: string[] = [];
      const newIds: string[] = [];
      for (const m of inWindow) {
        const k = known.get(zohoId(m.messageId));
        if (k) {
          messageIds.push(k.id);
          continue;
        }
        const since = await storeStartedAt();
        const { id, fresh } = await storeOne(ctx.pace, account, z, m);
        if (!id) continue;
        // only a row this store created (never mail the sync stored meanwhile); before markOutgoing changes it
        await tagHarvested(id, fresh, since);
        const folder = byId.get(m.folderId ?? "") ?? phaseFolder;
        const fromEmail = parseAddress(m.fromAddress || m.sender || "").email?.toLowerCase();
        // Sent / Outbox folder → ours. Mail from our own address is ours too, unless it sits in an Inbox-type
        // folder (self-addressed notifications are incoming, like the Gmail sync treats SENT+INBOX).
        const outgoing = isSentFolder(folder) || (fromEmail === own && folder?.kind !== "inbox");
        if (outgoing) await markOutgoing(id);
        await setFolderIfEmpty(id, m.folderId ?? phaseFolder?.id);
        messageIds.push(id);
        newIds.push(id);
      }

      if (capped || last) {
        if (!capped) done.add(phase);
      } else {
        start += Math.max(1, mails.length - OVERLAP);
      }
      const nextPhase = phases.find((p) => !done.has(p));
      const cursor: Cursor | null = capped
        ? null
        : last
          ? nextPhase
            ? { f: nextPhase, start: 1, done: [...done], s: sentTaken }
            : null
          : { f: phase, start, done: [...done], s: sentTaken };
      yield { cursor: cursor ? JSON.stringify(cursor) : null, listed: inWindow.length, stored: newIds.length, messageIds, newIds, capped };
      if (capped) return;
      if (last) break;
    }
  }
};

/**
 * get original (paced, backoff on rate limits) → the raw parser; list preview (+ its documents) when the raw mail can't be read.
 * `fresh` = the store call returned the id, i.e. it inserted this row (see tagHarvested).
 */
async function storeOne(pace: () => Promise<void>, account: Parameters<typeof ingestRaw>[0], z: ZohoMcp, m: ZohoListedMail): Promise<{ id: string | null; fresh: boolean }> {
  const receivedAt = new Date(Number(m.receivedTime) || Date.now());
  const gid = zohoId(m.messageId);
  let id: string | null;
  try {
    const raw = await withBackoff(pace, () => getOriginal(z, m.messageId));
    id = await ingestRaw(account, { id: gid, source: Buffer.from(raw, "utf8"), isRead: true, receivedAt, threadPrefix: "zoho:" });
  } catch (err) {
    // sign-in gone / Zoho keeps throttling: stop the run (it resumes from the saved page), don't store previews
    if (err instanceof ZohoAuthError || err instanceof GaveUpError || isRetryable(err)) throw err;
    console.error(`[finder] ${account.email} mail ${m.messageId}: ${(err as Error).message}`);
    id = await storeFromListing(account, m, receivedAt, true);
    if (id) {
      try {
        await fetchPreviewDocs(pace, z, m, id);
      } catch (e) {
        if (e instanceof ZohoAuthError) throw e;
        console.error(`[finder] ${account.email} mail ${m.messageId}: attachments not loaded: ${(e as Error).message}`);
      }
    }
  }
  // ingestRaw returns null for a mail it skipped as a duplicate (same Message-ID) or that isn't a fresh incoming row
  if (id) return { id, fresh: true };
  return { id: await rowIdByGmailId(account.id, gid), fresh: false };
}

/**
 * A mail stored from its list preview (the raw download failed) has no body or attachment rows. Zoho's MCP server
 * has no "list a mail's attachments" tool (checked: get_mail returns no attachment info), so the only way to the
 * invoice PDF is the raw mail: retry it once more with backoff and upgrade the row the same way the normal sync
 * does (completeFromRaw caches attachments to disk). Still failing → keep the preview: the regular Zoho sync's
 * repairPreviews retries it, and the doc-index job reads its PDFs once they arrive.
 */
async function fetchPreviewDocs(pace: () => Promise<void>, z: ZohoMcp, m: ZohoListedMail, messageId: string) {
  if (m.hasAttachment === "0") return;
  const [has] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.attachments).where(eq(schema.attachments.messageId, messageId));
  if ((has?.n ?? 0) > 0) return;
  try {
    const raw = await withBackoff(pace, () => getOriginal(z, m.messageId));
    await completeFromRaw(messageId, Buffer.from(raw, "utf8"));
  } catch (e) {
    if (e instanceof ZohoAuthError) throw e;
    console.warn(`[finder] mail ${m.messageId}: raw mail still unavailable, kept the preview (${(e as Error).message})`);
  }
}
