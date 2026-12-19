import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Account } from "@/db/schema";
import { gmailFor } from "@/lib/google/gmail";
import { accountImap, imapClient } from "@/lib/imap/client";
import type { MailActionJob } from "@/lib/queue";
import { deleteOpenTasksForMessages } from "@/lib/taskCleanup";
import { ZohoAuthError, ZohoMcp } from "@/lib/zoho/mcp";
import { bulkAction } from "@/lib/zoho/mail";
import { markZohoReconnect } from "@/lib/zoho/sync";

/**
 * Applies read / unread / archive / unarchive on the mail provider (the app's own DB is updated before queuing).
 * Gmail: labels (UNREAD, INBOX). IMAP: the \Seen flag; archive stays app-only (folder names differ per host).
 */
export async function applyMailAction(job: MailActionJob) {
  if (!job.messageIds.length) return;
  const rows = await db
    .select({ m: schema.messages, a: schema.accounts })
    .from(schema.messages)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
    .where(inArray(schema.messages.id, job.messageIds));
  // Trash waits a few seconds (Undo); only mail still marked as deleted in the app is trashed.
  // (A new array: emptying `rows` in place used to empty this too for read / unread / archive, so those never synced.)
  const live = job.kind === "trash" ? rows.filter((r) => r.m.labels.includes("TRASH")) : job.kind === "untrash" ? rows.filter((r) => !r.m.labels.includes("TRASH")) : rows;
  const byAccount = new Map<string, { account: Account; gmailIds: string[]; rowIds: Map<string, string> }>();
  for (const r of live) {
    if (r.a.status !== "ok" || r.m.gmailId.startsWith("sent:")) continue;
    const e = byAccount.get(r.a.id) ?? { account: r.a, gmailIds: [], rowIds: new Map<string, string>() };
    e.gmailIds.push(r.m.gmailId);
    e.rowIds.set(r.m.gmailId, r.m.id);
    byAccount.set(r.a.id, e);
  }

  for (const { account, gmailIds, rowIds } of byAccount.values()) {
    if (account.provider === "zoho_mcp") {
      // Zoho's MCP has read / unread / archive tools; unarchive and trash stay in the app only
      const ids = gmailIds.filter((g) => g.startsWith("zoho:")).map((g) => g.slice(5));
      if (!ids.length || (job.kind !== "read" && job.kind !== "unread" && job.kind !== "archive")) continue;
      try {
        await bulkAction(new ZohoMcp(account), job.kind, ids);
      } catch (err) {
        if (err instanceof ZohoAuthError) {
          await markZohoReconnect(account, err.message);
          continue;
        }
        throw err;
      }
    } else if (account.provider === "gmail" && (job.kind === "trash" || job.kind === "untrash")) {
      // Gmail Trash keeps mail 30 days, so nothing is lost for good
      const g = gmailFor(account);
      for (const id of gmailIds) {
        await (job.kind === "trash" ? g.users.messages.trash({ userId: "me", id }) : g.users.messages.untrash({ userId: "me", id })).catch((e) => {
          if ((e as { code?: number }).code !== 404) throw e;
        });
      }
    } else if (account.provider === "gmail") {
      const body =
        job.kind === "read"
          ? { removeLabelIds: ["UNREAD"] }
          : job.kind === "unread"
            ? { addLabelIds: ["UNREAD"] }
            : job.kind === "archive"
              ? { removeLabelIds: ["INBOX"] }
              : { addLabelIds: ["INBOX"] };
      await gmailFor(account).users.messages.batchModify({ userId: "me", requestBody: { ids: gmailIds, ...body } });
    } else if (job.kind === "trash") {
      // IMAP: move to the server's Trash folder (special-use \Trash), if it has one, then delete exactly those
      // moved copies from Trash for good. The Undo window (TRASH_DELAY) has already passed when this job runs.
      // also mail stored from other folders ("imapf:<path>:<uidvalidity>:<uid>"), per folder, only when
      // that folder's live UIDVALIDITY still matches (else the UID could point at another mail).
      const uids = imapUids(account, gmailIds);
      const byFolder = new Map<string, { uidValidity: string; uids: string[] }[]>();
      for (const g of gmailIds) {
        const f = parseFolderId(g);
        if (!f) continue;
        const list = byFolder.get(f.path) ?? [];
        const e = list.find((x) => x.uidValidity === f.uidValidity) ?? (list.push({ uidValidity: f.uidValidity, uids: [] }), list[list.length - 1]);
        e.uids.push(f.uid);
        byFolder.set(f.path, list);
      }
      if (!uids.length && !byFolder.size) continue;
      const { settings, password } = accountImap(account);
      const client = imapClient(settings, password);
      await client.connect();
      try {
        const boxes = await client.list();
        const trash = boxes.find((b) => b.specialUse === "\\Trash")?.path ?? boxes.find((b) => /^(trash|deleted( items| messages)?|bin)$/i.test(b.name))?.path;
        if (!trash) continue;
        const purged: string[] = []; // app row ids whose server copy is now permanently gone
        if (uids.length) {
          const lock = await client.getMailboxLock("INBOX");
          let res: Awaited<ReturnType<typeof client.messageMove>> = false;
          try {
            res = await client.messageMove(uids.join(","), trash, { uid: true });
          } finally {
            lock.release();
          }
          if (res && res.uidMap && res.uidValidity && (await purgeFromTrash(client, account, trash, res.uidValidity, [...res.uidMap.values()]))) {
            for (const old of res.uidMap.keys()) {
              const id = rowIds.get(`imap:${account.imapUidValidity}:${old}`);
              if (id) purged.push(id);
            }
          }
        }
        for (const [path, groups] of byFolder) {
          if (!boxes.some((b) => b.path === path)) continue; // folder gone
          if (path === trash) {
            // deleted from the app's Trash view: remove it from the server Trash too
            for (const g of groups) {
              if (!(await purgeFromTrash(client, account, trash, g.uidValidity, g.uids.map(Number)))) continue;
              for (const u of g.uids) {
                const id = rowIds.get(`imapf:${path}:${g.uidValidity}:${u}`);
                if (id) purged.push(id);
              }
            }
            continue;
          }
          try {
            const lock = await client.getMailboxLock(path);
            try {
              const live = String(client.mailbox ? client.mailbox.uidValidity : "");
              const g = groups.find((x) => x.uidValidity === live);
              if (!g) {
                console.warn("[mail-action] skipped", account.email, path, "(UIDVALIDITY changed)");
                continue;
              }
              if (process.env.MAIL_ACTION_DRY_RUN === "1") console.log("[mail-action] dry-run move", account.email, path, g.uids.join(","), "->", trash);
              else {
                const res = await client.messageMove(g.uids.join(","), trash, { uid: true });
                if (res && res.uidMap && res.uidValidity && (await purgeFromTrash(client, account, trash, res.uidValidity, [...res.uidMap.values()]))) {
                  for (const old of res.uidMap.keys()) {
                    const id = rowIds.get(`imapf:${path}:${g.uidValidity}:${old}`);
                    if (id) purged.push(id);
                  }
                }
              }
            } finally {
              lock.release();
            }
          } catch (e) {
            console.error("[mail-action] trash failed", account.email, path, (e as Error)?.message ?? e);
          }
        }
        // gone from the server: keep the row (drafts / audit point at it) but out of every list, like Gmail's DELETED
        if (purged.length) await db.update(schema.messages).set({ labels: ["DELETED"] }).where(inArray(schema.messages.id, purged));
      } finally {
        await client.logout().catch(() => {});
      }
    } else if (job.kind === "read" || job.kind === "unread") {
      // gmailId for IMAP mail is "imap:<uidvalidity>:<uid>"
      const uids = imapUids(account, gmailIds);
      if (!uids.length) continue;
      const { settings, password } = accountImap(account);
      const client = imapClient(settings, password);
      await client.connect();
      const lock = await client.getMailboxLock("INBOX");
      try {
        if (job.kind === "read") await client.messageFlagsAdd(uids.join(","), ["\\Seen"], { uid: true });
        else await client.messageFlagsRemove(uids.join(","), ["\\Seen"], { uid: true });
      } finally {
        lock.release();
        await client.logout().catch(() => {});
      }
    }
  }
  // deleted mail takes its open task with it (runs after the Undo window, when the delete really happens)
  if (job.kind === "trash") await deleteOpenTasksForMessages(live.map((r) => r.m.id));
}

/**
 * permanently deletes these UIDs from the server's Trash folder (only the exact UIDs the app just moved there,
 * never the rest of Trash), if the folder's UIDVALIDITY still matches. MAIL_KEEP_TRASH=1 keeps the old behaviour
 * (mail stays in Trash until the server or "Empty Trash" removes it). Returns true when they are gone.
 */
async function purgeFromTrash(client: ReturnType<typeof imapClient>, account: Account, trash: string, uidValidity: number | bigint | string, uids: number[]) {
  if (!uids.length || process.env.MAIL_KEEP_TRASH === "1") return false;
  if (process.env.MAIL_ACTION_DRY_RUN === "1") {
    console.log("[mail-action] dry-run purge", account.email, trash, uids.join(","));
    return false;
  }
  const lock = await client.getMailboxLock(trash);
  try {
    if (!client.mailbox || String(client.mailbox.uidValidity) !== String(uidValidity)) return false;
    await client.messageDelete(uids.join(","), { uid: true });
    return true;
  } catch (e) {
    console.error("[mail-action] purge failed", account.email, trash, (e as Error)?.message ?? e);
    return false;
  } finally {
    lock.release();
  }
}

/** gmailId for IMAP mail is "imap:<uidvalidity>:<uid>" */
function imapUids(account: Account, gmailIds: string[]) {
  return gmailIds
    .map((g) => g.split(":"))
    .filter((p) => p[0] === "imap" && account.imapUidValidity !== null && p[1] === account.imapUidValidity.toString())
    .map((p) => p[2]);
}

/** "imapf:<path>:<uidvalidity>:<uid>" (mail stored from a non-INBOX IMAP folder), parsed from the right. */
export function parseFolderId(gmailId: string) {
  if (!gmailId.startsWith("imapf:")) return null;
  const parts = gmailId.slice("imapf:".length).split(":");
  if (parts.length < 3) return null;
  const uid = parts.pop()!;
  const uidValidity = parts.pop()!;
  const path = parts.join(":");
  if (!/^\d+$/.test(uid) || !/^\d+$/.test(uidValidity) || !path) return null;
  return { path, uidValidity, uid };
}
