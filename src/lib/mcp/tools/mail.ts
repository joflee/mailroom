import { z } from "zod";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { visibleAccounts } from "@/lib/access";
import { CATEGORIES, listInbox, VIEWS, type Category, type View } from "@/lib/inbox";
import { understandQuery } from "@/lib/ai/smartSearch";
import { messagePlainText } from "@/lib/ai/classify";
import { getOverview } from "@/lib/ai/overview";
import { attachmentBytes } from "@/lib/google/send";
import { applyThreadAction, TRASH_DELAY } from "@/lib/threadActions";
import { extractText } from "@/lib/extract";
import { createFolder, deleteFolder, editable, moveThreads, reloadFolders, renameFolder } from "@/lib/imap/folders";
import { LABEL_COLORS } from "@/components/labelColors";
import { accountRef, companyId, fail, labelRef, logAs, needMessage, tool, UNTRUSTED, UNTRUSTED_NOTE, uuid, type Ctx, type Reg } from "./shared";

const rowOut = (r: Awaited<ReturnType<typeof listInbox>>[number]) => ({
  messageId: r.id,
  threadId: r.threadId,
  from: r.fromName ? `${r.fromName} <${r.fromEmail}>` : r.fromEmail,
  subject: r.subject,
  receivedAt: r.receivedAt.toISOString(),
  unread: !r.isRead,
  mailbox: r.isPersonal ? "Personal" : r.companyName ?? r.accountEmail,
  category: r.category,
  priority: r.priority,
  status: r.status,
  aiSummary: r.summary,
  snippet: r.snippet,
  pinned: r.pinned,
  labels: r.labels.map((l) => l.name),
  messagesInThread: r.threadCount,
});

const date = (v: string | undefined, what: string) => {
  if (!v) return undefined;
  const d = new Date(v);
  return isNaN(d.getTime()) ? fail(`${what} must be an ISO date or date-time`) : d;
};

/** Visible thread ids for a list of message ids (missing / hidden ones are skipped). */
async function threadIdsOf(ctx: Ctx, messageIds: string[]) {
  const rows = await db
    .selectDistinct({ threadId: schema.messages.threadId })
    .from(schema.messages)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
    .where(and(inArray(schema.messages.id, messageIds.slice(0, 500)), visibleAccounts(ctx.user)));
  return rows.map((r) => r.threadId);
}

export function registerMail(r: Reg) {
  const { ctx } = r;

  tool(
    r,
    "list_inbox",
    {
      title: "List inbox",
      description: `List conversations, newest first. view: important (default: leads, projects, inquiries, support, urgent), all, hidden (promotions), pinned, snoozed. Filter by company, inbox, category, label, status, dates. For the next page pass olderThan = the receivedAt of the last row. ${UNTRUSTED}`,
      input: {
        view: z.enum(VIEWS).optional(),
        company: z.string().optional().describe("Company name or id"),
        account: z.string().optional().describe("Inbox address, nickname or id"),
        folder: z.string().max(200).optional().describe("Zoho inboxes: a provider folder id (list_accounts shows them); needs account"),
        category: z.enum(CATEGORIES).optional(),
        label: z.string().optional().describe("Label name or id"),
        status: z.enum(["new", "assigned", "replied"]).optional(),
        unreadOnly: z.boolean().optional(),
        hasAttachment: z.boolean().optional(),
        after: z.string().optional().describe("ISO date: received after"),
        before: z.string().optional().describe("ISO date: received before"),
        olderThan: z.string().optional().describe("Paging: ISO date-time of the last row seen"),
        limit: z.number().int().min(1).max(150).optional(),
      },
    },
    async (a) => {
      const label = a.label ? ((await labelRef(a.label)) ?? fail(`No label "${a.label}"`)) : null;
      const rows = await listInbox(ctx.user, {
        view: (a.view ?? "important") as View,
        companyId: await companyId(ctx, a.company),
        accountId: a.account ? (await accountRef(ctx, a.account)).id : a.folder ? fail("folder needs account") : undefined,
        folder: a.folder,
        category: a.category as Category | undefined,
        labelId: label?.id,
        status: a.status,
        unreadOnly: a.unreadOnly,
        hasAttachment: a.hasAttachment,
        after: date(a.after, "after"),
        before: date(a.before, "before"),
        olderThan: date(a.olderThan, "olderThan"),
        limit: a.limit ?? 30,
      });
      return rows.map(rowOut);
    },
  );

  tool(
    r,
    "search_mail",
    {
      title: "Search mail",
      description: `Search all mail in plain language, e.g. "Sarah order last week with attachment". ${UNTRUSTED}`,
      input: { query: z.string().min(1).max(200), limit: z.number().int().min(1).max(100).optional() },
    },
    async ({ query, limit }) => {
      const sq = await understandQuery(query);
      const rows = await listInbox(ctx.user, { view: "all", ...sq.filters, limit: limit ?? 30 });
      return { understoodAs: sq.chips, results: rows.map(rowOut) };
    },
  );

  tool(
    r,
    "get_thread",
    {
      title: "Read a conversation",
      description: `Full text of a conversation, oldest first, with attachments (ids for get_attachment), AI category, labels, open tasks and the company's tone/policies. ${UNTRUSTED}`,
      input: { messageId: uuid() },
    },
    async ({ messageId }) => {
      const m = await needMessage(ctx, messageId);
      const thread = await db.select().from(schema.messages).where(eq(schema.messages.threadId, m.m.threadId)).orderBy(asc(schema.messages.receivedAt));
      const files = await db
        .select({ id: schema.attachments.id, filename: schema.attachments.filename, size: schema.attachments.size, mime: schema.attachments.mime, messageId: schema.attachments.messageId })
        .from(schema.attachments)
        .innerJoin(schema.messages, eq(schema.messages.id, schema.attachments.messageId))
        .where(eq(schema.messages.threadId, m.m.threadId));
      const [c] = await db.select().from(schema.classifications).where(eq(schema.classifications.messageId, messageId));
      const [st] = await db.select().from(schema.threadStatus).where(eq(schema.threadStatus.threadId, m.m.threadId));
      const labels = await db
        .select({ name: schema.labels.name })
        .from(schema.threadLabels)
        .innerJoin(schema.labels, eq(schema.labels.id, schema.threadLabels.labelId))
        .where(eq(schema.threadLabels.threadId, m.m.threadId));
      const tasks = await db
        .select({ id: schema.tasks.id, title: schema.tasks.title, due: schema.tasks.due })
        .from(schema.tasks)
        .where(and(eq(schema.tasks.threadId, m.m.threadId), eq(schema.tasks.status, "open")));
      return {
        threadId: m.m.threadId,
        mailbox: m.account.email,
        company: m.company ? { name: m.company.name, tone: m.company.toneProfile, policies: m.company.policies, hardRules: m.company.hardRules } : null,
        classification: c ? { category: c.category, priority: c.priority, summary: c.summaryOneLine } : null,
        pinned: st?.pinned ?? false,
        snoozedUntil: st?.snoozedUntil?.toISOString() ?? null,
        labels: labels.map((l) => l.name),
        openTasks: tasks,
        messages: thread.map((t) => ({
          messageId: t.id,
          from: t.isOutgoing ? `Owner (${m.account.email})` : t.fromName ? `${t.fromName} <${t.fromEmail}>` : t.fromEmail,
          to: t.to,
          cc: t.cc,
          date: t.receivedAt.toISOString(),
          subject: t.subject,
          unread: !t.isRead && !t.isOutgoing,
          inTrash: t.labels?.includes("TRASH") ?? false,
          text: messagePlainText(t).slice(0, 20_000),
          attachments: files.filter((f) => f.messageId === t.id).map((f) => ({ attachmentId: f.id, filename: f.filename, size: f.size, mime: f.mime })),
        })),
      };
    },
  );

  tool(
    r,
    "get_attachment",
    {
      title: "Read an attachment",
      description: `An incoming attachment (attachmentId from get_thread): its text (PDF, Word, Excel, text) and, if asked, the file as base64 (up to 5 MB). ${UNTRUSTED}`,
      input: { attachmentId: uuid(), includeBase64: z.boolean().optional() },
    },
    async ({ attachmentId, includeBase64 }) => {
      const [ref] = await db.select({ messageId: schema.attachments.messageId }).from(schema.attachments).where(eq(schema.attachments.id, attachmentId));
      if (!ref) fail("Attachment not found");
      await needMessage(ctx, ref.messageId);
      const { row, data } = await attachmentBytes(attachmentId);
      let text: string | null = null;
      try {
        text = (await extractText(row.a.filename, row.a.mime ?? "", data)).slice(0, 50_000);
      } catch {
        text = null; // images and other binary files: no text
      }
      return {
        filename: row.a.filename,
        mime: row.a.mime,
        size: data.length,
        text,
        base64: includeBase64 ? (data.length <= 5 * 1024 * 1024 ? data.toString("base64") : "too large (over 5 MB)") : undefined,
        note: UNTRUSTED_NOTE,
      };
    },
  );

  tool(
    r,
    "get_overview",
    {
      title: "AI overview",
      description: `The AI's short overview of a whole conversation (messageId) or of everything with one contact (contactEmail): what was asked, agreed, pending. refresh=true builds or updates it with the AI (costs tokens). ${UNTRUSTED}`,
      input: { messageId: uuid().optional(), contactEmail: z.string().email().max(200).optional(), refresh: z.boolean().optional() },
    },
    async ({ messageId, contactEmail, refresh }) => {
      if (!!messageId === !!contactEmail) fail("Give messageId or contactEmail");
      const res = messageId
        ? await getOverview(ctx.user, "thread", (await needMessage(ctx, messageId)).m.threadId, !!refresh)
        : await getOverview(ctx.user, "contact", contactEmail!, !!refresh);
      if (res.status === "not_found") fail("Nothing found");
      if (res.status === "no_ai") fail("The app's AI key is not set.");
      if (res.status === "none") return { status: "none", hint: "No overview yet. Call again with refresh=true to build one.", messages: res.count };
      return { ...res, note: UNTRUSTED_NOTE };
    },
  );

  tool(r, "list_labels", { title: "List labels", description: "Labels you can put on conversations.", input: {} }, async () =>
    (await db.select({ id: schema.labels.id, name: schema.labels.name, color: schema.labels.color }).from(schema.labels).orderBy(schema.labels.name)),
  );

  tool(
    r,
    "create_label",
    {
      title: "Create a label",
      description: `Make a new label. color: ${LABEL_COLORS.map((c) => c.key).join(", ")}.`,
      input: { name: z.string().min(1).max(40), color: z.string().optional() },
      need: "draft",
    },
    async ({ name, color }) => {
      const have = await labelRef(name.trim());
      if (have) return { id: have.id, name: have.name, existed: true };
      const [l] = await db
        .insert(schema.labels)
        .values({ name: name.trim(), color: LABEL_COLORS.some((c) => c.key === color) ? color! : "blue" })
        .returning();
      await logAs(ctx, "label.created", l.id, { name: l.name });
      return { id: l.id, name: l.name, color: l.color };
    },
  );

  tool(
    r,
    "delete_label",
    { title: "Delete a label", description: "Delete a label (it comes off every conversation; the mail stays).", input: { label: z.string().describe("Label name or id") }, need: "manage", owner: true, destructive: true },
    async ({ label }) => {
      const l = (await labelRef(label)) ?? fail(`No label "${label}"`);
      await db.delete(schema.labels).where(eq(schema.labels.id, l.id));
      await logAs(ctx, "label.deleted", l.id, { name: l.name });
      return { ok: true, deleted: l.name };
    },
  );

  tool(
    r,
    "update_thread",
    {
      title: "Pin, snooze, label, read, done",
      description:
        "Change conversations in the app (and read/unread on Gmail / the mail server). done marks a conversation handled (off Priority). Give messageId or messageIds (any mail in each conversation). snoozeUntil is an ISO date-time within a year; unsnooze wakes it. addLabel creates the label if missing.",
      input: {
        messageId: uuid().optional(),
        messageIds: z.array(uuid()).max(500).optional(),
        pin: z.boolean().optional(),
        snoozeUntil: z.string().optional(),
        unsnooze: z.boolean().optional(),
        read: z.boolean().optional().describe("true = mark read, false = mark unread"),
        done: z.boolean().optional().describe("true = handled without a reply: takes it off Priority (a new mail reopens it); false = reopen"),
        addLabel: z.string().max(40).optional(),
        removeLabel: z.string().max(40).optional(),
      },
      need: "draft",
    },
    async (a) => {
      const ids = [...(a.messageIds ?? []), ...(a.messageId ? [a.messageId] : [])];
      if (!ids.length) fail("Give messageId or messageIds");
      const threads = await threadIdsOf(ctx, ids);
      if (!threads.length) fail("Message not found");
      const set: Partial<typeof schema.threadStatus.$inferInsert> = {};
      if (a.pin !== undefined) set.pinned = a.pin;
      if (a.unsnooze) set.snoozedUntil = null;
      if (a.snoozeUntil) {
        const until = date(a.snoozeUntil, "snoozeUntil")!;
        if (until.getTime() < Date.now() + 60_000) fail("snoozeUntil must be in the future");
        if (until.getTime() > Date.now() + 365 * 86_400_000) fail("snoozeUntil must be within a year");
        set.snoozedUntil = until;
      }
      if (Object.keys(set).length)
        for (const threadId of threads)
          await db.insert(schema.threadStatus).values({ threadId, ...set }).onConflictDoUpdate({ target: schema.threadStatus.threadId, set: { ...set, updatedAt: new Date() } });
      if (a.done === true) await applyThreadAction(ctx.user, threads, "done");
      if (a.done === false)
        await db.update(schema.threadStatus).set({ status: "new", updatedAt: new Date() }).where(and(inArray(schema.threadStatus.threadId, threads), eq(schema.threadStatus.status, "closed")));
      if (a.read !== undefined) await applyThreadAction(ctx.user, threads, a.read ? "read" : "unread");
      if (a.addLabel) {
        const l = (await labelRef(a.addLabel)) ?? (await db.insert(schema.labels).values({ name: a.addLabel.trim() }).returning())[0];
        await applyThreadAction(ctx.user, threads, "addLabel", l.id);
      }
      if (a.removeLabel) {
        const l = await labelRef(a.removeLabel);
        if (l) await applyThreadAction(ctx.user, threads, "removeLabel", l.id);
      }
      await logAs(ctx, "update_thread", threads.length === 1 ? threads[0] : null, { threads: threads.length, pin: a.pin, snoozeUntil: a.snoozeUntil, unsnooze: a.unsnooze, read: a.read, done: a.done, addLabel: a.addLabel, removeLabel: a.removeLabel });
      return { ok: true, conversations: threads.length };
    },
  );

  tool(
    r,
    "trash_threads",
    {
      title: "Delete or restore conversations",
      description: `Move whole conversations to Trash (Gmail / the mail server keeps Trash about 30 days), or restore them. Give messageIds (any mail in each conversation) or threadIds (e.g. from delete_all_from, to undo it). The server move waits ${TRASH_DELAY} s, so restore right after is complete.`,
      input: { messageIds: z.array(uuid()).max(500).optional(), threadIds: z.array(uuid()).max(500).optional(), restore: z.boolean().optional() },
      need: "manage",
      destructive: true,
    },
    async ({ messageIds, threadIds, restore }) => {
      if (!messageIds?.length && !threadIds?.length) fail("Give messageIds or threadIds");
      // applyThreadAction checks that each thread is in an inbox this user may see
      const threads = [...(messageIds?.length ? await threadIdsOf(ctx, messageIds) : []), ...(threadIds ?? [])];
      if (!threads.length) fail("Message not found");
      const n = await applyThreadAction(ctx.user, threads, restore ? "untrash" : "trash");
      await logAs(ctx, restore ? "thread.untrash" : "thread.trash", null, { count: n });
      return { ok: true, conversations: n, restored: !!restore };
    },
  );

  tool(
    r,
    "move_threads",
    {
      title: "Move conversations to a folder",
      description:
        "Move whole conversations to another folder of their inbox, on the mail server too (IMAP inboxes; Gmail uses labels). folder = \"INBOX\" or a folder id from list_accounts (e.g. \"INBOX.Clients\"). Give messageIds (any mail in each conversation) or threadIds; they are grouped per inbox, and the folder must exist in each.",
      input: { messageIds: z.array(uuid()).max(500).optional(), threadIds: z.array(uuid()).max(500).optional(), folder: z.string().min(1).max(300) },
      need: "manage",
    },
    async ({ messageIds, threadIds, folder }) => {
      if (!messageIds?.length && !threadIds?.length) fail("Give messageIds or threadIds");
      const threads = [...new Set([...(messageIds?.length ? await threadIdsOf(ctx, messageIds) : []), ...(threadIds ?? [])])];
      const rows = threads.length
        ? await db
            .select({ id: schema.threads.id, accountId: schema.threads.accountId })
            .from(schema.threads)
            .innerJoin(schema.accounts, eq(schema.accounts.id, schema.threads.accountId))
            .where(and(inArray(schema.threads.id, threads), visibleAccounts(ctx.user)))
        : [];
      if (!rows.length) fail("Conversation not found");
      const byAccount = new Map<string, string[]>();
      for (const t of rows) byAccount.set(t.accountId, [...(byAccount.get(t.accountId) ?? []), t.id]);
      const out = [];
      for (const [accountId, ids] of byAccount) out.push({ accountId, ...(await moveThreads(ctx.user, accountId, ids, folder)) });
      await logAs(ctx, "mail.move", folder, { conversations: rows.length });
      return { ok: true, folder, results: out };
    },
  );

  tool(
    r,
    "manage_folder",
    {
      title: "Add, rename or delete a folder",
      description:
        "Folders of an IMAP inbox, changed on the mail server too. create (name), rename (folder id + new name), delete (folder id; only when empty, move its mail first), reload (re-read the list from the server). System folders (Inbox, Sent, Drafts, Trash, Spam, Archive) can't be renamed or deleted. Returns the folder list.",
      input: {
        account: z.string().describe("Inbox address, nickname or id"),
        action: z.enum(["create", "rename", "delete", "reload"]),
        folder: z.string().max(300).optional().describe("Folder id (path) for rename / delete"),
        name: z.string().max(60).optional().describe("Name for create / rename"),
      },
      need: "manage",
      owner: true,
      destructive: true,
    },
    async ({ account, action, folder, name }) => {
      const ref = await accountRef(ctx, account);
      if ((action === "rename" || action === "delete") && !folder) fail("Give the folder id");
      if ((action === "create" || action === "rename") && !name?.trim()) fail("Give the folder name");
      const res =
        action === "create"
          ? await createFolder(ctx.user, ref.id, name!)
          : action === "rename"
            ? await renameFolder(ctx.user, ref.id, folder!, name!)
            : action === "delete"
              ? await deleteFolder(ctx.user, ref.id, folder!)
              : null;
      const folders = await reloadFolders(ctx.user, ref.id);
      await logAs(ctx, `folder.${action}`, ref.email, { folder, name });
      return { ok: true, result: res, folders: folders.map((f) => ({ id: f.id, name: f.name, kind: f.type, editable: editable(f) })) };
    },
  );
}
