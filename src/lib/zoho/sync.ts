/**
 * Zoho Mail (free plan) sync through Zoho's MCP server — direct tool calls, no AI.
 *
 * 1. ZohoMail_list_mails, newest first, 200 a page, until mail older than the window
 *    (first run: 30 days; afterwards: everything since the last synced mail, with a 15-minute overlap).
 * 2. Skip ids already stored ("zoho:<messageId>").
 * 3. ZohoMail_get_mail_original for each new one → the same raw-mail parser IMAP uses
 *    (bodies, attachments, Message-ID threading, block rules), then AI sorting via onNew.
 */
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Account, MailFolder } from "@/db/schema";
import { audit } from "@/lib/audit";
import { pushToUsers } from "@/lib/push";
import { completeFromRaw, ingestRaw } from "@/lib/mail/raw";
import { storeMessage } from "@/lib/mail/store";
import { parseAddress } from "@/lib/google/parse";
import { ZohoAuthError, ZohoMcp } from "./mcp";
import { getOriginal, listFolders, listMails, type ZohoListedMail } from "./mail";

const BACKFILL_DAYS = 30;
const OVERLAP_MS = 15 * 60_000;
const PAGE = 200;
const MAX_PAGES = 30; // 6,000 mails per run at most; the rest follows on the next run
const FETCH_CONCURRENCY = 3;
const REPAIR_PER_RUN = 5;
/** how often moves made in Zoho webmail (archive, own folders, spam, trash) are picked up */
const FOLDER_CHECK_MS = 10 * 60_000;
/** marks a mail stored from the list preview only; later runs try to load the full mail again */
const PREVIEW_NOTE = "(Only a preview could be loaded from Zoho. Open this mail in Zoho Mail to see all of it.)";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The raw mail, with one more try on a dropped connection or a Zoho hiccup. */
async function fetchRaw(z: ZohoMcp, messageId: string) {
  try {
    return await getOriginal(z, messageId);
  } catch (err) {
    if (err instanceof ZohoAuthError) throw err;
    await sleep(1500);
    return getOriginal(z, messageId);
  }
}

export const zohoId = (messageId: string) => `zoho:${messageId}`;

export async function markZohoReconnect(account: Pick<Account, "id" | "email" | "status">, reason: string) {
  await db.update(schema.accounts).set({ status: "reconnect_needed", lastError: reason.slice(0, 500) }).where(eq(schema.accounts.id, account.id));
  if (account.status === "reconnect_needed") return;
  await audit("account.reconnect_needed", { target: account.email, details: { provider: "zoho_mcp" } });
  await pushToUsers({ title: "Reconnect Zoho", body: `${account.email}: Zoho sign-in expired. Tap to reconnect.`, url: "/accounts", tag: `reconnect-${account.id}` }, { ownersOnly: true }).catch(() => {});
}

async function mapLimit<T>(items: T[], limit: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

/** When the raw mail can't be fetched (too big, odd encoding), keep what the list gave us so it still shows up. */
export async function storeFromListing(account: Account, l: ZohoListedMail, receivedAt: Date, isRead = l.status === "1") {
  const from = parseAddress(l.fromAddress || l.sender || "");
  const summary = (l.summary ?? "").replace(/\s+/g, " ").trim();
  return storeMessage(
    account,
    {
      gmailId: zohoId(l.messageId),
      gmailThreadId: `zoho:t:${l.threadId || l.messageId}`,
      rfcMessageId: null,
      referencesHeader: null,
      replyTo: null,
      fromName: from.name ?? (l.sender && l.sender.toLowerCase() !== from.email ? l.sender : null),
      fromEmail: from.email,
      to: l.toAddress ?? null,
      cc: l.ccAddress && l.ccAddress !== "Not Provided" ? l.ccAddress : null,
      subject: l.subject ?? null,
      snippet: summary.slice(0, 200) || null,
      bodyText: `${summary}\n\n${PREVIEW_NOTE}`,
      bodyHtml: null,
      receivedAt,
      labels: ["INBOX", ...(isRead ? [] : ["UNREAD"])],
      attachments: [],
    },
    false,
    isRead,
  );
}

/** One Zoho sync per account at a time in this process (sync and backfill jobs both land here). */
const running = new Map<string, Promise<unknown>>();

export async function syncZohoAccount(accountId: string, onNew: (messageId: string) => Promise<void>) {
  const prev = running.get(accountId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => syncOnce(accountId, onNew));
  running.set(accountId, next);
  try {
    return await next;
  } finally {
    if (running.get(accountId) === next) running.delete(accountId);
  }
}

async function syncOnce(accountId: string, onNew: (messageId: string) => Promise<void>) {
  const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId));
  if (!account || account.status === "reconnect_needed") return { added: 0, skipped: true };
  const z = new ZohoMcp(account);

  const since = account.zohoCursor && account.backfillDoneAt ? account.zohoCursor - OVERLAP_MS : Date.now() - BACKFILL_DAYS * 86_400_000;
  try {
    // 1. list newest → older until we pass `since`
    const listed: ZohoListedMail[] = [];
    let pageToken: string | undefined;
    let complete = false;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await listMails(z, { limit: PAGE, pageToken });
      for (const m of r.messages) if (Number(m.receivedTime) >= since) listed.push(m);
      const oldest = Number(r.messages.at(-1)?.receivedTime ?? 0);
      pageToken = r.nextPageToken;
      if (!r.messages.length || oldest < since || !pageToken) {
        complete = true;
        break;
      }
    }

    // 2. store what we don't have yet
    const known = await knownIds(account.id, listed.map((m) => m.messageId));
    const { added, previewOnly } = await storeNew(account, z, listed.filter((m) => !known.has(zohoId(m.messageId))), onNew);

    // 3. every few minutes: folders and moves made in Zoho (archive, own folders, spam, trash)
    const folderOf = new Map(listed.filter((m) => m.folderId).map((m) => [zohoId(m.messageId), m.folderId!]));
    let folders = account.folders ?? [];
    let moved = 0;
    if (!account.foldersCheckedAt || Date.now() - account.foldersCheckedAt.getTime() > FOLDER_CHECK_MS) {
      const r = await checkFolders(account, z, onNew, folderOf);
      folders = r.folders;
      moved = r.imported;
    }
    // 4. record each mail's folder (and what moving there means in the app)
    const refiled = await applyFolders(account, folders, folderOf);

    // mails stored as a preview earlier (download failed): try the full mail again, a few per run
    const stillPreview = await repairPreviews(account, z);

    // the cursor only moves forward, and only when the whole window was listed
    const newest = Math.max(account.zohoCursor ?? 0, ...listed.map((m) => Number(m.receivedTime) || 0));
    await db
      .update(schema.accounts)
      .set({
        ...(complete ? { zohoCursor: newest || account.zohoCursor || Date.now() - BACKFILL_DAYS * 86_400_000, backfillDoneAt: account.backfillDoneAt ?? new Date() } : {}),
        lastSyncedAt: new Date(),
        status: "ok",
        lastError: stillPreview ? `${stillPreview} mail(s) could only be loaded as a preview so far; retrying on the next syncs` : null,
      })
      .where(eq(schema.accounts.id, account.id));
    return { added: added + moved, listed: listed.length, previewOnly, stillPreview, refiled, complete };
  } catch (err) {
    if (err instanceof ZohoAuthError) {
      await markZohoReconnect(account, err.message);
      return { added: 0, authFailed: true };
    }
    throw err;
  }
}

/** Retries the full download of preview-only mails. Returns how many are still preview-only. */
async function repairPreviews(account: Account, z: ZohoMcp) {
  const rows = await db
    .select({ id: schema.messages.id, gmailId: schema.messages.gmailId })
    .from(schema.messages)
    .where(and(eq(schema.messages.accountId, account.id), like(schema.messages.gmailId, "zoho:%"), like(schema.messages.bodyText, `%${PREVIEW_NOTE}`)))
    .limit(200);
  let left = rows.length;
  for (const r of rows.slice(0, REPAIR_PER_RUN)) {
    try {
      await completeFromRaw(r.id, Buffer.from(await fetchRaw(z, r.gmailId.slice("zoho:".length)), "utf8"));
      left--;
      console.log(`[zoho] ${account.email}: loaded the full mail for ${r.gmailId}`);
    } catch (err) {
      if (err instanceof ZohoAuthError) throw err;
      console.error(`[zoho] ${account.email}: ${r.gmailId} still preview-only: ${(err as Error).message}`);
    }
  }
  return left;
}

async function knownIds(accountId: string, messageIds: string[]) {
  const ids = [...new Set(messageIds)].map(zohoId);
  const known = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db
      .select({ g: schema.messages.gmailId })
      .from(schema.messages)
      .where(and(eq(schema.messages.accountId, accountId), inArray(schema.messages.gmailId, ids.slice(i, i + 500))));
    for (const r of rows) known.add(r.g);
  }
  return known;
}

/** Downloads and stores new mails (oldest first, so a run that stops halfway still leaves a sensible inbox). */
async function storeNew(account: Account, z: ZohoMcp, mails: ZohoListedMail[], onNew: (messageId: string) => Promise<void>) {
  const fresh = [...new Map(mails.map((m) => [m.messageId, m])).values()].sort((a, b) => Number(a.receivedTime) - Number(b.receivedTime));
  let added = 0;
  let previewOnly = 0;
  await mapLimit(fresh, FETCH_CONCURRENCY, async (m) => {
    const receivedAt = new Date(Number(m.receivedTime) || Date.now());
    let id: string | null;
    try {
      const raw = await fetchRaw(z, m.messageId);
      id = await ingestRaw(account, { id: zohoId(m.messageId), source: Buffer.from(raw, "utf8"), isRead: m.status === "1", receivedAt, threadPrefix: "zoho:" });
    } catch (err) {
      if (err instanceof ZohoAuthError) throw err;
      console.error(`[zoho] ${account.email} mail ${m.messageId}: ${(err as Error).message}`);
      id = await storeFromListing(account, m, receivedAt);
      previewOnly++;
    }
    if (id) {
      added++;
      await onNew(id);
    }
  });
  return { added, previewOnly };
}

/**
 * Refreshes the folder list and looks at the newest mails of each folder that matters, so mail moved in
 * Zoho webmail lands in the right place here. Recent mail found only in Archive or an own folder is fetched.
 */
async function checkFolders(account: Account, z: ZohoMcp, onNew: (messageId: string) => Promise<void>, folderOf: Map<string, string>) {
  const folders = await listFolders(z);
  await db.update(schema.accounts).set({ folders, foldersCheckedAt: new Date() }).where(eq(schema.accounts.id, account.id));
  const window = Date.now() - BACKFILL_DAYS * 86_400_000;
  const toFetch: ZohoListedMail[] = [];
  const readInZoho: string[] = [];
  for (const f of folders.filter((x) => x.kind !== "other")) {
    const { messages } = await listMails(z, { limit: PAGE, folderId: f.id });
    const known = await knownIds(account.id, messages.map((m) => m.messageId));
    for (const m of messages) {
      folderOf.set(zohoId(m.messageId), f.id);
      if (m.status === "1" && known.has(zohoId(m.messageId))) readInZoho.push(zohoId(m.messageId));
      // spam / trash are only followed for mail we already have; everything else within the window is fetched
      if (!known.has(zohoId(m.messageId)) && f.kind !== "spam" && f.kind !== "trash" && Number(m.receivedTime) >= window) toFetch.push(m);
    }
  }
  // read in Zoho webmail → read here too (the other way round is pushed at once by the mail-action job)
  for (let i = 0; i < readInZoho.length; i += 500) {
    await db
      .update(schema.messages)
      .set({ isRead: true })
      .where(and(eq(schema.messages.accountId, account.id), eq(schema.messages.isRead, false), inArray(schema.messages.gmailId, readInZoho.slice(i, i + 500))));
  }
  const { added } = await storeNew(account, z, toFetch, onNew);
  return { folders, imported: added };
}

/**
 * Saves each mail's folder. A move into Spam or Trash hides the mail.
 */
async function applyFolders(account: Account, folders: MailFolder[], folderOf: Map<string, string>) {
  if (!folderOf.size) return 0;
  const kind = new Map(folders.map((f) => [f.id, f.kind]));
  const ids = [...folderOf.keys()];
  const current: { id: string; g: string; folder: string | null; threadId: string }[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    current.push(
      ...(await db
        .select({ id: schema.messages.id, g: schema.messages.gmailId, folder: schema.messages.folder, threadId: schema.messages.threadId })
        .from(schema.messages)
        .where(and(eq(schema.messages.accountId, account.id), inArray(schema.messages.gmailId, ids.slice(i, i + 500))))),
    );
  }
  const changed = current.filter((r) => r.folder !== folderOf.get(r.g));
  for (const r of changed) {
    const to = folderOf.get(r.g)!;
    const toKind = kind.get(to);
    const bin = toKind === "spam" ? "SPAM" : toKind === "trash" ? "TRASH" : null;
    await db
      .update(schema.messages)
      .set({ folder: to, ...(bin ? { labels: sql`array(select distinct unnest(${schema.messages.labels} || array[${bin}]::text[]))` } : {}) })
      .where(eq(schema.messages.id, r.id));
  }
  return changed.length;
}
