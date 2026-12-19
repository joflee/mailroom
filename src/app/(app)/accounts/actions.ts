"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { audit } from "@/lib/audit";
import { enqueueSync } from "@/lib/queue";

/** The owner's own name for an inbox (empty = show the address). */
export async function renameAccount(id: string, nickname: string) {
  const user = await requireOwner();
  const name = nickname.trim().slice(0, 40) || null;
  await db.update(schema.accounts).set({ nickname: name }).where(eq(schema.accounts.id, id));
  await audit("account.renamed", { userId: user.id, target: id, details: { nickname: name } });
  revalidatePath("/", "layout");
}

export async function updateAccount(form: FormData) {
  const user = await requireOwner();
  const id = String(form.get("id"));
  const nickname = String(form.get("nickname") ?? "").trim().slice(0, 40) || null;
  const companyId = String(form.get("companyId") ?? "") || null;
  const [profile] = companyId ? await db.select({ kind: schema.companies.kind }).from(schema.companies).where(eq(schema.companies.id, companyId)) : [];
  // no company chosen: keep what the inbox was (a personal Gmail stays private from staff)
  const [cur] = companyId ? [] : await db.select({ isPersonal: schema.accounts.isPersonal }).from(schema.accounts).where(eq(schema.accounts.id, id));
  const isPersonal = companyId ? profile?.kind === "personal" : (cur?.isPersonal ?? false);
  // "Also used for": other business companies this inbox receives mail for (Billing searches it for them too)
  const wanted = form.getAll("alsoCompanyIds").map(String).filter((v) => /^[0-9a-f-]{36}$/i.test(v) && v !== companyId);
  const alsoCompanyIds = wanted.length
    ? (await db.select({ id: schema.companies.id }).from(schema.companies).where(and(inArray(schema.companies.id, wanted), eq(schema.companies.kind, "business")))).map((r) => r.id)
    : [];
  const n = String(form.get("notify") ?? "");
  const notify = n === "all" || n === "off" ? n : "important";
  await db.update(schema.accounts).set({ companyId, alsoCompanyIds, isPersonal, nickname, notify }).where(eq(schema.accounts.id, id));
  await audit("account.updated", { userId: user.id, target: id, details: { companyId, alsoCompanyIds, isPersonal, nickname, notify } });
  revalidatePath("/", "layout");
}

export async function syncNow(form: FormData) {
  await requireOwner();
  await enqueueSync(String(form.get("id")), "manual");
  revalidatePath("/accounts");
}

/** New sidebar order: ids in the order they should appear. */
export async function reorderAccounts(ids: string[]) {
  const user = await requireOwner();
  const clean = ids.filter((i) => /^[0-9a-f-]{36}$/i.test(i)).slice(0, 200);
  for (const [i, id] of clean.entries()) await db.update(schema.accounts).set({ sortOrder: i + 1 }).where(eq(schema.accounts.id, id));
  await audit("account.reordered", { userId: user.id, details: { count: clean.length } });
  revalidatePath("/", "layout");
}
