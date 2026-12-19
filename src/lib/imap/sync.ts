import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Account, MailFolder } from "@/db/schema";
import { audit } from "@/lib/audit";
import { pushToUsers } from "@/lib/push";
import { ingestRaw } from "@/lib/mail/raw";
import { refreshThreadPointers } from "@/lib/mail/store";
import { deleteOpenTasksForMessages } from "@/lib/taskCleanup";
import { accountImap, imapClient, isAuthFail } from "./client";

const BACKFILL_DAYS = 30;
const BATCH = 50;

export async function markAuthFailure(account: Account) {
  if (account.status === "reconnect_needed") return;
  await db.update(schema.accounts).set({ status: "reconnect_needed", lastError: "Mail server rejected the password. Update it on the Accounts page." }).where(eq(schema.accounts.id, account.id));
  await audit("account.reconnect_needed", { target: account.email });
  await pushToUsers({ title: "Password needed", body: `${account.email}: the mail server rejected the saved password.`, url: "/accounts", tag: `reconnect-${account.id}` }, { ownersOnly: true }).catch(() => {});
}

/**
 * Pull new mail from INBOX: on first run the last 30 days, afterwards every UID above the last one seen.
 * If the server resets UIDVALIDITY, re-pull the last 2 days (mails already stored are skipped by Message-ID).
 */
const running = new Map<string, Promise<unknown>>();

/** One IMAP sync per account at a time (sync and backfill jobs both land here). */
export async function syncImapAccount(accountId: string, onNew: (messageId: string) => Promise<void>) {
  const prev = running.get(accountId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => syncImapOnce(accountId, onNew));
  running.set(accountId, next);
  try {
    return await next;
  } finally {
    if (running.get(accountId) === next) running.delete(accountId);
  }
}

async function syncImapOnce(accountId: string, onNew: (messageId: string) => Promise<void>) {
  const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId));
  if (!account || account.status === "reconnect_needed") return { added: 0, skipped: true };
  const { settings, password } = accountImap(account);
  const client = imapClient(settings, password);
  try {
    await client.connect();
  } catch (err) {
    if (isAuthFail(err)) {
      await markAuthFailure(account);
      return { added: 0, authFailed: true };
    }
    throw err;
  }

  let added = 0;
  let inbox: { uidValidity: bigint; top: number } | null = null;
  try {
    const lock = await client.getMailboxLock("INBOX");
    try {
      const mb = client.mailbox;
      if (!mb) throw new Error("INBOX not available");
      const uidValidity = BigInt(mb.uidValidity);
      const fresh = !account.imapUidValidity || account.imapUidValidity !== uidValidity || !account.backfillDoneAt;
      const since = new Date(Date.now() - (account.backfillDoneAt ? 2 : BACKFILL_DAYS) * 86_400_000);
      const uids = fresh
        ? ((await client.search({ since }, { uid: true })) || [])
        : ((await client.search({ uid: `${Number(account.imapLastUid ?? BigInt(0)) + 1}:*` }, { uid: true })) || []).filter((u) => u > Number(account.imapLastUid ?? BigInt(0)));

      // after a fresh pull (first run or UIDVALIDITY reset) everything below uidNext is already handled
      let maxUid = fresh ? Math.max(0, Number(mb.uidNext ?? 1) - 1) : Number(account.imapLastUid ?? BigInt(0));
      for (let i = 0; i < uids.length; i += BATCH) {
        const range = uids.slice(i, i + BATCH).join(",");
        for await (const msg of client.fetch(range, { uid: true, flags: true, source: true, internalDate: true }, { uid: true })) {
          if (!msg.source) continue;
          const id = await ingestRaw(account, {
            id: `imap:${uidValidity}:${msg.uid}`,
            source: msg.source,
            isRead: (msg.flags ?? new Set()).has("\\Seen"),
            receivedAt: msg.internalDate ? new Date(msg.internalDate) : undefined,
            threadPrefix: "imap:",
          });
          maxUid = Math.max(maxUid, msg.uid);
          if (id) {
            added++;
            await onNew(id);
          }
        }
      }
      await db
        .update(schema.accounts)
        .set({ imapUidValidity: uidValidity, imapLastUid: BigInt(maxUid), backfillDoneAt: account.backfillDoneAt ?? new Date(), lastSyncedAt: new Date(), status: "ok", lastError: null })
        .where(eq(schema.accounts.id, account.id));
      inbox = { uidValidity, top: maxUid };
      // changes made in other mail apps (read / unread / deleted / moved away) → this app; never fails the sync
      await reconcileInbox(account, client, uidValidity).catch((e) => console.error("[imap-reconcile]", account.email, (e as Error)?.message ?? e));
    } finally {
      lock.release();
    }
    // history of INBOX and every other folder, outside the INBOX lock (it locks each folder itself);
    // never fails the sync job
    if (inbox) await pullHistory(account, client, inbox.uidValidity, inbox.top).catch((e) => console.error("[imap-history]", account.email, (e as Error)?.message ?? e));
  } finally {
    await client.logout().catch(() => {});
  }
  return { added };
}

/**
 * bring mail we already stored in line with the server. New-UID sync alone never notices that a mail was read,
 * marked unread, deleted or moved in another mail app. Called with INBOX locked.
 *
 * Only INBOX mail ("imap:<uidvalidity>:<uid>", folder = null) of the current UIDVALIDITY is touched; mail the app moved
 * to another folder has an "imapf:" id, and mail binned in the app (TRASH, waiting out Undo / already moved) is left alone.
 *  - \Seen differs from is_read → is_read + UNREAD label follow the server
 *  - UID no longer in INBOX → DELETED label (same as Gmail: out of every list, row kept for drafts / audit)
 */
async function reconcileInbox(account: Account, client: ImapClient, uidValidity: bigint) {
  const prefix = `imap:${uidValidity}:`;
  const rows = await db
    .select({ id: schema.messages.id, gmailId: schema.messages.gmailId, isRead: schema.messages.isRead, labels: schema.messages.labels })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.accountId, account.id),
        isNull(schema.messages.folder),
        eq(schema.messages.isOutgoing, false),
        sql`starts_with(${schema.messages.gmailId}, ${prefix})`,
        sql`not (${schema.messages.labels} && array['DELETED','TRASH']::text[])`,
      ),
    );
  if (!rows.length) return;

  // two compact UID lists instead of fetching flags of every mail
  const all = await client.search({ all: true }, { uid: true });
  const seenList = await client.search({ seen: true }, { uid: true });
  if (!all || !seenList) return;
  const onServer = new Set(all);
  const seen = new Set(seenList);

  // a server answering with an empty INBOX while we hold many mails is far more likely a glitch than a real clean-out
  const suspicious = onServer.size === 0 && rows.length > 10;

  const gone: string[] = [];
  const nowRead: string[] = [];
  const nowUnread: string[] = [];
  for (const r of rows) {
    const uid = Number(r.gmailId.slice(prefix.length));
    if (!Number.isInteger(uid)) continue;
    if (!onServer.has(uid)) {
      if (!suspicious) gone.push(r.id);
    } else if (seen.has(uid) && !r.isRead) nowRead.push(r.id);
    else if (!seen.has(uid) && r.isRead) nowUnread.push(r.id);
  }

  for (let i = 0; i < nowRead.length; i += 500) {
    await db
      .update(schema.messages)
      .set({ isRead: true, labels: sql`array_remove(${schema.messages.labels}, 'UNREAD')` })
      .where(inArray(schema.messages.id, nowRead.slice(i, i + 500)));
  }
  for (let i = 0; i < nowUnread.length; i += 500) {
    await db
      .update(schema.messages)
      .set({ isRead: false, labels: sql`array_append(array_remove(${schema.messages.labels}, 'UNREAD'), 'UNREAD')` })
      .where(inArray(schema.messages.id, nowUnread.slice(i, i + 500)));
  }
  for (let i = 0; i < gone.length; i += 500) {
    await db
      .update(schema.messages)
      .set({ labels: ["DELETED"] })
      .where(inArray(schema.messages.id, gone.slice(i, i + 500)));
  }
  await deleteOpenTasksForMessages(gone); // deleted in another mail app: its task goes too
  if (nowRead.length || nowUnread.length || gone.length) {
    console.log("[imap-reconcile]", account.email, `read=${nowRead.length} unread=${nowUnread.length} gone=${gone.length}`);
  }
}

/*
 * full mailbox history for IMAP accounts (the regular sync only pulls the last 30 days of INBOX).
 *
 * INBOX: walks every UID from the top down (UID order is not date order), skips mail already stored, stores the rest
 * as "imap:<uidvalidity>:<uid>" (same ids as the regular sync, so read/trash actions work on them).
 *
 * Other folders (Sent, Archive, own folders, Spam, Trash): same walk per folder, plus new mail above the folder's top
 * UID on later runs. Stored as "imapf:<path>:<uidvalidity>:<uid>" so the app's IMAP actions (which act on INBOX UIDs)
 * never touch them. Folder mapping follows the Zoho model: messages.folder = folder path, accounts.folders lists them
 * for the sidebar; Sent → the owner's own sent mail;
 * Spam / Trash → hidden with the SPAM / TRASH label. Drafts are skipped.
 *
 * Old mail is stored WITHOUT onNew: no AI sorting, billing extraction or push. Progress per folder in app_settings
 * (`imap_history:<accountId>` for INBOX, `imap_history:<accountId>:<path>` for the others) so restarts and job expiry
 * resume. One account at a time, ~75 s per run; skips mails > 30 MB; pauses while FILES_DIR has < 5 GB free.
 */
const HISTORY_BUDGET_MS = 75_000;
const HISTORY_BATCH = 25;
const HISTORY_MAX_BYTES = 30 * 1024 * 1024; // larger mails are skipped (worker mem_limit is 512m)
const HISTORY_MIN_FREE = 5 * 1024 ** 3;
let historyBusy = false;

type HistoryState = { uidValidity: string; top?: number; next: number; stored: number; existing: number; skippedBig: number; failed: number; done: boolean; total?: number; updatedAt?: string };
type Kind = "inbox" | "sent" | "archive" | "custom" | "spam" | "trash" | "drafts";
type ImapClient = ReturnType<typeof imapClient>;

async function loadState(key: string): Promise<HistoryState | null> {
  const [row] = await db.select({ v: schema.appSettings.value }).from(schema.appSettings).where(eq(schema.appSettings.key, key));
  try {
    return row ? (JSON.parse(row.v) as HistoryState) : null;
  } catch {
    return null;
  }
}

async function saveState(key: string, s: HistoryState) {
  const value = JSON.stringify({ ...s, updatedAt: new Date().toISOString() });
  await db.insert(schema.appSettings).values({ key, value }).onConflictDoUpdate({ target: schema.appSettings.key, set: { value, updatedAt: new Date() } });
}

function kindOf(path: string, name: string, specialUse?: string): Kind {
  if (path.toUpperCase() === "INBOX") return "inbox";
  if (specialUse === "\\Sent" || /^sent( items| mail| messages)?$/i.test(name)) return "sent";
  if (specialUse === "\\Drafts" || /^drafts?$/i.test(name)) return "drafts";
  if (specialUse === "\\Junk" || /^(spam|junk( e-?mail)?|bulk mail)$/i.test(name)) return "spam";
  if (specialUse === "\\Trash" || /^(trash|bin|deleted( items| messages)?)$/i.test(name)) return "trash";
  if (specialUse === "\\Archive" || /^archives?$/i.test(name)) return "archive";
  return "custom";
}

/** folder list → accounts.folders (sidebar); INBOX itself is not listed (its mail has folder = null). */
export async function refreshImapFolders(account: Pick<Account, "id" | "folders">, client: ImapClient) {
  const boxes = (await client.list()).filter((b) => !b.flags?.has("\\Noselect") && !b.flags?.has("\\NonExistent"));
  const folders = boxes.map((b) => {
    const name = b.path.toUpperCase().startsWith("INBOX" + (b.delimiter ?? ".")) ? b.path.slice(6) : b.path;
    return { path: b.path, name, kind: kindOf(b.path, name, b.specialUse) };
  });
  const listed: MailFolder[] = folders
    .filter((f) => f.kind !== "inbox")
    .map((f) => ({ id: f.path, name: f.name, type: f.kind, kind: f.kind === "sent" || f.kind === "drafts" ? "other" : f.kind }));
  if (JSON.stringify(listed) !== JSON.stringify(account.folders ?? [])) {
    await db.update(schema.accounts).set({ folders: listed, foldersCheckedAt: new Date() }).where(eq(schema.accounts.id, account.id));
  }
  return folders;
}

async function pullHistory(account: Account, client: ImapClient, inboxValidity: bigint, inboxTop: number) {
  if (historyBusy) return;
  const { statfs } = await import("node:fs/promises");
  const { filesDir } = await import("@/lib/files");
  const fs = await statfs(filesDir());
  if (fs.bavail * fs.bsize < HISTORY_MIN_FREE) {
    console.warn("[imap-history] paused: less than 5 GB free in FILES_DIR");
    return;
  }
  historyBusy = true;
  const deadline = Date.now() + HISTORY_BUDGET_MS;
  try {
    const folders = await refreshImapFolders(account, client);

    const order: Kind[] = ["inbox", "sent", "archive", "custom", "spam", "trash"];
    const todo = folders.filter((f) => f.kind !== "drafts").sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    for (const f of todo) {
      if (Date.now() > deadline) break;
      try {
        await pullFolder(account, client, f.path, f.kind, deadline, f.kind === "inbox" ? { uidValidity: inboxValidity, top: inboxTop } : null);
      } catch (e) {
        console.error("[imap-history]", account.email, f.path, (e as Error)?.message ?? e);
      }
    }
  } finally {
    historyBusy = false;
  }
}

async function pullFolder(account: Account, client: ImapClient, path: string, kind: Kind, deadline: number, inbox: { uidValidity: bigint; top: number } | null) {
  const key = inbox ? `imap_history:${account.id}` : `imap_history:${account.id}:${path}`;
  let st = await loadState(key);
  const lock = await client.getMailboxLock(path, { readOnly: true });
  try {
    const mb = client.mailbox;
    if (!mb) return;
    const uidValidity = BigInt(mb.uidValidity);
    const top = inbox ? inbox.top : Math.max(0, Number(mb.uidNext ?? 1) - 1);
    if (!st || st.uidValidity !== String(uidValidity)) {
      st = { uidValidity: String(uidValidity), top, next: top, stored: 0, existing: 0, skippedBig: 0, failed: 0, done: false };
    }
    st.total = mb.exists;
    const idOf = (u: number) => (inbox ? `imap:${uidValidity}:${u}` : `imapf:${path}:${uidValidity}:${u}`);

    // new mail in this folder since the last run (INBOX: the regular sync does this)
    if (!inbox && (st.top ?? 0) < top) {
      const above = ((await client.search({ uid: `${(st.top ?? 0) + 1}:*` }, { uid: true })) || []).filter((u) => u > (st!.top ?? 0)).sort((a, b) => a - b);
      for (let i = 0; i < above.length && Date.now() < deadline; i += HISTORY_BATCH) {
        const chunk = above.slice(i, i + HISTORY_BATCH);
        await storeChunk(account, client, chunk, idOf, kind, path, st);
        st.top = chunk[chunk.length - 1];
        await saveState(key, st);
      }
      if (Date.now() >= deadline) return;
      st.top = Math.max(st.top ?? 0, top);
    }

    // history: top-down from the cursor
    if (!st.done) {
      const all = st.next < 1 ? [] : ((await client.search({ uid: `1:${st.next}` }, { uid: true })) || []).filter((u) => u <= st!.next).sort((a, b) => b - a);
      for (let i = 0; i < all.length && Date.now() < deadline; i += HISTORY_BATCH) {
        const chunk = all.slice(i, i + HISTORY_BATCH);
        await storeChunk(account, client, chunk, idOf, kind, path, st);
        st.next = chunk[chunk.length - 1] - 1; // past this chunk, even when some mails failed
        await saveState(key, st);
      }
      if (!all.length || st.next < 1 || st.next < all[all.length - 1]) {
        st.done = true;
        st.next = 0;
        console.log("[imap-history] done", account.email, path, `stored=${st.stored} existing=${st.existing} big=${st.skippedBig} failed=${st.failed} total=${st.total}`);
      }
    }
    await saveState(key, st);
    if (!st.done) console.log("[imap-history]", account.email, path, `next=${st.next} stored=${st.stored} existing=${st.existing} big=${st.skippedBig} failed=${st.failed} total=${st.total}`);
  } finally {
    lock.release();
  }
}

async function storeChunk(account: Account, client: ImapClient, chunk: number[], idOf: (u: number) => string, kind: Kind, path: string, st: HistoryState) {
  const ids = chunk.map(idOf);
  const have = new Set(
    (await db.select({ g: schema.messages.gmailId }).from(schema.messages).where(and(eq(schema.messages.accountId, account.id), inArray(schema.messages.gmailId, ids)))).map((r) => r.g),
  );
  const todo = chunk.filter((u) => !have.has(idOf(u)));
  st.existing += chunk.length - todo.length;
  if (!todo.length) return;
  const sizes = new Map<number, number>();
  for await (const m of client.fetch(todo.join(","), { uid: true, size: true }, { uid: true })) sizes.set(m.uid, m.size ?? 0);
  const small = todo.filter((u) => (sizes.get(u) ?? 0) <= HISTORY_MAX_BYTES);
  for (const u of todo) {
    if (!small.includes(u)) {
      st.skippedBig++;
      console.warn("[imap-history] skipped big mail", account.email, path, u, sizes.get(u));
    }
  }
  if (!small.length) return;
  for await (const msg of client.fetch(small.join(","), { uid: true, flags: true, source: true, internalDate: true }, { uid: true })) {
    if (!msg.source) {
      st.failed++;
      continue;
    }
    try {
      const gid = idOf(msg.uid);
      await ingestRaw(account, {
        id: gid,
        source: msg.source,
        isRead: (msg.flags ?? new Set()).has("\\Seen"),
        receivedAt: msg.internalDate ? new Date(msg.internalDate) : undefined,
        threadPrefix: "imap:",
        outgoing: kind === "sent",
      });
      const [row] = await db
        .select({ id: schema.messages.id, threadId: schema.messages.threadId })
        .from(schema.messages)
        .where(and(eq(schema.messages.accountId, account.id), eq(schema.messages.gmailId, gid)));
      if (!row) {
        st.existing++; // same Message-ID already stored (e.g. the INBOX copy, or a mail the app sent itself)
        continue;
      }
      st.stored++;
      if (kind !== "inbox") await fileInFolder(row.id, row.threadId, kind, path);
    } catch (e) {
      st.failed++;
      console.error("[imap-history] failed", account.email, path, msg.uid, (e as Error)?.message ?? e);
    }
  }
}

async function fileInFolder(messageId: string, threadId: string, kind: Kind, path: string) {
  const bin = kind === "spam" ? "SPAM" : kind === "trash" ? "TRASH" : null;
  await db
    .update(schema.messages)
    .set({ folder: path, ...(bin ? { labels: sql`array(select distinct unnest(${schema.messages.labels} || array[${bin}]::text[]))` } : {}) })
    .where(eq(schema.messages.id, messageId));
  if (bin) await refreshThreadPointers(threadId);
}
