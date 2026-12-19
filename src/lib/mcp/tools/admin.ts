import { z } from "zod";
import Anthropic from "@anthropic-ai/sdk";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { BillingProfile, Brand } from "@/db/schema";
import { visibleAccounts } from "@/lib/access";
import { BillingProfileSchema } from "@/lib/billingProfile";
import { FEATURES, clearFeatureCache, featureStates } from "@/lib/features";
import { getAiConfig, getBillingReaderSetting, getMailPrefs, setSetting, UNDO_CHOICES } from "@/lib/settings";
import { trackingEnabled } from "@/lib/tracking";
import { enqueueSync, enqueueUnclassified } from "@/lib/queue";
import { saveFile, MAX_ATTACH_BYTES } from "@/lib/files";
import { extractText, MAX_KNOWLEDGE_FILE_BYTES, MAX_KNOWLEDGE_CHARS } from "@/lib/extract";
import { deleteSignature, generateSignature, getSignature, saveSignature, signatureCompanies } from "@/lib/signatures";
import { SORT_WINDOW_DAYS } from "@/components/labels";
import { accountRef, can, companyId, decodeFile, fail, logAs, tool, type Ctx, type Reg } from "./shared";

const slugify = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "company";
const MODEL_RE = /^[a-z0-9][a-z0-9.\-]{2,60}$/;

/** A company this user may write signatures for (staff: only companies of inboxes they see). */
async function signatureCompany(ctx: Ctx, ref: string) {
  const id = (await companyId(ctx, ref))!;
  if (!(await signatureCompanies(ctx.user)).some((c) => c.id === id)) fail("Company not found");
  return id;
}

const brandFields = {
  primaryColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  accentColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  font: z.string().max(80).optional(),
  tagline: z.string().max(120).optional(),
  website: z.string().max(200).optional(),
  phone: z.string().max(40).optional(),
  whatsapp: z.string().max(40).optional(),
  address: z.string().max(300).optional(),
  instagram: z.string().max(200).optional(),
  facebook: z.string().max(200).optional(),
  linkedin: z.string().max(200).optional(),
  pinterest: z.string().max(200).optional(),
  youtube: z.string().max(200).optional(),
  footerNote: z.string().max(300).optional(),
  trackOpens: z.boolean().optional(),
  signerName: z.string().max(80).optional(),
  signerTitle: z.string().max(80).optional(),
  signerPhone: z.string().max(40).optional(),
};

export function registerAdmin(r: Reg) {
  const { ctx } = r;
  const C = schema.companies;

  // ---------- companies ----------

  tool(
    r,
    "list_companies",
    { title: "List companies", description: "Companies (and the personal profile) with their tone, policies and hard rules, and the inboxes linked to each.", input: {} },
    async () => {
      const rows = await db
        .select({ id: C.id, name: C.name, kind: C.kind, tone: C.toneProfile, policies: C.policies, hardRules: C.hardRules })
        .from(C)
        .where(ctx.user.role === "owner" ? undefined : sql`${C.kind} <> 'personal'`)
        .orderBy(C.name);
      const inboxes = await db
        .select({ companyId: schema.accounts.companyId, email: schema.accounts.email })
        .from(schema.accounts)
        .where(visibleAccounts(ctx.user));
      return rows.map((c) => ({ ...c, inboxes: inboxes.filter((i) => i.companyId === c.id).map((i) => i.email) }));
    },
  );

  tool(
    r,
    "get_company",
    { title: "Company details", description: "One company: tone, policies, hard rules, branding, signer, billing profile, knowledge documents and quick files.", input: { company: z.string().describe("Name or id") } },
    async ({ company }) => {
      const id = (await companyId(ctx, company))!;
      const [c] = await db.select().from(C).where(eq(C.id, id));
      const knowledge = await db
        .select({ id: schema.knowledgeFiles.id, label: schema.knowledgeFiles.label, filename: schema.knowledgeFiles.filename, chars: sql<number>`length(${schema.knowledgeFiles.content})` })
        .from(schema.knowledgeFiles)
        .where(eq(schema.knowledgeFiles.companyId, id));
      const quick = await db.select({ id: schema.quickFiles.id, label: schema.quickFiles.label, filename: schema.quickFiles.filename, size: schema.quickFiles.size }).from(schema.quickFiles).where(eq(schema.quickFiles.companyId, id));
      const brand: Record<string, unknown> = { ...c.brand };
      for (const k of ["logoPath", "iconPath", "logoMime", "iconMime"]) delete brand[k];
      return {
        id: c.id,
        name: c.name,
        kind: c.kind,
        tone: c.toneProfile,
        policies: c.policies,
        hardRules: c.hardRules,
        brand: { ...brand, hasLogo: !!c.brand.logoPath },
        billing: can(ctx, "manage") ? c.billing : undefined,
        knowledgeDocuments: knowledge,
        quickFiles: quick,
      };
    },
  );

  tool(r, "create_company", { title: "Add a company", description: "Add a business company.", input: { name: z.string().min(1).max(80) }, need: "manage", owner: true }, async ({ name }) => {
    const base = slugify(name.trim());
    const taken = await db.select({ slug: C.slug }).from(C).where(like(C.slug, `${base}%`));
    let slug = base;
    for (let i = 2; taken.some((t) => t.slug === slug); i++) slug = `${base}-${i}`;
    const [c] = await db.insert(C).values({ name: name.trim(), slug }).returning({ id: C.id });
    await logAs(ctx, "company.created", c.id, { name });
    return { companyId: c.id };
  });

  tool(
    r,
    "update_company",
    {
      title: "Edit a company",
      description:
        "Change a company's name, tone, policies, hard rules (checked before every send), branding (colors #rrggbb, links, footer, read-status tracking) and signer (who signs replies). Only the fields you give change. The logo is uploaded in the app.",
      input: {
        company: z.string().describe("Name or id"),
        name: z.string().min(1).max(80).optional(),
        tone: z.string().max(20_000).optional(),
        policies: z.string().max(20_000).optional(),
        hardRules: z.string().max(20_000).optional(),
        ...brandFields,
      },
      need: "manage",
      owner: true,
    },
    async ({ company, name, tone, policies, hardRules, ...b }) => {
      const id = (await companyId(ctx, company))!;
      const [c] = await db.select({ brand: C.brand }).from(C).where(eq(C.id, id));
      const set: Partial<typeof C.$inferInsert> = {};
      if (name !== undefined) set.name = name.trim();
      if (tone !== undefined) set.toneProfile = tone;
      if (policies !== undefined) set.policies = policies;
      if (hardRules !== undefined) set.hardRules = hardRules;
      if (b.signerPhone && !/^[+()\d\s-]{6,40}$/.test(b.signerPhone)) fail("signerPhone: use digits, spaces and + only");
      const brandPatch = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined).map(([k, v]) => [k, typeof v === "string" ? v.trim() || undefined : v]));
      if (Object.keys(brandPatch).length) set.brand = { ...c.brand, ...brandPatch } as Brand;
      if (!Object.keys(set).length) fail("Nothing to change");
      await db.update(C).set(set).where(eq(C.id, id));
      await logAs(ctx, "company.updated", id, { fields: [...Object.keys(set).filter((k) => k !== "brand"), ...Object.keys(brandPatch)] });
      return { ok: true };
    },
  );

  tool(
    r,
    "update_billing_profile",
    {
      title: "Company billing profile",
      description: "Legal / tax identity used by Billing: legalName, entityType (llc, llp, proprietorship, pvt_ltd, partnership, other), country (IN), baseCurrency (INR), gstin, pan, ein, state, address, fyStartMonth (1-12), aliases (other names on invoices). Only the fields you give change; '' clears one.",
      input: {
        company: z.string(),
        legalName: z.string().max(160).optional(),
        entityType: z.string().optional(),
        country: z.string().max(2).optional(),
        baseCurrency: z.string().max(3).optional(),
        gstin: z.string().max(15).optional(),
        pan: z.string().max(10).optional(),
        ein: z.string().max(10).optional(),
        state: z.string().max(60).optional(),
        address: z.string().max(400).optional(),
        fyStartMonth: z.number().int().min(1).max(12).optional(),
        aliases: z.array(z.string().max(120)).max(20).optional(),
      },
      need: "manage",
      owner: true,
    },
    async ({ company, ...patch }) => {
      const id = (await companyId(ctx, company))!;
      const [c] = await db.select({ kind: C.kind, billing: C.billing }).from(C).where(eq(C.id, id));
      if (c.kind === "personal") fail("The personal profile has no billing profile.");
      const up = (v?: string) => (v === undefined ? undefined : v.trim().toUpperCase());
      const merged = { ...c.billing, ...Object.fromEntries(Object.entries({ ...patch, country: up(patch.country), baseCurrency: up(patch.baseCurrency), gstin: up(patch.gstin), pan: up(patch.pan) }).filter(([, v]) => v !== undefined)) };
      const parsed = BillingProfileSchema.safeParse(merged);
      if (!parsed.success) fail(parsed.error.issues[0]?.message ?? "Check the fields");
      const billing = Object.fromEntries(Object.entries(parsed.data!).filter(([, v]) => v !== undefined)) as BillingProfile;
      await db.update(C).set({ billing }).where(eq(C.id, id));
      await logAs(ctx, "company.billing_updated", id, { fields: Object.keys(patch) });
      return { ok: true, billing };
    },
  );

  tool(
    r,
    "delete_company",
    {
      title: "Delete a company",
      description: "Delete a company with its knowledge documents, quick files and billing data. Its inboxes stay connected, with no company. Type the company's exact name in confirmName. Cannot be undone.",
      input: { company: z.string(), confirmName: z.string() },
      need: "manage",
      owner: true,
      destructive: true,
    },
    async ({ company, confirmName }) => {
      const id = (await companyId(ctx, company))!;
      const [c] = await db.select({ name: C.name, kind: C.kind }).from(C).where(eq(C.id, id));
      if (c.kind === "personal") fail("The personal profile can't be deleted.");
      if (confirmName.trim() !== c.name) fail(`confirmName must be exactly "${c.name}"`);
      await db.delete(C).where(eq(C.id, id));
      await logAs(ctx, "company.deleted", id, { name: c.name });
      return { ok: true, deleted: c.name };
    },
  );

  // ---------- knowledge & quick files ----------

  tool(
    r,
    "add_knowledge",
    {
      title: "Add a knowledge document",
      description: `Give a company a document the AI reads before every draft (price list, FAQ, services). Pass \`text\`, or a file as contentBase64 + filename (PDF, Word, Excel, text; up to ${MAX_KNOWLEDGE_FILE_BYTES / 1024 / 1024} MB).`,
      input: { company: z.string(), label: z.string().max(120).optional(), text: z.string().max(MAX_KNOWLEDGE_CHARS).optional(), filename: z.string().max(200).optional(), contentBase64: z.string().optional(), mime: z.string().max(100).optional() },
      need: "manage",
      owner: true,
    },
    async (a) => {
      const id = (await companyId(ctx, a.company))!;
      let filename = a.filename?.trim() || `${(a.label || "note").replace(/[^\w .-]+/g, "")}.txt`;
      let data: Buffer;
      let content: string;
      if (a.contentBase64) {
        if (!a.filename) fail("Give the filename with contentBase64");
        data = decodeFile(a.contentBase64, MAX_KNOWLEDGE_FILE_BYTES, "Knowledge file");
        content = await extractText(filename, a.mime ?? "", data);
      } else if (a.text?.trim()) {
        content = a.text.trim();
        data = Buffer.from(content, "utf8");
        if (!/\.(txt|md)$/i.test(filename)) filename += ".txt";
      } else return fail("Give text, or contentBase64 + filename");
      const rel = await saveFile("quick", filename, data);
      const [k] = await db
        .insert(schema.knowledgeFiles)
        .values({ companyId: id, label: a.label?.trim() || filename.replace(/\.[^.]+$/, ""), filename, mime: a.mime ?? (a.contentBase64 ? null : "text/plain"), size: data.length, path: rel, content })
        .returning({ id: schema.knowledgeFiles.id, label: schema.knowledgeFiles.label });
      await logAs(ctx, "knowledge.added", id, { label: k.label, chars: content.length });
      return { knowledgeId: k.id, label: k.label, chars: content.length };
    },
  );

  tool(r, "remove_knowledge", { title: "Remove a knowledge document", description: "Remove a knowledge document (id from get_company).", input: { knowledgeId: z.string().uuid() }, need: "manage", owner: true }, async ({ knowledgeId }) => {
    const n = await db.delete(schema.knowledgeFiles).where(eq(schema.knowledgeFiles.id, knowledgeId)).returning({ id: schema.knowledgeFiles.id });
    if (!n.length) fail("Document not found");
    await logAs(ctx, "knowledge.removed", knowledgeId);
    return { ok: true };
  });

  tool(
    r,
    "add_quick_file",
    {
      title: "Add a quick file",
      description: "A file kept ready to attach to replies (catalog, rate list, company profile): contentBase64 + filename, up to 25 MB.",
      input: { company: z.string(), filename: z.string().min(1).max(200), contentBase64: z.string(), label: z.string().max(120).optional(), mime: z.string().max(100).optional() },
      need: "manage",
      owner: true,
    },
    async (a) => {
      const id = (await companyId(ctx, a.company))!;
      const data = decodeFile(a.contentBase64, MAX_ATTACH_BYTES, "Quick file");
      const rel = await saveFile("quick", a.filename, data);
      const [q] = await db.insert(schema.quickFiles).values({ companyId: id, label: a.label?.trim() || a.filename, path: rel, filename: a.filename, mime: a.mime ?? null, size: data.length }).returning({ id: schema.quickFiles.id });
      await logAs(ctx, "quick_file.added", id, { label: a.label || a.filename, size: data.length });
      return { quickFileId: q.id };
    },
  );

  tool(r, "remove_quick_file", { title: "Remove a quick file", description: "Remove a quick file (id from get_company).", input: { quickFileId: z.string().uuid() }, need: "manage", owner: true }, async ({ quickFileId }) => {
    const n = await db.delete(schema.quickFiles).where(eq(schema.quickFiles.id, quickFileId)).returning({ id: schema.quickFiles.id });
    if (!n.length) fail("Quick file not found");
    await logAs(ctx, "quick_file.removed", quickFileId);
    return { ok: true };
  });

  // ---------- signatures (your own, per company) ----------

  tool(
    r,
    "get_signature",
    { title: "My signature", description: "Your signature for one company (designed HTML + plain text), or null.", input: { company: z.string() } },
    async ({ company }) => getSignature(ctx.user.id, await signatureCompany(ctx, company)),
  );

  tool(
    r,
    "generate_signature",
    { title: "Design a signature", description: "The AI designs a signature card from the company's branding and your profile. Not saved: pass the result to save_signature.", input: { company: z.string(), wish: z.string().max(500).optional() }, need: "draft" },
    async ({ company, wish }) => generateSignature(ctx.user.id, await signatureCompany(ctx, company), wish ?? ""),
  );

  tool(
    r,
    "save_signature",
    { title: "Save my signature", description: "Save your signature for a company: html (designed card) and text (plain-text twin). Added under every mail you send from that company.", input: { company: z.string(), html: z.string().min(1).max(30_000), text: z.string().min(1).max(2000) }, need: "draft" },
    async ({ company, html, text }) => {
      const id = await signatureCompany(ctx, company);
      const saved = await saveSignature(ctx.user.id, id, { html, text });
      await logAs(ctx, "signature.saved", id);
      return saved;
    },
  );

  tool(r, "delete_signature", { title: "Remove my signature", description: "Remove your signature for a company.", input: { company: z.string() }, need: "draft" }, async ({ company }) => {
    const id = await signatureCompany(ctx, company);
    await deleteSignature(ctx.user.id, id);
    await logAs(ctx, "signature.deleted", id);
    return { ok: true };
  });

  // ---------- inboxes ----------

  tool(r, "list_accounts", { title: "List inboxes", description: "Connected inboxes: address, nickname, provider, health, company, notifications, last sync.", input: {} }, async () => {
    const A = schema.accounts;
    const rows = await db
      .select({
        accountId: A.id,
        email: A.email,
        nickname: A.nickname,
        provider: A.provider,
        status: A.status,
        lastError: A.lastError,
        company: C.name,
        alsoCompanyIds: A.alsoCompanyIds,
        isPersonal: A.isPersonal,
        notify: A.notify,
        lastSyncedAt: A.lastSyncedAt,
        sortOrder: A.sortOrder,
        folders: A.folders,
      })
      .from(A)
      .leftJoin(C, eq(C.id, A.companyId))
      .where(visibleAccounts(ctx.user))
      .orderBy(A.sortOrder, A.email);
    const names = new Map((await db.select({ id: C.id, name: C.name }).from(C)).map((c) => [c.id, c.name]));
    return rows.map(({ alsoCompanyIds, folders, ...a }) => ({
      ...a,
      alsoUsedFor: alsoCompanyIds.map((id) => names.get(id)).filter(Boolean),
      folders: folders?.map((f) => ({ id: f.id, name: f.name, kind: f.kind })) ?? undefined,
    }));
  });

  tool(
    r,
    "update_account",
    {
      title: "Edit an inbox",
      description: "Nickname, which company it belongs to (or the personal profile), other companies it also receives mail for (Billing searches it for them), notifications (important / all / off) and sidebar position.",
      input: {
        account: z.string().describe("Address, nickname or id"),
        nickname: z.string().max(40).nullable().optional(),
        company: z.string().nullable().optional().describe("Company name or id; null = none"),
        alsoUsedFor: z.array(z.string()).max(20).optional().describe("Other business companies"),
        notify: z.enum(["important", "all", "off"]).optional(),
        sortOrder: z.number().int().min(0).max(1000).optional(),
      },
      need: "manage",
      owner: true,
    },
    async (a) => {
      const acc = await accountRef(ctx, a.account);
      const set: Partial<typeof schema.accounts.$inferInsert> = {};
      if (a.nickname !== undefined) set.nickname = a.nickname?.trim() || null;
      if (a.company !== undefined) {
        const cid = a.company ? (await companyId(ctx, a.company))! : null;
        const [p] = cid ? await db.select({ kind: C.kind }).from(C).where(eq(C.id, cid)) : [];
        set.companyId = cid;
        set.isPersonal = p?.kind === "personal";
      }
      if (a.alsoUsedFor) {
        const ids = [];
        for (const ref of a.alsoUsedFor) ids.push((await companyId(ctx, ref))!);
        const main = set.companyId !== undefined ? set.companyId : acc.companyId;
        set.alsoCompanyIds = ids.length ? (await db.select({ id: C.id }).from(C).where(and(inArray(C.id, ids), eq(C.kind, "business")))).map((x) => x.id).filter((x) => x !== main) : [];
      }
      if (a.notify) set.notify = a.notify;
      if (a.sortOrder !== undefined) set.sortOrder = a.sortOrder;
      if (!Object.keys(set).length) fail("Nothing to change");
      await db.update(schema.accounts).set(set).where(eq(schema.accounts.id, acc.id));
      await logAs(ctx, "account.updated", acc.id, set);
      return { ok: true };
    },
  );

  tool(r, "sync_account", { title: "Check for new mail now", description: "Fetch new mail for an inbox right away.", input: { account: z.string() }, need: "manage", owner: true }, async ({ account }) => {
    const acc = await accountRef(ctx, account);
    await enqueueSync(acc.id, "manual");
    return { ok: true, queued: acc.email };
  });

  // ---------- settings ----------

  tool(r, "get_settings", { title: "App settings", description: "AI models (never the keys), invoice reader, Undo Send delay, default sending inbox, read-status tracking, background features, unsorted mail.", input: {}, need: "manage", owner: true }, async () => {
    const cfg = await getAiConfig(true);
    const prefs = await getMailPrefs();
    const [{ n }] = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from messages m left join classifications c on c.message_id = m.id
      where c.message_id is null and m.is_outgoing = false and m.blocked = false and m.source is distinct from 'harvest' and m.received_at > now() - make_interval(days => ${SORT_WINDOW_DAYS})`);
    return {
      ai: { anthropicKeySet: !!cfg.anthropicKey, anthropicKeyFrom: cfg.source.anthropicKey, voyageKeySet: !!cfg.voyageKey, classifyModel: cfg.classifyModel, draftModel: cfg.draftModel },
      invoiceReader: await getBillingReaderSetting(),
      undoSendSeconds: prefs.undoSeconds,
      defaultFromAccountId: prefs.defaultFrom,
      readStatusTracking: await trackingEnabled(),
      backgroundFeatures: (await featureStates()).map((f) => ({ key: f.key, label: f.label, on: f.on, hint: f.hint })),
      unsortedRecentMail: n,
      note: `API keys and mailbox passwords can only be changed in the app (Settings → AI, Accounts). Mail older than ${SORT_WINDOW_DAYS} days is not AI-sorted.`,
    };
  });

  tool(
    r,
    "update_settings",
    {
      title: "Change settings",
      description: `Change app settings (owner). undoSendSeconds: ${UNDO_CHOICES.join("/")}. defaultFrom: inbox for new mail (null = ask). invoiceReader: auto (AI when a key is set) or local (never the AI). features: { key: on/off } for ${FEATURES.map((f) => f.key).join(", ")}. Models are checked with Anthropic first. API keys are not changed here.`,
      input: {
        classifyModel: z.string().optional(),
        draftModel: z.string().optional(),
        invoiceReader: z.enum(["auto", "local"]).optional(),
        undoSendSeconds: z.number().int().optional(),
        defaultFrom: z.string().nullable().optional(),
        readStatusTracking: z.boolean().optional(),
        features: z.record(z.string(), z.boolean()).optional(),
      },
      need: "manage",
      owner: true,
    },
    async (a) => {
      const changed: string[] = [];
      if (a.classifyModel || a.draftModel) {
        const cfg = await getAiConfig(true);
        for (const [k, m] of [["ai_model_classify", a.classifyModel], ["ai_model_draft", a.draftModel]] as const) {
          if (!m) continue;
          if (!MODEL_RE.test(m)) fail(`"${m}" is not a model name`);
          if (cfg.anthropicKey) {
            try {
              await new Anthropic({ apiKey: cfg.anthropicKey, maxRetries: 0, timeout: 15_000 }).models.retrieve(m);
            } catch (e) {
              fail(e instanceof Anthropic.NotFoundError ? `Model "${m}" was not found for this key.` : `Anthropic did not accept "${m}": ${(e as Error).message.slice(0, 120)}`);
            }
          }
          await setSetting(k, m);
          changed.push(k);
        }
      }
      if (a.invoiceReader) {
        await setSetting("billing_reader", a.invoiceReader === "auto" ? null : "local");
        changed.push("invoiceReader");
      }
      if (a.undoSendSeconds !== undefined) {
        if (!(UNDO_CHOICES as readonly number[]).includes(a.undoSendSeconds)) fail(`undoSendSeconds must be one of ${UNDO_CHOICES.join(", ")}`);
        await setSetting("undo_seconds", String(a.undoSendSeconds));
        changed.push("undoSendSeconds");
      }
      if (a.defaultFrom !== undefined) {
        await setSetting("default_from_account", a.defaultFrom ? (await accountRef(ctx, a.defaultFrom)).id : null);
        changed.push("defaultFrom");
      }
      if (a.readStatusTracking !== undefined) {
        await setSetting("track_opens", a.readStatusTracking ? "on" : "off");
        changed.push("readStatusTracking");
      }
      for (const [key, on] of Object.entries(a.features ?? {})) {
        if (!FEATURES.some((f) => f.key === key)) fail(`Unknown feature "${key}"`);
        await setSetting(`feature_${key}`, on ? null : "off");
        changed.push(`feature_${key}`);
      }
      if (!changed.length) fail("Nothing to change");
      clearFeatureCache();
      await logAs(ctx, "settings.updated", null, { changed });
      return { ok: true, changed };
    },
  );

  tool(r, "sort_unsorted_now", { title: "Sort unsorted mail now", description: `Queue AI sorting for recent incoming mail that has no category yet (last ${SORT_WINDOW_DAYS} days).`, input: {}, need: "manage", owner: true }, async () => {
    const n = await enqueueUnclassified(500);
    await logAs(ctx, "settings.sort_backlog", null, { queued: n });
    return { queued: n };
  });

}
