"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq, like } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { BillingProfileSchema } from "@/lib/billingProfile";
import { audit } from "@/lib/audit";
import type { BillingProfile } from "@/db/schema";

export type CompanyFormState = { error?: string; saved?: boolean } | undefined;

function slugify(name: string) {
  return name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "company";
}

export async function createCompany(_: CompanyFormState, form: FormData): Promise<CompanyFormState> {
  const user = await requireOwner();
  const name = String(form.get("name") ?? "").trim();
  if (!name) return { error: "Type a company name" };
  if (name.length > 80) return { error: "Keep the name under 80 characters" };
  const base = slugify(name);
  const taken = await db.select({ slug: schema.companies.slug }).from(schema.companies).where(like(schema.companies.slug, `${base}%`));
  let slug = base;
  for (let i = 2; taken.some((t) => t.slug === slug); i++) slug = `${base}-${i}`;
  const [c] = await db.insert(schema.companies).values({ name, slug }).returning({ id: schema.companies.id });
  await audit("company.created", { userId: user.id, target: c.id, details: { name } });
  revalidatePath("/", "layout");
  redirect(`/companies/${c.id}`);
}

export async function updateCompany(_: CompanyFormState, form: FormData): Promise<CompanyFormState> {
  const user = await requireOwner();
  const id = String(form.get("id"));
  const values = {
    name: String(form.get("name") ?? "").trim(),
    toneProfile: String(form.get("toneProfile") ?? ""),
    policies: String(form.get("policies") ?? ""),
    hardRules: String(form.get("hardRules") ?? ""),
    signatureHtml: String(form.get("signatureHtml") ?? ""),
  };
  if (!values.name) return { error: "The company needs a name" };
  await db.update(schema.companies).set(values).where(eq(schema.companies.id, id));
  await audit("company.updated", { userId: user.id, target: id });
  revalidatePath("/", "layout");
  return { saved: true };
}

/** Deletes the company and its knowledge/quick files. Its inboxes stay connected, with no company. */
export async function deleteCompany(form: FormData) {
  const user = await requireOwner();
  const id = String(form.get("id"));
  const [c] = await db.select({ name: schema.companies.name, kind: schema.companies.kind }).from(schema.companies).where(eq(schema.companies.id, id));
  if (!c || c.kind === "personal") redirect("/companies");
  if (String(form.get("confirm") ?? "").trim() !== c.name) redirect(`/companies/${id}?tab=details&error=confirm`);
  await db.delete(schema.companies).where(eq(schema.companies.id, id));
  await audit("company.deleted", { userId: user.id, target: id, details: { name: c.name } });
  revalidatePath("/", "layout");
  redirect("/companies");
}

const str = (f: FormData, k: string, max = 200) => String(f.get(k) ?? "").trim().slice(0, max) || undefined;

/** Branding fields (the logo is uploaded separately). */
export async function saveBrand(_: CompanyFormState, form: FormData): Promise<CompanyFormState> {
  const user = await requireOwner();
  const id = String(form.get("id"));
  const [c] = await db.select({ brand: schema.companies.brand }).from(schema.companies).where(eq(schema.companies.id, id));
  if (!c) return { error: "Company not found" };
  const color = (k: string) => {
    const v = str(form, k, 7);
    return v && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined;
  };
  // start from what is stored. This form only owns the fields below; the logo, the square icon and the signer
  // (set from other pages) used to be dropped on every Save because the object was rebuilt from scratch.
  const brand = {
    ...c.brand,
    primaryColor: color("primaryColor"),
    accentColor: color("accentColor"),
    font: str(form, "font", 80),
    tagline: str(form, "tagline", 120),
    website: str(form, "website"),
    phone: str(form, "phone", 40),
    whatsapp: str(form, "whatsapp", 40),
    address: str(form, "address", 300),
    instagram: str(form, "instagram"),
    facebook: str(form, "facebook"),
    linkedin: str(form, "linkedin"),
    footerNote: str(form, "footerNote", 300),
    trackOpens: form.get("trackOpens") === "on",
  };
  await db.update(schema.companies).set({ brand }).where(eq(schema.companies.id, id));
  await audit("company.brand_updated", { userId: user.id, target: id });
  revalidatePath(`/companies/${id}`);
  return { saved: true };
}

/** Legal / tax identity used by Billing (stored in companies.billing). */
export async function saveBillingProfile(_: CompanyFormState, form: FormData): Promise<CompanyFormState> {
  const user = await requireOwner();
  const id = String(form.get("id"));
  const up = (k: string) => String(form.get(k) ?? "").trim().toUpperCase();
  const aliases = String(form.get("aliases") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const parsed = BillingProfileSchema.safeParse({
    legalName: String(form.get("legalName") ?? ""),
    entityType: String(form.get("entityType") ?? ""),
    country: up("country"),
    baseCurrency: up("baseCurrency"),
    gstin: up("gstin"),
    pan: up("pan"),
    ein: String(form.get("ein") ?? "").trim(),
    state: String(form.get("state") ?? ""),
    address: String(form.get("address") ?? ""),
    fyStartMonth: form.get("fyStartMonth") ? String(form.get("fyStartMonth")) : undefined,
    aliases: aliases.length ? [...new Set(aliases)] : undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields" };
  const [c] = await db.select({ kind: schema.companies.kind }).from(schema.companies).where(eq(schema.companies.id, id));
  if (!c || c.kind === "personal") return { error: "Company not found" };
  // drop empty keys so the stored profile stays tidy
  const billing = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) as BillingProfile;
  await db.update(schema.companies).set({ billing }).where(eq(schema.companies.id, id));
  await audit("company.billing_updated", { userId: user.id, target: id });
  revalidatePath(`/companies/${id}`);
  revalidatePath("/billing");
  return { saved: true };
}
