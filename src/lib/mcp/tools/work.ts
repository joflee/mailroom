import { z } from "zod";
import { desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { visibleAccounts } from "@/lib/access";
import { listInbox } from "@/lib/inbox";
import { canSeeTask, listTasks } from "@/lib/tasks";
import { enrichContacts, listContacts, refreshContacts, type ContactSort } from "@/lib/contacts";
import { companyId, fail, isoDay, logAs, needMessage, tool, UNTRUSTED_NOTE, uuid, type Reg } from "./shared";

export function registerWork(r: Reg) {
  const { ctx } = r;

  // ---------- inbox at a glance (same as the in-app assistant) ----------

  tool(
    r,
    "inbox_overview",
    {
      title: "What came in",
      description: `Counts of new mail per company and category for a recent period (default: since midnight today, India time), plus the important ones. ${UNTRUSTED_NOTE}`,
      input: { hours: z.number().int().min(1).max(24 * 14).optional(), company: z.string().optional() },
    },
    async ({ hours, company }) => {
      const since = hours ? new Date(Date.now() - hours * 3600_000) : new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) + "T00:00:00+05:30");
      const rows = await listInbox(ctx.user, { view: "all", after: since, companyId: await companyId(ctx, company), limit: 150 });
      const byCompany: Record<string, Record<string, number>> = {};
      for (const x of rows) {
        const k = x.isPersonal ? "Personal" : x.companyName ?? x.accountEmail;
        const cat = x.category ?? "not sorted yet";
        byCompany[k] ??= {};
        byCompany[k][cat] = (byCompany[k][cat] ?? 0) + 1;
      }
      const important = rows.filter((x) => ["lead", "order", "inquiry", "support"].includes(x.category ?? "") || x.priority === "urgent").slice(0, 25);
      return {
        since: since.toISOString(),
        totalConversations: rows.length,
        byCompany,
        important: important.map((x) => ({ messageId: x.id, from: x.fromName ? `${x.fromName} <${x.fromEmail}>` : x.fromEmail, subject: x.subject, category: x.category, priority: x.priority, summary: x.summary, status: x.status })),
        note: UNTRUSTED_NOTE,
      };
    },
  );

  tool(
    r,
    "list_pending",
    {
      title: "Waiting for a reply",
      description: `Conversations still waiting for the owner's reply (last mail is from the customer, not replied). ${UNTRUSTED_NOTE}`,
      input: { company: z.string().optional(), days: z.number().int().min(1).max(60).optional(), limit: z.number().int().min(1).max(50).optional() },
    },
    async ({ company, days, limit }) => {
      const rows = await listInbox(ctx.user, { view: "important", after: new Date(Date.now() - (days ?? 7) * 86_400_000), companyId: await companyId(ctx, company), limit: 200 });
      const pending = rows.filter((x) => x.status !== "replied" && x.status !== "closed" && ["lead", "order", "inquiry", "support", null].includes(x.category as never));
      return {
        count: pending.length,
        conversations: pending.slice(0, limit ?? 20).map((x) => ({ messageId: x.id, from: x.fromName ? `${x.fromName} <${x.fromEmail}>` : x.fromEmail, subject: x.subject, received: x.receivedAt.toISOString(), category: x.category, priority: x.priority, summary: x.summary })),
        note: UNTRUSTED_NOTE,
      };
    },
  );

  // ---------- tasks ----------

  tool(
    r,
    "list_tasks",
    { title: "List tasks", description: `To-dos found in mail by the AI or added by hand. status: open (default) or done. ${UNTRUSTED_NOTE}`, input: { status: z.enum(["open", "done"]).optional(), company: z.string().optional() } },
    async ({ status, company }) => {
      const rows = await listTasks(ctx.user, status ?? "open");
      const cName = company ? (await db.select({ name: schema.companies.name }).from(schema.companies).where(eq(schema.companies.id, (await companyId(ctx, company))!)))[0]?.name : null;
      return rows
        .filter((t) => !cName || t.company === cName)
        .map((t) => ({ taskId: t.id, title: t.title, details: t.details, due: t.due, status: t.status, source: t.source, company: t.isPersonal ? "Personal" : t.company, inbox: t.inbox, messageId: t.messageId, doneAt: t.doneAt, doneBy: t.doneBy, doneNote: t.doneNote }));
    },
  );

  tool(
    r,
    "create_task",
    { title: "Add a task", description: "Add a to-do by hand, optionally linked to a mail. due = YYYY-MM-DD.", input: { title: z.string().min(1).max(200), due: isoDay().optional(), messageId: uuid().optional() }, need: "draft" },
    async ({ title, due, messageId }) => {
      const link = messageId ? await needMessage(ctx, messageId) : null;
      const [row] = await db
        .insert(schema.tasks)
        .values({ title: title.trim(), due: due ?? null, source: "manual", createdByUserId: ctx.user.id, ...(link ? { accountId: link.m.accountId, threadId: link.m.threadId, messageId: link.m.id } : {}) })
        .onConflictDoNothing()
        .returning({ id: schema.tasks.id });
      await logAs(ctx, "task.created", row?.id, { title });
      return { taskId: row?.id ?? null, existed: !row };
    },
  );

  tool(
    r,
    "update_task",
    {
      title: "Update a task",
      description: "Tick off (done), dismiss, reopen, rename or change the due date (YYYY-MM-DD, or null to clear).",
      input: { taskId: uuid(), status: z.enum(["open", "done", "dismissed"]).optional(), title: z.string().min(1).max(200).optional(), due: isoDay().nullable().optional() },
      need: "draft",
    },
    async ({ taskId, status, title, due }) => {
      if (!(await canSeeTask(ctx.user, taskId))) fail("Task not found");
      const set: Partial<typeof schema.tasks.$inferInsert> = {};
      if (status) Object.assign(set, { status, doneAt: status === "open" ? null : new Date(), doneBy: status === "done" ? "user" : null, doneNote: null, doneMessageId: null });
      if (title) set.title = title.trim();
      if (due !== undefined) set.due = due;
      if (!Object.keys(set).length) fail("Nothing to change");
      await db.update(schema.tasks).set(set).where(eq(schema.tasks.id, taskId));
      await logAs(ctx, "task.updated", taskId, { status, title, due });
      return { ok: true };
    },
  );

  // ---------- contacts ----------

  tool(
    r,
    "list_contacts",
    {
      title: "Contacts",
      description: `Clients, vendors and people you mail with, built from mail: name, phone, place, type, counts, owner notes and the AI's note. ${UNTRUSTED_NOTE}`,
      input: {
        q: z.string().max(100).optional().describe("Name, address, phone, place or note words"),
        company: z.string().optional(),
        kind: z.enum(["customer", "vendor", "personal", "other"]).optional(),
        sort: z.enum(["recent", "name", "mails", "oldest"]).optional(),
        hidden: z.boolean().optional().describe("List the hidden ones instead"),
        limit: z.number().int().min(1).max(500).optional(),
      },
    },
    async (a) => {
      const rows = await listContacts(ctx.user, { q: a.q, companyId: await companyId(ctx, a.company), kind: a.kind, sort: a.sort as ContactSort | undefined, hidden: a.hidden });
      return rows.slice(0, a.limit ?? 50).map((c) => ({
        contactId: c.id,
        email: c.email,
        name: c.name,
        phone: c.phone,
        location: c.location,
        kind: c.kind,
        notes: c.notes,
        aiNote: ctx.user.role === "owner" ? c.aiNote : null, // built from every inbox, personal ones too
        mailsIn: c.mailCount,
        mailsOut: c.sentCount,
        firstAt: c.firstAt,
        lastAt: c.lastAt,
        lastSubject: c.lastSubject,
        lastMessageId: c.lastMessageId,
      }));
    },
  );

  tool(
    r,
    "update_contact",
    {
      title: "Edit a contact",
      description: "Change a contact's name, phone, place, type or your notes, or hide them from the list. Hand-made changes are kept when contacts refresh.",
      input: {
        contactId: uuid(),
        name: z.string().max(160).nullable().optional(),
        phone: z.string().max(160).nullable().optional(),
        location: z.string().max(160).nullable().optional(),
        kind: z.enum(["customer", "vendor", "personal", "other"]).optional(),
        notes: z.string().max(5000).optional(),
        hidden: z.boolean().optional(),
      },
      need: "manage",
      owner: true,
    },
    async ({ contactId, ...b }) => {
      const set: Partial<typeof schema.contacts.$inferInsert> = {};
      for (const k of ["name", "phone", "location"] as const)
        if (b[k] !== undefined) {
          set[k] = b[k]?.trim() || null;
          set.edited = true;
        }
      if (b.kind) Object.assign(set, { kind: b.kind, edited: true });
      if (b.notes !== undefined) set.notes = b.notes.trim();
      if (b.hidden !== undefined) set.hidden = b.hidden;
      if (!Object.keys(set).length) fail("Nothing to change");
      const [row] = await db.update(schema.contacts).set(set).where(eq(schema.contacts.id, contactId)).returning({ id: schema.contacts.id });
      if (!row) fail("Contact not found");
      await logAs(ctx, "contact.updated", contactId, { fields: Object.keys(set) });
      return { ok: true };
    },
  );

  tool(
    r,
    "refresh_contacts",
    {
      title: "Refresh contacts",
      description: "Rebuild the contact list from mail now. With contactId: only re-write that contact's AI note (uses the AI).",
      input: { contactId: uuid().optional() },
      need: "manage",
      owner: true,
    },
    async ({ contactId }) => {
      if (contactId) {
        const n = await enrichContacts({ ids: [contactId] });
        const [c] = await db.select({ name: schema.contacts.name, aiNote: schema.contacts.aiNote, phone: schema.contacts.phone, location: schema.contacts.location }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
        if (!c) fail("Contact not found");
        return { updated: n > 0, ...c, note: UNTRUSTED_NOTE };
      }
      await refreshContacts();
      await logAs(ctx, "contacts.refreshed");
      return { ok: true };
    },
  );

  // ---------- what the AI learned ----------

  tool(
    r,
    "list_memories",
    {
      title: "What the AI learned",
      description: "Notes the AI uses when writing replies. status: proposed (waiting for approval), approved, rejected.",
      input: { status: z.enum(["proposed", "approved", "rejected"]).optional() },
      need: "manage",
      owner: true,
    },
    async ({ status }) =>
      db
        .select({ memoryId: schema.agentMemory.id, note: schema.agentMemory.note, company: schema.companies.name, status: schema.agentMemory.status, source: schema.agentMemory.source, why: schema.agentMemory.evidence, createdAt: schema.agentMemory.createdAt })
        .from(schema.agentMemory)
        .leftJoin(schema.companies, eq(schema.companies.id, schema.agentMemory.companyId))
        .where(status ? eq(schema.agentMemory.status, status) : undefined)
        .orderBy(desc(schema.agentMemory.createdAt))
        .limit(300),
  );

  tool(
    r,
    "propose_memory",
    {
      title: "Suggest a note to remember",
      description: "Suggest a lasting note for the app's AI (a preference, customer fact, policy or decision the owner told you). It is used only after the owner approves it on 'What I learned'.",
      input: { note: z.string().min(5).max(500), company: z.string().optional().describe("Company name, or omit for all"), why: z.string().max(500).optional() },
      need: "draft",
    },
    async ({ note, company, why }) => {
      const [m] = await db.insert(schema.agentMemory).values({ companyId: (await companyId(ctx, company)) ?? null, note, source: "chat", evidence: why ?? `via ${ctx.agent}` }).returning({ id: schema.agentMemory.id });
      await logAs(ctx, "memory.proposed", m.id, { note });
      return { memoryId: m.id, status: "proposed — waiting for the owner's approval" };
    },
  );

  tool(
    r,
    "review_memory",
    {
      title: "Approve or reject a note",
      description: "Approve or reject a proposed note (or change an approved one). note / company optionally rewrite it; company '' = all companies.",
      input: { memoryId: uuid(), decision: z.enum(["approved", "rejected"]), note: z.string().min(3).max(500).optional(), company: z.string().optional() },
      need: "manage",
      owner: true,
    },
    async ({ memoryId, decision, note, company }) => {
      const set: Partial<typeof schema.agentMemory.$inferInsert> = { status: decision, reviewedAt: new Date() };
      if (note) set.note = note.trim();
      if (company !== undefined) set.companyId = company === "" ? null : ((await companyId(ctx, company)) ?? null);
      const [m] = await db.update(schema.agentMemory).set(set).where(eq(schema.agentMemory.id, memoryId)).returning({ id: schema.agentMemory.id });
      if (!m) fail("Note not found");
      await logAs(ctx, `memory.${decision}`, memoryId, note ? { note } : undefined);
      return { ok: true };
    },
  );

  tool(
    r,
    "add_memory",
    { title: "Add an approved note", description: "Add a note the AI uses right away (the owner's own rule or fact).", input: { note: z.string().min(3).max(500), company: z.string().optional() }, need: "manage", owner: true },
    async ({ note, company }) => {
      const [m] = await db.insert(schema.agentMemory).values({ note: note.trim(), companyId: (await companyId(ctx, company)) ?? null, source: "manual", status: "approved", reviewedAt: new Date() }).returning({ id: schema.agentMemory.id });
      await logAs(ctx, "memory.added", m.id, { note });
      return { memoryId: m.id };
    },
  );

  // ---------- me ----------

  tool(r, "get_me", { title: "Who am I", description: "The signed-in user, their role and what this token may do.", input: {} }, async () => {
    const [u] = await db.select({ name: schema.users.name, email: schema.users.email, role: schema.users.role, phone: schema.users.phone, jobTitle: schema.users.jobTitle }).from(schema.users).where(eq(schema.users.id, ctx.user.id));
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.accounts).where(visibleAccounts(ctx.user));
    return { ...u, tokenScope: ctx.scope, agent: ctx.agent, inboxes: n };
  });

  tool(
    r,
    "update_profile",
    {
      title: "Edit my profile",
      description: "Your name, phone and job title (used in signatures and replies).",
      input: { name: z.string().min(1).max(80).optional(), phone: z.string().max(40).nullable().optional(), jobTitle: z.string().max(80).nullable().optional() },
      need: "manage",
    },
    async (b) => {
      const clean = (v: string) => v.replace(/[\u0000-\u001f]/g, "").trim();
      const set: Partial<typeof schema.users.$inferInsert> = {};
      if (b.name !== undefined) set.name = clean(b.name) || fail("Your name can't be empty.");
      if (b.phone !== undefined) {
        const p = b.phone ? clean(b.phone) : "";
        if (p && !/^[+()\d\s-]{6,40}$/.test(p)) fail("Use digits, spaces and + only, e.g. +91 98765 43210.");
        set.phone = p || null;
      }
      if (b.jobTitle !== undefined) set.jobTitle = b.jobTitle ? clean(b.jobTitle) || null : null;
      if (!Object.keys(set).length) fail("Nothing to change");
      await db.update(schema.users).set(set).where(eq(schema.users.id, ctx.user.id));
      await logAs(ctx, "profile.updated", ctx.user.id, { fields: Object.keys(set) });
      return { ok: true };
    },
  );

}
