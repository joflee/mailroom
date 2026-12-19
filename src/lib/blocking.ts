import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import { visibleAccounts } from "@/lib/access";
import { enqueueMailAction } from "@/lib/queue";

type Viewer = Parameters<typeof visibleAccounts>[0];
export type BlockScope = "sender" | "domain";

const hostOf = (email: string) => email.toLowerCase().split("@")[1] ?? "";
export const validSender = (s: unknown): s is string => typeof s === "string" && s.length < 200 && /^[^\s@<>]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(s);
export const validDomain = (s: unknown): s is string => typeof s === "string" && s.length < 200 && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s);
/** Public mail providers: blocking the domain would hide everyone who uses it, so only single senders there. */
const PUBLIC_MAIL = /(^|\.)(gmail|googlemail|yahoo|ymail|rocketmail|outlook|hotmail|live|msn|icloud|me|mac|aol|rediffmail|proton|protonmail|pm|zoho|zohomail|gmx|mail|yandex)\.[a-z.]{2,}$/i;
export const canBlockDomain = (domain: string, ownDomains: string[] = []) =>
  validDomain(domain) && !PUBLIC_MAIL.test(domain) && !ownDomains.some((d) => d === domain.toLowerCase() || domain.toLowerCase().endsWith(`.${d}`));
/** Domains of your own inboxes (never blockable as a whole). */
export async function ownDomains() {
  const rows = await db.select({ email: schema.accounts.email }).from(schema.accounts);
  return [...new Set(rows.map((r) => hostOf(r.email)).filter((h) => h && !PUBLIC_MAIL.test(h)))];
}

/** Which rule (if any) covers this sender: their own address, or their domain (sub-domains included). Block wins over quiet. */
export async function ruleFor(fromEmail: string | null | undefined) {
  if (!fromEmail) return null;
  const email = fromEmail.toLowerCase();
  const host = hostOf(email);
  const rows = await db
    .select({ id: schema.hideRules.id, scope: schema.hideRules.scope, value: schema.hideRules.value, mode: schema.hideRules.mode })
    .from(schema.hideRules)
    .where(
      sql`(${schema.hideRules.scope} = 'sender' and ${schema.hideRules.value} = ${email})
       or (${schema.hideRules.scope} = 'domain' and (${host} = ${schema.hideRules.value} or ${host} like '%.' || ${schema.hideRules.value}))`,
    );
  return rows.find((r) => r.mode === "block") ?? rows[0] ?? null;
}

/** Mail covered by one rule (values are validated, so no LIKE wildcards can sneak in). */
function matches(scope: BlockScope, value: string): SQL {
  return scope === "sender"
    ? sql`lower(${schema.messages.fromEmail}) = ${value}`
    : sql`(lower(${schema.messages.fromEmail}) like ${"%@" + value} or lower(${schema.messages.fromEmail}) like ${"%." + value})`;
}

/**
 * "Never show": future mail is hidden, read, archived in Gmail and skipped by AI.
 * Mail already here gets the same treatment (archived, never deleted). Returns how many mails it covered.
 */
export async function blockSender(viewer: Viewer, scope: BlockScope, value: string, fromMessageId?: string) {
  value = value.toLowerCase();
  const [have] = await db.select({ id: schema.hideRules.id }).from(schema.hideRules).where(and(eq(schema.hideRules.scope, scope), eq(schema.hideRules.value, value)));
  let ruleId = have?.id;
  if (have) await db.update(schema.hideRules).set({ mode: "block" }).where(eq(schema.hideRules.id, have.id));
  else [{ id: ruleId }] = await db.insert(schema.hideRules).values({ scope, value, mode: "block", createdFromMessageId: fromMessageId ?? null }).returning({ id: schema.hideRules.id });

  const visible = db.select({ id: schema.accounts.id }).from(schema.accounts).where(visibleAccounts(viewer));
  const rows = await db
    .update(schema.messages)
    .set({ hidden: true, blocked: true, isRead: true })
    .where(and(matches(scope, value), eq(schema.messages.isOutgoing, false), inArray(schema.messages.accountId, visible)))
    .returning({ id: schema.messages.id });
  const ids = rows.map((r) => r.id);
  if (ids.length) {
    // their to-dos go too (e.g. "pack the Flipkart order")
    await db.update(schema.tasks).set({ status: "dismissed" }).where(and(inArray(schema.tasks.messageId, ids), eq(schema.tasks.status, "open")));
    for (let i = 0; i < ids.length; i += 200) {
      await enqueueMailAction({ kind: "read", messageIds: ids.slice(i, i + 200) });
      await enqueueMailAction({ kind: "archive", messageIds: ids.slice(i, i + 200) });
    }
  }
  return { ruleId: ruleId!, count: ids.length };
}

/** Undo a block: the mail shows again (it stays read and archived in Gmail). A remaining quiet rule keeps it in Promotions. */
export async function unblockRule(ruleId: string) {
  const [rule] = await db.delete(schema.hideRules).where(eq(schema.hideRules.id, ruleId)).returning();
  if (!rule || (rule.scope !== "sender" && rule.scope !== "domain")) return 0;
  const rows = await db
    .update(schema.messages)
    .set({ blocked: false, hidden: false })
    .where(and(matches(rule.scope, rule.value), eq(schema.messages.blocked, true)))
    .returning({ id: schema.messages.id, fromEmail: schema.messages.fromEmail });
  // still covered by another rule (a mute, or a wider block)? put those back
  const senders = [...new Set(rows.map((r) => r.fromEmail?.toLowerCase()).filter(Boolean))] as string[];
  for (const s of senders) {
    const other = await ruleFor(s);
    if (other) {
      await db
        .update(schema.messages)
        .set({ hidden: true, blocked: other.mode === "block" })
        .where(and(sql`lower(${schema.messages.fromEmail}) = ${s}`, eq(schema.messages.isOutgoing, false)));
    }
  }
  return rows.length;
}

/** For Settings: every sender and domain you blocked or muted. */
export async function listRules() {
  return db
    .select({ id: schema.hideRules.id, scope: schema.hideRules.scope, value: schema.hideRules.value, mode: schema.hideRules.mode, createdAt: schema.hideRules.createdAt })
    .from(schema.hideRules)
    .where(inArray(schema.hideRules.scope, ["sender", "domain"]))
    .orderBy(sql`${schema.hideRules.createdAt} desc`);
}
