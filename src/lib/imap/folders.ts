import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Account, MailFolder } from "@/db/schema";
import { visibleAccounts, type Viewer } from "@/lib/access";
import { audit } from "@/lib/audit";
import { refreshThreadPointers } from "@/lib/mail/store";
import { parseFolderId } from "@/lib/mail/actions";
import { accountImap, imapClient } from "./client";
import { refreshImapFolders } from "./sync";

/**
 * folders of an IMAP inbox — move conversations between them, and create / rename / delete own folders.
 * Works on the mail server first, then keeps the app's copy in step: messages.folder (null = INBOX) and the stored id
 * ("imap:<uidvalidity>:<uid>" in INBOX, "imapf:<path>:<uidvalidity>:<uid>" elsewhere), so read / delete keep working.
 * Gmail has labels instead (the app's own labels cover that); Zoho is not supported here.
 */
export class FolderError extends Error {}

export const INBOX = "INBOX";
/** Folders the server or mail apps rely on: never renamed or deleted here. */
const SYSTEM_TYPES = ["inbox", "sent", "drafts", "trash", "spam", "archive"];
/** Where mail can be moved to (not Sent / Drafts). */
export const movable = (f: MailFolder) => f.type !== "sent" && f.type !== "drafts";
export const editable = (f: MailFolder) => !SYSTEM_TYPES.includes(f.type);

type ImapClient = ReturnType<typeof imapClient>;

async function imapAccount(accountId: string, viewer?: Viewer) {
  const [row] = await db
    .select({ a: schema.accounts })
    .from(schema.accounts)
    .where(and(eq(schema.accounts.id, accountId), viewer ? visibleAccounts(viewer) : undefined));
  if (!row) throw new FolderError("Inbox not found");
  if (row.a.provider !== "imap") throw new FolderError("Folders can be changed for IMAP inboxes only. Gmail uses labels.");
  if (row.a.status !== "ok") throw new FolderError("This inbox needs its password again (Settings › Inboxes).");
  return row.a;
}

async function withClient<T>(account: Account, fn: (c: ImapClient) => Promise<T>) {
  const { settings, password } = accountImap(account);
  const client = imapClient(settings, password);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
}

function cleanName(name: string) {
  const n = name.trim().replace(/\s+/g, " ");
  if (!n) throw new FolderError("Give the folder a name");
  if (n.length > 60) throw new FolderError("Keep the name under 60 characters");
  if (/[*%/\\."]/.test(n) || /[\x00-\x1f]/.test(n)) throw new FolderError('A folder name can\'t contain * % / \\ . or "');
  if (/^inbox$/i.test(n)) throw new FolderError("That name is taken by the Inbox");
  return n;
}

const folderOf = (account: Account, path: string) => (account.folders ?? []).find((f) => f.id === path);

// ---------- folder CRUD ----------

export async function createFolder(viewer: Viewer, accountId: string, rawName: string) {
  const account = await imapAccount(accountId, viewer);
  const name = cleanName(rawName);
  return withClient(account, async (c) => {
    const ns = c.namespace;
    const delim = ns?.delimiter || ".";
    // most hosts (cPanel, Hostinger…) keep own folders under "INBOX."; follow the server's personal namespace
    const path = `${ns?.prefix ?? ""}${name}`;
    const boxes = await c.list();
    if (boxes.some((b) => b.path.toLowerCase() === path.toLowerCase() || b.name.toLowerCase() === name.toLowerCase())) throw new FolderError(`There is already a folder called “${name}”`);
    const res = await c.mailboxCreate(path);
    await refreshImapFolders(account, c);
    await audit("folder.create", { userId: viewer.id, target: account.email, details: { path: res.path, delim } });
    return { path: res.path, name };
  });
}

export async function renameFolder(viewer: Viewer, accountId: string, path: string, rawName: string) {
  const account = await imapAccount(accountId, viewer);
  const f = folderOf(account, path);
  if (!f) throw new FolderError("Folder not found. Refresh the page.");
  if (!editable(f)) throw new FolderError(`“${f.name}” is a system folder and can't be renamed`);
  const name = cleanName(rawName);
  return withClient(account, async (c) => {
    const boxes = await c.list();
    const box = boxes.find((b) => b.path === path);
    if (!box) throw new FolderError("That folder is no longer on the mail server");
    const delim = box.delimiter || ".";
    const parent = path.includes(delim) ? path.slice(0, path.lastIndexOf(delim) + 1) : "";
    const newPath = `${parent}${name}`;
    if (newPath === path) return { path, name };
    if (boxes.some((b) => b.path.toLowerCase() === newPath.toLowerCase())) throw new FolderError(`There is already a folder called “${name}”`);
    const before = await c.status(path, { uidValidity: true });
    await c.mailboxRename(path, newPath);
    const after = await c.status(newPath, { uidValidity: true });

    // the app's copy: this folder and any folders inside it
    const rows = await db
      .select({ id: schema.messages.id, gmailId: schema.messages.gmailId, folder: schema.messages.folder, mid: schema.messages.rfcMessageId })
      .from(schema.messages)
      .where(and(eq(schema.messages.accountId, account.id), sql`(${schema.messages.folder} = ${path} or starts_with(${schema.messages.folder}, ${path + delim}))`));
    const sameIds = before && after && before.uidValidity === after.uidValidity;
    for (const r of rows) {
      const folder = newPath + r.folder!.slice(path.length);
      const p = parseFolderId(r.gmailId);
      const gmailId = p && sameIds ? `imapf:${folder}:${p.uidValidity}:${p.uid}` : r.gmailId;
      await db.update(schema.messages).set({ folder, gmailId }).where(eq(schema.messages.id, r.id)).catch(() => db.update(schema.messages).set({ folder }).where(eq(schema.messages.id, r.id)));
    }
    if (!sameIds && rows.length) await remapByMessageId(c, account, newPath, rows.filter((r) => r.folder === path));
    // folder history restarts under the new name (mail already stored is recognised, not fetched again)
    await db.delete(schema.appSettings).where(sql`${schema.appSettings.key} = ${`imap_history:${account.id}:${path}`} or starts_with(${schema.appSettings.key}, ${`imap_history:${account.id}:${path}${delim}`})`);
    await refreshImapFolders(account, c);
    await audit("folder.rename", { userId: viewer.id, target: account.email, details: { from: path, to: newPath, mails: rows.length } });
    return { path: newPath, name };
  });
}

export async function deleteFolder(viewer: Viewer, accountId: string, path: string) {
  const account = await imapAccount(accountId, viewer);
  const f = folderOf(account, path);
  if (!f) throw new FolderError("Folder not found. Refresh the page.");
  if (!editable(f)) throw new FolderError(`“${f.name}” is a system folder and can't be deleted`);
  return withClient(account, async (c) => {
    const boxes = await c.list();
    const box = boxes.find((b) => b.path === path);
    if (box) {
      const delim = box.delimiter || ".";
      if (boxes.some((b) => b.path.startsWith(path + delim))) throw new FolderError(`“${f.name}” has folders inside it. Delete those first.`);
      const st = await c.status(path, { messages: true });
      const n = st ? (st.messages ?? 0) : 0;
      if (n > 0) throw new FolderError(`“${f.name}” still has ${n} ${n === 1 ? "mail" : "mails"}. Move or delete them first.`);
      await c.mailboxDelete(path);
    }
    // anything the app still lists there is gone from the server: keep it out of every list
    await db
      .update(schema.messages)
      .set({ folder: null, labels: sql`array(select distinct unnest(${schema.messages.labels} || array['DELETED']::text[]))` })
      .where(and(eq(schema.messages.accountId, account.id), eq(schema.messages.folder, path)));
    await db.delete(schema.appSettings).where(eq(schema.appSettings.key, `imap_history:${account.id}:${path}`));
    await refreshImapFolders(account, c);
    await audit("folder.delete", { userId: viewer.id, target: account.email, details: { path } });
    return { ok: true };
  });
}

/** Re-reads the folder's live list and refreshes accounts.folders (e.g. after changes in another mail app). */
export async function reloadFolders(viewer: Viewer, accountId: string) {
  const account = await imapAccount(accountId, viewer);
  await withClient(account, (c) => refreshImapFolders(account, c));
  const [a] = await db.select({ folders: schema.accounts.folders }).from(schema.accounts).where(eq(schema.accounts.id, account.id));
  return a?.folders ?? [];
}

// ---------- move ----------

type Loc = { path: string; uidValidity: string; uid: number };

/** Where a stored message lives on the server, from its stored id. */
function locate(account: Account, gmailId: string): Loc | null {
  if (gmailId.startsWith("imap:")) {
    const [, uv, uid] = gmailId.split(":");
    if (!account.imapUidValidity || uv !== account.imapUidValidity.toString() || !/^\d+$/.test(uid ?? "")) return null;
    return { path: INBOX, uidValidity: uv, uid: Number(uid) };
  }
  const p = parseFolderId(gmailId);
  return p ? { path: p.path, uidValidity: p.uidValidity, uid: Number(p.uid) } : null;
}

const idFor = (path: string, uidValidity: string | bigint, uid: number) => (path === INBOX ? `imap:${uidValidity}:${uid}` : `imapf:${path}:${uidValidity}:${uid}`);

/** Without UIDPLUS the server doesn't say the new UIDs: find the moved mails in the folder by Message-ID. */
async function remapByMessageId(c: ImapClient, account: Account, path: string, rows: { id: string; mid: string | null }[]) {
  const lock = await c.getMailboxLock(path, { readOnly: true });
  try {
    const uv = c.mailbox ? String(c.mailbox.uidValidity) : "";
    for (const r of rows) {
      if (!r.mid || !uv) continue;
      const hits = (await c.search({ header: { "message-id": r.mid } }, { uid: true })) || [];
      if (!hits.length) continue;
      await db
        .update(schema.messages)
        .set({ gmailId: idFor(path, uv, Math.max(...hits)) })
        .where(eq(schema.messages.id, r.id))
        .catch(() => {});
    }
  } finally {
    lock.release();
  }
}

/**
 * Moves whole conversations (the mail they received; your sent copies stay in Sent) to `target` on the server.
 * target: "INBOX" or a folder path from accounts.folders. Only conversations of `accountId` the viewer can see.
 */
export async function moveThreads(viewer: Viewer, accountId: string, threadIds: string[], target: string) {
  const account = await imapAccount(accountId, viewer);
  const dest = target === INBOX ? null : folderOf(account, target);
  if (target !== INBOX && (!dest || !movable(dest))) throw new FolderError("Pick a folder of this inbox");
  const rows = threadIds.length
    ? await db
        .select({ id: schema.messages.id, threadId: schema.messages.threadId, gmailId: schema.messages.gmailId, folder: schema.messages.folder, mid: schema.messages.rfcMessageId, labels: schema.messages.labels })
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.accountId, account.id),
            inArray(schema.messages.threadId, threadIds),
            eq(schema.messages.isOutgoing, false),
            sql`not (${schema.messages.labels} && array['DELETED']::text[])`,
          ),
        )
    : [];
  // TRASH on mail outside a Trash folder = deleted in the app, waiting out Undo: leave those alone
  const binPaths = new Set((account.folders ?? []).filter((f) => f.type === "trash").map((f) => f.id));
  const todo = rows.filter((r) => (r.folder ?? INBOX) !== target && (!r.labels.includes("TRASH") || binPaths.has(r.folder ?? "")));
  if (!todo.length) return { moved: 0, skipped: 0, threads: 0 };

  // group by where they are now
  const groups = new Map<string, { uidValidity: string; rows: (typeof todo[number] & { uid: number })[] }>();
  let skipped = 0;
  for (const r of todo) {
    const loc = locate(account, r.gmailId);
    if (!loc) {
      skipped++;
      continue;
    }
    const g = groups.get(loc.path) ?? { uidValidity: loc.uidValidity, rows: [] };
    if (g.uidValidity !== loc.uidValidity) {
      skipped++;
      continue;
    }
    g.rows.push({ ...r, uid: loc.uid });
    groups.set(loc.path, g);
  }

  const bin = dest?.type === "trash" ? "TRASH" : dest?.type === "spam" ? "SPAM" : null;
  let moved = 0;
  await withClient(account, async (c) => {
    const unmapped: { id: string; mid: string | null }[] = [];
    for (const [path, g] of groups) {
      const lock = await c.getMailboxLock(path);
      let res: Awaited<ReturnType<ImapClient["messageMove"]>> = false;
      try {
        if (!c.mailbox || String(c.mailbox.uidValidity) !== g.uidValidity) {
          skipped += g.rows.length; // the folder was reset on the server: these UIDs could be other mails
          continue;
        }
        res = await c.messageMove(g.rows.map((r) => r.uid).join(","), target, { uid: true });
      } finally {
        lock.release();
      }
      if (!res) {
        skipped += g.rows.length;
        continue;
      }
      for (const r of g.rows) {
        const newUid = res.uidMap?.get(r.uid);
        const gmailId = newUid && res.uidValidity ? idFor(target, res.uidValidity, newUid) : r.gmailId;
        if (!newUid) unmapped.push({ id: r.id, mid: r.mid });
        const labels = sql`array(select distinct x from unnest(array_remove(array_remove(${schema.messages.labels}, 'SPAM'), 'TRASH') || ${bin ? sql`array[${bin}]::text[]` : sql`array[]::text[]`}) x)`;
        await db
          .update(schema.messages)
          .set({ folder: target === INBOX ? null : target, gmailId, labels })
          .where(eq(schema.messages.id, r.id))
          .catch(() => db.update(schema.messages).set({ folder: target === INBOX ? null : target, labels }).where(eq(schema.messages.id, r.id)));
        moved++;
      }
    }
    if (unmapped.length) await remapByMessageId(c, account, target, unmapped);
  });
  const threads = [...new Set(todo.map((r) => r.threadId))];
  for (const t of threads) await refreshThreadPointers(t);
  await audit("mail.move", { userId: viewer.id, target: account.email, details: { to: target, threads: threads.length, moved, skipped } });
  return { moved, skipped, threads: threads.length };
}

/** Folders a conversation of this inbox can be moved to (Inbox first). */
export function moveTargets(account: Pick<Account, "provider" | "folders">) {
  if (account.provider !== "imap") return [];
  return [{ id: INBOX, name: "Inbox", type: "inbox" }, ...(account.folders ?? []).filter(movable).map((f) => ({ id: f.id, name: f.name, type: f.type }))];
}
