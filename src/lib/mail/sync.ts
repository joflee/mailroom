import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { backfillAccount, startWatch, syncAccount } from "@/lib/google/gmail";
import { syncImapAccount } from "@/lib/imap/sync";
import { syncZohoAccount } from "@/lib/zoho/sync";

type OnNew = (messageId: string) => Promise<void>;

async function provider(accountId: string) {
  const [a] = await db.select({ p: schema.accounts.provider }).from(schema.accounts).where(eq(schema.accounts.id, accountId));
  return a?.p ?? "gmail";
}

/** Incremental sync for any provider. */
export async function syncAny(accountId: string, onNew: OnNew) {
  const p = await provider(accountId);
  if (p === "imap") return syncImapAccount(accountId, onNew);
  if (p === "zoho_mcp") return syncZohoAccount(accountId, onNew);
  return syncAccount(accountId, onNew);
}

/** First load after connecting (30 days) + push watch where the provider has one. */
export async function backfillAny(accountId: string, onNew: OnNew) {
  const p = await provider(accountId);
  if (p === "imap") return syncImapAccount(accountId, onNew);
  if (p === "zoho_mcp") return syncZohoAccount(accountId, onNew);
  const r = await backfillAccount(accountId, onNew);
  await startWatch(accountId).catch((e) => console.error("[watch]", e?.message ?? e));
  return r;
}

export async function renewWatch(accountId: string) {
  const p = await provider(accountId);
  return p === "gmail" ? startWatch(accountId) : { skipped: p };
}
