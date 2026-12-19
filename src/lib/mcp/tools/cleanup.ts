import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { checkScope, deleteAllFrom, headerUnsub, parseUnsubMailto, previewDelete, showKey, similarKey, topSenders, CLEANUP_DELAY, type Scope } from "@/lib/cleanup";
import { blockSender, canBlockDomain, listRules, ownDomains, unblockRule, validSender } from "@/lib/blocking";
import { muteSender, unsubscribeSender } from "@/lib/senderActions";
import { binCount, emptyBin } from "@/lib/emptyBin";
import { accountImap, smtpTransport } from "@/lib/imap/client";
import { buildMime } from "@/lib/google/mime";
import { copyToSent } from "@/lib/google/send";
import { accountRef, fail, logAs, needMessage, tool, UNTRUSTED_NOTE, uuid, type Reg } from "./shared";

export function registerCleanup(r: Reg) {
  const { ctx } = r;

  tool(
    r,
    "top_senders",
    {
      title: "Who fills the mailbox",
      description: `Senders (or whole domains) with the most incoming mail still in the mailbox: mails, conversations, unread, last date, whether they offer unsubscribe, and a sample messageId to act on. ${UNTRUSTED_NOTE}`,
      input: { by: z.enum(["sender", "domain"]).optional(), limit: z.number().int().min(1).max(150).optional() },
    },
    async ({ by, limit }) => (await topSenders(ctx.user, (by ?? "sender") as Scope, limit ?? 50)).map((s) => ({ ...s, sampleMessageId: s.sampleId, sampleId: undefined })),
  );

  tool(
    r,
    "list_sender_rules",
    { title: "Blocked and quiet senders", description: "Every sender and domain that is blocked (never shown) or quiet (goes to Promotions), with ruleId for unblock_sender.", input: {}, need: "manage", owner: true },
    async () => listRules(),
  );

  tool(
    r,
    "unsubscribe_sender",
    {
      title: "Unsubscribe",
      description:
        "Unsubscribe from the sender of a mail the strongest way they allow (one-click, or opening their unsubscribe link), and send their future mail quietly to Promotions. how = one_click | requested | mailto_ready (call send_unsubscribe_mail to finish) | link / mailto (the owner must open it) | muted.",
      input: { messageId: uuid() },
      need: "manage",
    },
    async ({ messageId }) => {
      const res = await unsubscribeSender(ctx.user, messageId, "mcp.sender.unsubscribe");
      if (!res) fail("Message not found");
      return res;
    },
  );

  tool(
    r,
    "send_unsubscribe_mail",
    {
      title: "Send the unsubscribe mail",
      description: "When unsubscribe_sender answered mailto_ready: send the sender's own unsubscribe mail (address from their List-Unsubscribe header only) from the inbox that got their mail. IMAP inboxes only.",
      input: { messageId: uuid() },
      need: "manage",
      owner: true,
      destructive: true,
    },
    async ({ messageId }) => {
      const row = await needMessage(ctx, messageId);
      if (row.account.provider !== "imap") fail("Sending the unsubscribe mail works for IMAP inboxes only.");
      const head = headerUnsub(row.m.listUnsubscribe);
      const mail = head.mailto ? parseUnsubMailto(head.mailto) : null;
      if (!mail) fail("This sender has no unsubscribe address.");
      const raw = buildMime({ from: row.account.email, to: mail!.to, subject: mail!.subject, text: mail!.body });
      const { settings, password } = accountImap(row.account);
      await smtpTransport(settings, password).sendMail({ envelope: { from: row.account.email, to: [mail!.to] }, raw });
      await copyToSent(row.account, raw).catch(() => {});
      await logAs(ctx, "sender.unsubscribe_mail", row.m.fromEmail?.toLowerCase(), { to: mail!.to, from: row.account.email });
      return { ok: true, to: mail!.to };
    },
  );

  tool(
    r,
    "unmute_sender",
    { title: "Un-quiet a sender", description: "Undo unsubscribe/quiet: the sender's mail shows in the inbox again.", input: { sender: z.string().email().max(200) }, need: "manage" },
    async ({ sender }) => {
      await muteSender(sender.toLowerCase(), false, ctx.user);
      await logAs(ctx, "sender.unmute", sender.toLowerCase());
      return { ok: true };
    },
  );

  tool(
    r,
    "block_sender",
    {
      title: "Never show a sender",
      description:
        "Block the sender of a mail, or their whole domain: future mail is hidden, marked read, archived in Gmail and skipped by the AI; mail already here gets the same (archived, never deleted). Domain blocks are refused for public mail services and your own domains.",
      input: { messageId: uuid(), scope: z.enum(["sender", "domain"]) },
      need: "manage",
      owner: true,
    },
    async ({ messageId, scope }) => {
      const m = await needMessage(ctx, messageId);
      const sender = m.m.fromEmail?.toLowerCase();
      if (!sender || !validSender(sender)) fail("This mail has no sender address to block.");
      const value = scope === "sender" ? sender! : sender!.split("@")[1];
      if (scope === "domain" && !canBlockDomain(value, await ownDomains())) fail(`Can't block all of ${value} (a public mail service or your own domain). Block just this sender instead.`);
      const res = await blockSender(ctx.user, scope, value, messageId);
      await logAs(ctx, "sender.block", value, { scope, count: res.count });
      return { ok: true, value, ...res };
    },
  );

  tool(
    r,
    "unblock_sender",
    { title: "Unblock", description: "Remove a block or quiet rule (ruleId from list_sender_rules); their mail shows again.", input: { ruleId: uuid() }, need: "manage", owner: true },
    async ({ ruleId }) => {
      const n = await unblockRule(ruleId);
      await logAs(ctx, "sender.unblock", ruleId, { count: n });
      return { ok: true, mailsShownAgain: n };
    },
  );

  tool(
    r,
    "delete_all_from",
    {
      title: "Delete everything from a sender",
      description: `Move every conversation from one sender, one domain (owner only), or 'similar' (same sender + same subject pattern as messageId) to Trash. Only conversations made entirely of their mail are deleted; ones with your reply or other people's mail are kept. Without confirm=true it only returns the preview (counts). The server move waits ${CLEANUP_DELAY} s; trash_threads with restore=true undoes it.`,
      input: {
        scope: z.enum(["sender", "domain", "similar"]),
        messageId: uuid().optional().describe("A mail from them (needed for 'similar')"),
        value: z.string().max(200).optional().describe("Sender address or domain, when no messageId"),
        confirm: z.boolean().optional(),
      },
      need: "manage",
      destructive: true,
    },
    async ({ scope, messageId, value, confirm }) => {
      let v = value?.trim().toLowerCase() ?? "";
      let key: string | undefined;
      if (scope === "similar" && !messageId) fail("Give messageId of a mail to match on");
      if (messageId) {
        const m = await needMessage(ctx, messageId);
        const from = m.m.fromEmail?.toLowerCase() ?? "";
        v = scope === "domain" ? (from.split("@")[1] ?? "") : from;
        if (scope === "similar") key = (await similarKey(messageId)) ?? fail("This subject is too short or generic to match on. Use scope 'sender' instead.");
      }
      const problem = await checkScope(ctx.user, scope, v);
      if (problem) fail(problem);
      const pattern = key ? showKey(key) : undefined;
      if (!confirm) return { preview: true, value: v, pattern, ...(await previewDelete(ctx.user, scope, v, key)), hint: "Call again with confirm=true to delete." };
      const res = await deleteAllFrom(ctx.user, scope, v, key);
      await logAs(ctx, "cleanup.delete_all", v, { scope, threads: res.threads, mails: res.mails });
      return { deleted: true, value: v, pattern, threads: res.threads, mails: res.mails, kept: res.kept, threadIds: res.threadIds.slice(0, 500) };
    },
  );

  tool(
    r,
    "empty_bin",
    {
      title: "Empty Trash or Spam",
      description: "IMAP inboxes only: count (confirm omitted) or PERMANENTLY delete everything in the server's Trash or Spam folder (confirm=true). Cannot be undone. Gmail empties its Trash after 30 days by itself.",
      input: { account: z.string().describe("Inbox address, nickname or id"), bin: z.enum(["trash", "spam"]), confirm: z.boolean().optional() },
      need: "manage",
      owner: true,
      destructive: true,
    },
    async ({ account, bin, confirm }) => {
      const ref = await accountRef(ctx, account);
      if (ref.provider !== "imap") fail("Only IMAP inboxes can be emptied here. Gmail empties its Trash after 30 days by itself.");
      const [full] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, ref.id));
      if (!confirm) return { account: ref.email, bin, count: await binCount(full, bin), hint: "Call again with confirm=true to delete them for good." };
      const res = await emptyBin(full, bin);
      await logAs(ctx, `mailbox.empty_${bin}`, ref.email, res);
      return { account: ref.email, bin, ...res };
    },
  );
}
