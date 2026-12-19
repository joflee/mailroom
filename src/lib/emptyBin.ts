// "Empty Trash" / "Empty Spam" for IMAP inboxes — permanently deletes what is in that server folder right
// now (by UID, so mail arriving meanwhile is untouched), then removes those mails from the app and their cached
// attachment files. Gmail is not supported: the app's gmail.modify scope cannot delete permanently (Gmail empties
// its Trash after 30 days by itself).
import path from "node:path";
import { unlink } from "node:fs/promises";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Account } from "@/db/schema";
import { accountImap, imapClient } from "@/lib/imap/client";
import { filesDir } from "@/lib/files";
import { refreshThreadPointers } from "@/lib/mail/store";

export type Bin = "trash" | "spam";
type Client = ReturnType<typeof imapClient>;

async function binFolders(client: Client, bin: Bin) {
  const boxes = await client.list();
  const leaf = (p: string, d?: string) => (d ? p.split(d).pop()! : p);
  return boxes
    .filter((b) => !b.flags?.has("\\Noselect"))
    .filter((b) =>
      bin === "trash"
        ? b.specialUse === "\\Trash" || /^(trash|bin|deleted( items| messages)?)$/i.test(leaf(b.path, b.delimiter))
        : b.specialUse === "\\Junk" || /^(spam|junk( e-?mail)?|bulk mail)$/i.test(leaf(b.path, b.delimiter)),
    )
    .map((b) => b.path);
}

async function withClient<T>(account: Account, fn: (c: Client) => Promise<T>) {
  const { settings, password } = accountImap(account);
  const client = imapClient(settings, password);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
}

/** How many mails are in this inbox's Trash (or Spam) folder(s) on the server right now. */
export async function binCount(account: Account, bin: Bin) {
  return withClient(account, async (c) => {
    let count = 0;
    for (const p of await binFolders(c, bin)) {
      const st = await c.status(p, { messages: true });
      count += st ? (st.messages ?? 0) : 0;
    }
    return count;
  });
}

/** Message ids queued for a server Trash move that has not run yet (inside the Undo window). */
async function pendingTrashIds() {
  const rows = await db.execute<{ ids: string[] }>(sql`
    select array(select jsonb_array_elements_text(data->'messageIds')) as ids from pgboss.job
    where name = 'mail-action' and data->>'kind' = 'trash' and state in ('created', 'retry', 'active')`);
  return new Set([...rows].flatMap((r) => r.ids ?? []));
}

export async function emptyBin(account: Account, bin: Bin) {
  // 1. server: permanently delete exactly the UIDs present now
  const gone: string[] = []; // app gmail ids of the deleted mails
  let deleted = 0;
  await withClient(account, async (c) => {
    for (const p of await binFolders(c, bin)) {
      const lock = await c.getMailboxLock(p);
      try {
        const uidValidity = String(c.mailbox ? c.mailbox.uidValidity : "");
        const uids = ((await c.search({ all: true }, { uid: true })) || []) as number[];
        if (!uids.length) continue;
        await c.messageDelete(uids.join(","), { uid: true });
        deleted += uids.length;
        for (const u of uids) gone.push(`imapf:${p}:${uidValidity}:${u}`);
      } finally {
        lock.release();
      }
    }
  });

  // 2. app: those mails, plus (for Trash) mail binned in the app whose server move already ran
  const ids = new Set<string>();
  for (let i = 0; i < gone.length; i += 500) {
    const rows = await db.select({ id: schema.messages.id }).from(schema.messages).where(and(eq(schema.messages.accountId, account.id), inArray(schema.messages.gmailId, gone.slice(i, i + 500))));
    rows.forEach((r) => ids.add(r.id));
  }
  if (bin === "trash") {
    const pending = await pendingTrashIds();
    const binned = await db.execute<{ id: string }>(sql`select id from messages where account_id = ${account.id} and 'TRASH' = any(labels)`);
    for (const r of binned) if (!pending.has(r.id)) ids.add(r.id);
  }
  const list = [...ids];
  const threads = new Set<string>();
  let files = 0;
  for (let i = 0; i < list.length; i += 500) {
    const chunk = list.slice(i, i + 500);
    const atts = await db.select({ p: schema.attachments.cachedPath }).from(schema.attachments).where(inArray(schema.attachments.messageId, chunk));
    const rows = await db.delete(schema.messages).where(inArray(schema.messages.id, chunk)).returning({ threadId: schema.messages.threadId });
    rows.forEach((r) => threads.add(r.threadId));
    const root = filesDir();
    for (const a of atts) {
      if (!a.p) continue;
      const full = path.resolve(root, a.p);
      if (!full.startsWith(root + path.sep)) continue;
      await unlink(full).then(() => files++).catch(() => {});
    }
  }
  for (const t of threads) await refreshThreadPointers(t);
  return { deleted, removedFromApp: list.length, files };
}
