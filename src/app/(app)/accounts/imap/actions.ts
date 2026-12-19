"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { decrypt, encrypt } from "@/lib/crypto";
import { audit } from "@/lib/audit";
import { getBoss, JOBS } from "@/lib/queue";
import { testConnection, type ImapSettings } from "@/lib/imap/client";

export type ImapFormState = { error?: string } | undefined;

const host = (v: FormDataEntryValue | null) => String(v ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "");
const port = (v: FormDataEntryValue | null, d: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : d;
};

export async function saveImapAccount(_: ImapFormState, form: FormData): Promise<ImapFormState> {
  const user = await requireOwner();
  const id = String(form.get("id") ?? "") || null;
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const passwordIn = String(form.get("password") ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Type the full e-mail address" };

  const settings: ImapSettings = {
    preset: String(form.get("preset") ?? "custom"),
    username: String(form.get("username") ?? "").trim() || email,
    imapHost: host(form.get("imapHost")),
    imapPort: port(form.get("imapPort"), 993),
    imapSecure: form.get("imapSecure") === "on",
    smtpHost: host(form.get("smtpHost")),
    smtpPort: port(form.get("smtpPort"), 465),
    smtpSecure: form.get("smtpSecure") === "on",
  };
  if (!settings.imapHost || !settings.smtpHost) return { error: "Fill in the IMAP and SMTP server names" };

  let existing: typeof schema.accounts.$inferSelect | undefined;
  if (id) [existing] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, id));
  const password = passwordIn || (existing?.passwordEnc ? decrypt(existing.passwordEnc) : "");
  if (!password) return { error: "Type the mailbox password" };

  const problem = await testConnection(settings, password);
  if (problem) return { error: problem };

  const companyId = String(form.get("companyId") ?? "") || null;
  const [profile] = companyId ? await db.select({ kind: schema.companies.kind }).from(schema.companies).where(eq(schema.companies.id, companyId)) : [];
  const values = {
    email,
    provider: "imap" as const,
    imap: settings,
    passwordEnc: encrypt(password),
    companyId,
    isPersonal: profile?.kind === "personal",
    status: "ok" as const,
    lastError: null,
  };
  let accountId: string;
  if (existing) {
    await db.update(schema.accounts).set(values).where(eq(schema.accounts.id, existing.id));
    accountId = existing.id;
  } else {
    const [taken] = await db.select({ id: schema.accounts.id }).from(schema.accounts).where(eq(schema.accounts.email, email));
    if (taken) return { error: "This address is already connected" };
    const [a] = await db.insert(schema.accounts).values(values).returning({ id: schema.accounts.id });
    accountId = a.id;
  }
  await audit(existing ? "account.imap_updated" : "account.connected", { userId: user.id, target: email, details: { provider: "imap", preset: settings.preset, host: settings.imapHost } });
  const boss = await getBoss();
  await boss.send(JOBS.backfill, { accountId, reason: "connect" }, { singletonKey: accountId, retryLimit: 2 });
  revalidatePath("/", "layout");
  redirect(`/accounts?connected=${encodeURIComponent(email)}`);
}
