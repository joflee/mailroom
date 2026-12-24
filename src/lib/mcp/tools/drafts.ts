import { z } from "zod";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { visibleAccounts } from "@/lib/access";
import { generateDraft, humanize } from "@/lib/ai/draft";
import { composeWithAi } from "@/lib/ai/compose";
import { aiEnabled } from "@/lib/settings";
import { defaultRecipients, draftBelongsToViewer, scheduleDraft, sendDraft, unscheduleDraft } from "@/lib/google/send";
import { followUpDays, listFollowUps } from "@/lib/followups";
import { enqueueSync } from "@/lib/queue";
import { saveFile, MAX_ATTACH_BYTES } from "@/lib/files";
import { accountRef, decodeFile, fail, logAs, needMessage, tool, UNTRUSTED_NOTE, uuid, type Ctx, type Reg } from "./shared";

/** One of this user's own drafts that they may still see. */
async function ownDraft(ctx: Ctx, draftId: string) {
  const [d] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, draftId));
  if (!d || !(await draftBelongsToViewer(draftId, ctx.user)) || (d.createdByUserId && d.createdByUserId !== ctx.user.id && ctx.user.role !== "owner")) fail("Draft not found");
  return d!;
}

const when = (v: string) => {
  const at = new Date(v);
  return isNaN(at.getTime()) ? fail("sendAt must be an ISO date-time") : at;
};

/** Attach company quick files (by label) to a draft. */
async function attachQuickFiles(draftId: string, companyId: string | null, names: string[] | undefined) {
  const attached: string[] = [];
  const missing: string[] = [];
  if (!names?.length) return { attached, missing };
  const files = companyId ? await db.select().from(schema.quickFiles).where(eq(schema.quickFiles.companyId, companyId)) : [];
  for (const name of names) {
    const f = files.find((x) => x.label.toLowerCase().includes(name.toLowerCase()) || name.toLowerCase().includes(x.label.toLowerCase()));
    if (!f) {
      missing.push(name);
      continue;
    }
    await db.insert(schema.draftAttachments).values({ draftId, source: "quick_file", filename: f.filename || f.label, mime: f.mime, size: f.size, path: f.path });
    attached.push(f.label);
  }
  return { attached, missing };
}

const sendFields = {
  subject: z.string().max(300).optional(),
  cc: z.string().max(2000).optional(),
  bcc: z.string().max(2000).optional(),
  sendAt: z.string().optional().describe("ISO date-time: schedule (Send Later) instead of sending now"),
  followUpDays: z.number().int().min(1).max(30).optional().describe("Remind the owner if nobody replies within N days"),
  withSignature: z.boolean().optional().describe("Add the signature card (default: as saved on the draft)"),
  branded: z.boolean().optional().describe("Send in the company's branded layout"),
};

export function registerDrafts(r: Reg) {
  const { ctx } = r;

  tool(
    r,
    "draft_reply",
    {
      title: "Draft a reply",
      description:
        "Create a reply draft in the app for a message. Give either `instruction` (a short note — the app's AI writes it with the company's tone, rules and documents) or `text` (the full reply you wrote). `attach` = labels of company quick files (e.g. 'Rate list'). Returns draftId and the text. Nothing is sent.",
      input: { messageId: uuid(), instruction: z.string().max(2000).optional(), text: z.string().max(50_000).optional(), attach: z.array(z.string().max(80)).max(5).optional() },
      need: "draft",
    },
    async ({ messageId, instruction, text, attach }) => {
      const m = await needMessage(ctx, messageId);
      if (!instruction && !text) fail("Give an instruction or the reply text");
      let draftId: string;
      let warnings: unknown[] = [];
      if (instruction && !text) {
        if (!(await aiEnabled())) fail("The app's AI key is not set; pass `text` instead.");
        const d = await generateDraft({ messageId, instruction, userId: ctx.user.id });
        draftId = d.draftId;
        text = d.text;
        warnings = d.warnings;
      } else {
        const [d] = await db.insert(schema.drafts).values({ messageId, draftText: humanize(text!), instruction: instruction ?? `via ${ctx.agent}`, createdByUserId: ctx.user.id }).returning({ id: schema.drafts.id });
        draftId = d.id;
      }
      const files = await attachQuickFiles(draftId, m.account.companyId, attach);
      await logAs(ctx, "draft", messageId, { draftId, attached: files.attached });
      return { draftId, text, hardRuleWarnings: warnings, ...files, appLink: `/m/${messageId}#reply` };
    },
  );

  tool(
    r,
    "compose_mail",
    {
      title: "Write a new mail (draft)",
      description:
        "Start or update a NEW mail (not a reply) as a draft, from one of the inboxes (list_accounts). Give `instruction` for the AI to write subject + body, or `text` (and `subject`) yourself. Pass draftId to change a draft you made earlier. Nothing is sent: send it with send_draft or from the app.",
      input: {
        from: z.string().describe("Inbox to send from: address, nickname or id"),
        to: z.string().max(2000).optional(),
        subject: z.string().max(300).optional(),
        text: z.string().max(100_000).optional(),
        instruction: z.string().max(2000).optional(),
        draftId: uuid().optional(),
        attach: z.array(z.string().max(80)).max(5).optional().describe("Labels of the company's quick files to add"),
      },
      need: "draft",
    },
    async (a) => {
      const acc = await accountRef(ctx, a.from);
      const prev = a.draftId ? await ownDraft(ctx, a.draftId) : null;
      if (prev?.messageId) fail("That draft is a reply: change it with draft_reply.");
      // fields left out keep the draft's values
      const to = a.to ?? prev?.toAddr ?? null;
      let subject = a.subject ?? prev?.subject ?? "";
      let text = a.text ?? prev?.draftText ?? "";
      let warnings: unknown[] = [];
      if (a.instruction) {
        if (!(await aiEnabled())) fail("The app's AI key is not set; pass `text` instead.");
        const w = await composeWithAi({ accountId: acc.id, instruction: a.instruction, to: to ?? undefined, subject, current: text });
        subject = w.subject || subject;
        text = w.text;
        warnings = w.warnings;
      }
      if (!text.trim() && !a.instruction) fail("Give the text or an instruction");
      // the formatted body stays only while the text is unchanged
      const bodyHtml = a.text === undefined && !a.instruction ? (prev?.bodyHtml ?? null) : null;
      const values = { accountId: acc.id, messageId: null, toAddr: to, subject, draftText: text, bodyHtml, instruction: a.instruction || prev?.instruction || `via ${ctx.agent}`, createdByUserId: ctx.user.id, status: "draft" as const };
      let draftId = a.draftId;
      if (draftId) {
        const upd = await db
          .update(schema.drafts)
          .set(values)
          .where(and(eq(schema.drafts.id, draftId), eq(schema.drafts.status, "draft"), eq(schema.drafts.createdByUserId, ctx.user.id)))
          .returning({ id: schema.drafts.id });
        if (!upd.length) fail("This mail was already sent or scheduled");
      } else draftId = (await db.insert(schema.drafts).values(values).returning({ id: schema.drafts.id }))[0].id;
      const files = await attachQuickFiles(draftId!, acc.companyId, a.attach);
      await logAs(ctx, "compose", draftId, { from: acc.email, to });
      return { draftId, from: acc.email, to, subject, text, hardRuleWarnings: warnings, ...files, appLink: `/compose?draft=${draftId}` };
    },
  );

  tool(
    r,
    "list_drafts",
    {
      title: "List drafts and scheduled mail",
      description: "Your unsent drafts and mail scheduled to go later (Send Later), newest first.",
      input: { status: z.enum(["draft", "scheduled", "all"]).optional(), limit: z.number().int().min(1).max(200).optional() },
    },
    async ({ status, limit }) => {
      const D = schema.drafts;
      const rows = await db
        .select({
          draftId: D.id,
          status: D.status,
          replyTo: D.messageId,
          from: sql<string>`coalesce(${schema.accounts.nickname}, ${schema.accounts.email})`,
          to: D.toAddr,
          subject: sql<string | null>`coalesce(${D.subject}, ${schema.messages.subject})`,
          text: D.draftText,
          scheduledAt: D.scheduledAt,
          sendError: D.sendError,
          createdAt: D.createdAt,
        })
        .from(D)
        .leftJoin(schema.messages, eq(schema.messages.id, D.messageId))
        .innerJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${D.accountId}, ${schema.messages.accountId})`)
        .where(and(inArray(D.status, status === "all" || !status ? ["draft", "scheduled"] : [status]), eq(D.createdByUserId, ctx.user.id), visibleAccounts(ctx.user), sql`(coalesce(${D.draftText}, '') <> '' or ${D.status} = 'scheduled')`))
        .orderBy(desc(D.createdAt))
        .limit(limit ?? 50);
      return rows.map((d) => ({ ...d, text: d.text?.slice(0, 2000) }));
    },
  );

  tool(r, "discard_draft", { title: "Discard a draft", description: "Throw away an unsent draft.", input: { draftId: uuid() }, need: "draft" }, async ({ draftId }) => {
    await ownDraft(ctx, draftId);
    const n = await db.update(schema.drafts).set({ status: "discarded" }).where(and(eq(schema.drafts.id, draftId), eq(schema.drafts.status, "draft"))).returning({ id: schema.drafts.id });
    if (!n.length) fail("Only an unsent draft can be discarded (cancel a scheduled one first).");
    return { ok: true };
  });

  tool(
    r,
    "draft_attachments",
    {
      title: "Attachments on a draft",
      description:
        "List, add or remove files on one of your drafts. add: quickFile (label of a company quick file), forwardAttachmentId (an attachment from a mail, from get_thread), or a file as contentBase64 + filename. Up to 25 MB in total.",
      input: {
        draftId: uuid(),
        action: z.enum(["list", "add", "remove"]),
        quickFile: z.string().max(80).optional(),
        forwardAttachmentId: uuid().optional(),
        filename: z.string().max(200).optional(),
        contentBase64: z.string().optional(),
        mime: z.string().max(100).optional(),
        draftAttachmentId: uuid().optional().describe("For remove"),
      },
      need: "draft",
    },
    async (a) => {
      const d = await ownDraft(ctx, a.draftId);
      const DA = schema.draftAttachments;
      const list = () => db.select({ draftAttachmentId: DA.id, filename: DA.filename, size: DA.size, source: DA.source }).from(DA).where(eq(DA.draftId, d.id));
      if (a.action === "list") return list();
      if (d.status !== "draft") fail("Files can only be changed on an unsent draft");
      if (a.action === "remove") {
        if (!a.draftAttachmentId) fail("Give draftAttachmentId");
        await db.delete(DA).where(and(eq(DA.id, a.draftAttachmentId!), eq(DA.draftId, d.id)));
        return list();
      }
      const used = (await list()).reduce((n, x) => n + x.size, 0);
      const room = (size: number) => used + size <= MAX_ATTACH_BYTES || fail("Over 25 MB in total. Remove something first.");
      if (a.quickFile) {
        const [acc] = await db
          .select({ companyId: schema.accounts.companyId })
          .from(schema.accounts)
          .where(sql`${schema.accounts.id} = coalesce(${d.accountId}, (select m.account_id from messages m where m.id = ${d.messageId}))`);
        const res = await attachQuickFiles(d.id, acc?.companyId ?? null, [a.quickFile]);
        if (res.missing.length) fail(`No quick file "${a.quickFile}" for this inbox's company (get_company lists them).`);
      } else if (a.forwardAttachmentId) {
        const [row] = await db
          .select({ a: schema.attachments })
          .from(schema.attachments)
          .innerJoin(schema.messages, eq(schema.messages.id, schema.attachments.messageId))
          .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
          .where(and(eq(schema.attachments.id, a.forwardAttachmentId), visibleAccounts(ctx.user)));
        if (!row) fail("Attachment not found");
        room(row.a.size ?? 0);
        await db.insert(DA).values({ draftId: d.id, source: "forward", filename: row.a.filename, mime: row.a.mime, size: row.a.size ?? 0, attachmentId: row.a.id });
      } else if (a.contentBase64) {
        if (!a.filename) fail("Give the filename with contentBase64");
        const data = decodeFile(a.contentBase64, MAX_ATTACH_BYTES, "Attachment");
        room(data.length);
        const rel = await saveFile("uploads", a.filename!, data);
        await db.insert(DA).values({ draftId: d.id, source: "upload", filename: a.filename!, mime: a.mime ?? null, size: data.length, path: rel });
      } else fail("Give quickFile, forwardAttachmentId, or contentBase64 + filename");
      await logAs(ctx, "draft.attach", d.id);
      return list();
    },
  );

  tool(
    r,
    "cancel_scheduled",
    { title: "Cancel Send Later", description: "Stop a scheduled mail; it goes back to being a draft.", input: { draftId: uuid() }, need: "draft" },
    async ({ draftId }) => {
      const d = await ownDraft(ctx, draftId);
      if (d.status !== "scheduled") fail("This mail isn't scheduled");
      await unscheduleDraft(draftId, ctx.user.id);
      await logAs(ctx, "unschedule", draftId);
      return { ok: true, status: "draft" };
    },
  );

  tool(
    r,
    "send_reply",
    {
      title: "Send a reply",
      description:
        "Send a reply from the same account, in the same thread. Pass draftId (from draft_reply) or messageId + text. Optional sendAt (ISO) schedules it (Send Later), followUpDays sets a no-reply reminder. Hard rules and [placeholders] are checked and block sending. Only use when the owner asked to send this reply.",
      input: { draftId: uuid().optional(), messageId: uuid().optional(), text: z.string().max(50_000).optional(), replyAll: z.boolean().optional(), sendAt: z.string().optional(), followUpDays: z.number().int().min(1).max(30).optional() },
      need: "send",
      destructive: true,
    },
    async ({ draftId, messageId, text, replyAll, sendAt, followUpDays: fu }) => {
      let did = draftId;
      let msgId = messageId;
      if (did) {
        const d = await ownDraft(ctx, did);
        if (!d.messageId) fail("That draft is a new mail, not a reply: use send_draft.");
        msgId = d.messageId!;
        text = text ?? d.draftText ?? "";
      }
      if (!msgId) fail("Give draftId, or messageId + text");
      const m = await needMessage(ctx, msgId!);
      if (!text?.trim()) fail("The reply text is empty");
      if (!did) {
        const [d] = await db.insert(schema.drafts).values({ messageId: msgId, draftText: text, instruction: `via ${ctx.agent}`, createdByUserId: ctx.user.id }).returning({ id: schema.drafts.id });
        did = d.id;
      }
      const rcpt = defaultRecipients(m.m, m.account.email, !!replyAll);
      const input = { draftId: did!, userId: ctx.user.id, to: rcpt.to, cc: rcpt.cc, text: text!, overrideRules: false, followUpDays: followUpDays(fu) };
      if (sendAt) {
        const at = when(sendAt);
        await scheduleDraft({ ...input, at });
        await logAs(ctx, "schedule", did, { at: at.toISOString() });
        return { scheduled: true, at: at.toISOString(), to: rcpt.to, draftId: did };
      }
      const s = await sendDraft(input);
      await enqueueSync(s.accountId, "sent").catch(() => {});
      await logAs(ctx, "send", did, { to: rcpt.to, gmailId: s.gmailId });
      return { sent: true, to: rcpt.to, cc: rcpt.cc || null, from: m.account.email };
    },
  );

  tool(
    r,
    "send_draft",
    {
      title: "Send a draft or new mail",
      description:
        "Send (or schedule with sendAt) any draft you made: a new mail from compose_mail, or a reply draft, with its own recipients, subject, cc/bcc. Unset fields keep the draft's values; a reply goes to the sender by default. Hard rules and [placeholders] are checked and block sending. Only use when the owner asked to send it.",
      input: { draftId: uuid(), to: z.string().max(2000).optional(), text: z.string().max(100_000).optional(), ...sendFields },
      need: "manage",
      owner: true,
      destructive: true,
    },
    async (a) => {
      const d = await ownDraft(ctx, a.draftId);
      let to = a.to ?? d.toAddr ?? "";
      let cc = a.cc ?? d.ccAddr ?? "";
      if (d.messageId && !a.to && !d.toAddr) {
        const m = await needMessage(ctx, d.messageId);
        const rc = defaultRecipients(m.m, m.account.email, false);
        to = rc.to;
        cc = a.cc ?? rc.cc;
      }
      const input = {
        draftId: d.id,
        userId: ctx.user.id,
        to,
        cc,
        bcc: a.bcc ?? d.bccAddr ?? "",
        text: a.text ?? d.draftText ?? "",
        subject: a.subject ?? d.subject ?? undefined,
        overrideRules: false,
        followUpDays: followUpDays(a.followUpDays),
        withSignature: a.withSignature ?? d.withSignature,
        branded: a.branded ?? d.branded,
        html: a.text === undefined ? d.bodyHtml : null,
      };
      if (a.sendAt) {
        const at = when(a.sendAt);
        await scheduleDraft({ ...input, at });
        await logAs(ctx, "schedule", d.id, { at: at.toISOString(), to });
        return { scheduled: true, at: at.toISOString(), to };
      }
      const s = await sendDraft(input);
      await enqueueSync(s.accountId, "sent").catch(() => {});
      await logAs(ctx, "send", d.id, { to, gmailId: s.gmailId });
      return { sent: true, to, cc: cc || null };
    },
  );

  tool(
    r,
    "list_sent",
    {
      title: "Sent mail and read status",
      description: "Mail you sent from the app, newest first, with open tracking (opened how often, when, which mail app) when tracking is on. autoLoadedAt with openCount 0 = only Apple Mail loaded it, which happens by itself: not proof that it was read.",
      input: { limit: z.number().int().min(1).max(200).optional(), q: z.string().max(100).optional().describe("Words in the subject or recipient") },
    },
    async ({ limit, q }) => {
      const D = schema.drafts;
      const like = q ? `%${q.replace(/[%_\\]/g, "")}%` : null;
      const rows = await db
        .select({
          draftId: D.id,
          to: D.toAddr,
          subject: sql<string | null>`coalesce(${D.subject}, ${schema.messages.subject})`,
          sentAt: D.sentAt,
          from: sql<string>`coalesce(${schema.accounts.nickname}, ${schema.accounts.email})`,
          replyTo: D.messageId,
          tracked: sql<boolean>`${schema.mailOpens.id} is not null`,
          openCount: schema.mailOpens.openCount,
          firstOpenedAt: schema.mailOpens.firstOpenedAt,
          lastOpenedAt: schema.mailOpens.lastOpenedAt,
          lastClient: schema.mailOpens.lastClient,
          autoLoadedAt: schema.mailOpens.autoLoadedAt,
          followUp: D.followUpState,
          text: D.finalSentText,
        })
        .from(D)
        .leftJoin(schema.messages, eq(schema.messages.id, D.messageId))
        .innerJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${D.accountId}, ${schema.messages.accountId})`)
        .leftJoin(schema.mailOpens, eq(schema.mailOpens.draftId, D.id))
        .where(and(eq(D.status, "sent"), eq(D.createdByUserId, ctx.user.id), visibleAccounts(ctx.user), like ? sql`(coalesce(${D.subject}, ${schema.messages.subject}, '') ilike ${like} or coalesce(${D.toAddr}, '') ilike ${like})` : undefined))
        .orderBy(desc(D.sentAt))
        .limit(limit ?? 50);
      return rows.map((x) => ({ ...x, text: x.text?.slice(0, 1000) }));
    },
  );

  tool(
    r,
    "list_followups",
    {
      title: "Follow-ups",
      description: `Sent mail still waiting for an answer ("remind me if no reply"): due ones first. openMessageId opens the conversation to reply in place. ${UNTRUSTED_NOTE}`,
      input: {},
    },
    async () =>
      (await listFollowUps(ctx.user)).map((f) => ({
        followUpId: f.id,
        state: f.state,
        to: f.to,
        subject: f.subject,
        from: f.accountLabel,
        sentAt: f.sentAt,
        remindAt: f.followUpAt,
        replied: f.replied,
        openMessageId: f.openId,
        text: f.text?.slice(0, 600),
      })),
  );

  tool(
    r,
    "update_followup",
    {
      title: "Snooze or stop a follow-up",
      description: "dismiss = stop reminding; later = check again in `days` (default 3).",
      input: { followUpId: uuid(), action: z.enum(["dismiss", "later"]), days: z.number().int().min(1).max(30).optional() },
      need: "draft",
    },
    async ({ followUpId, action, days }) => {
      const D = schema.drafts;
      const [row] = await db
        .select({ id: D.id })
        .from(D)
        .innerJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${D.accountId}, (select m.account_id from messages m where m.id = ${D.messageId}))`)
        .where(and(eq(D.id, followUpId), eq(D.status, "sent"), visibleAccounts(ctx.user)));
      if (!row) fail("Follow-up not found");
      if (action === "dismiss") await db.update(D).set({ followUpState: "dismissed" }).where(eq(D.id, followUpId));
      else await db.update(D).set({ followUpState: "waiting", followUpAt: new Date(Date.now() + (days ?? 3) * 86_400_000) }).where(eq(D.id, followUpId));
      await logAs(ctx, `followup.${action}`, followUpId, { days });
      return { ok: true };
    },
  );
}
