// What Mailroom learns about a sender from the invoices the owner confirmed or corrected (no AI): the next invoice
// from the same sender is read with these as hints (name, tax id, currency, category, which label holds the number).
// No "server-only": the worker imports this through extract.ts.
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";

export type VendorProfile = typeof schema.vendorProfiles.$inferSelect;

/** Free-mail providers: the whole address identifies the sender, not the domain. */
const FREE_MAIL = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "yahoo.co.in",
  "yahoo.in",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "rediffmail.com",
]);

const EMAIL_RE = /[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/** Every e-mail address in a header like `"A" <a@x.com>, b@y.com`, lower-cased, in order. */
export function addressesIn(header: string | null | undefined): string[] {
  return [...new Set((header ?? "").match(EMAIL_RE)?.map((s) => s.toLowerCase()) ?? [])];
}

/**
 * The key a sender is remembered under: its domain ("billing.stripe.com" → "stripe.com", "mail.example.co.in" →
 * "example.co.in"), or the full address for free mail (gmail, outlook, yahoo, hotmail, icloud…). Null for junk.
 */
export function senderKey(email: string | null | undefined): string | null {
  const e = (email ?? "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return null;
  const host = e.slice(at + 1).replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  if (FREE_MAIL.has(host)) return e;
  const parts = host.split(".");
  // registrable domain: last two labels, or three for "co.in" / "com.au" style second levels
  const n = parts.length >= 3 && parts.at(-1)!.length === 2 && /^(co|com|net|org|gov|ac|edu|firm|gen|ind)$/.test(parts.at(-2)!) ? 3 : 2;
  return parts.slice(-n).join(".");
}

/** "Invoice Number" from the local reader's note "The number was next to “Invoice Number”." (see extract.ts). */
export const NUMBER_LABEL_NOTE = (label: string) => `The number was next to “${label}”.`;
const NUMBER_LABEL_RE = /The number was next to “([^”\n]{1,60})”/;
export const numberLabelFromNotes = (notes: string | null | undefined) => NUMBER_LABEL_RE.exec(notes ?? "")?.[1]?.trim() || null;

/** Our own mailboxes' domains / addresses: never learned as a vendor (a bill forwarded from our own inbox). */
async function ownKeys(): Promise<Set<string>> {
  const rows = await db.select({ email: schema.accounts.email }).from(schema.accounts);
  return new Set(rows.flatMap((r) => [senderKey(r.email), r.email.toLowerCase()]).filter((x): x is string => !!x));
}

/**
 * The counterparty's address for an invoice: who sent the bill (received) or who it was sent to (sent), taken from
 * the source mail; else the address printed on the invoice. Our own addresses are skipped.
 */
async function counterpartyAddress(inv: { messageId: string | null; direction: "received" | "sent"; counterpartyEmail: string | null }, own: Set<string>) {
  const isOwn = (a: string) => own.has(a) || own.has(senderKey(a) ?? "");
  if (inv.messageId) {
    const [m] = await db
      .select({ fromEmail: schema.messages.fromEmail, replyTo: schema.messages.replyTo, to: schema.messages.to, cc: schema.messages.cc, isOutgoing: schema.messages.isOutgoing })
      .from(schema.messages)
      .where(eq(schema.messages.id, inv.messageId));
    if (m) {
      const list = m.isOutgoing ? [...addressesIn(m.to), ...addressesIn(m.cc)] : [...addressesIn(m.fromEmail), ...addressesIn(m.replyTo)];
      const found = list.find((a) => !isOwn(a));
      if (found) return found;
    }
  }
  const printed = (inv.counterpartyEmail ?? "").trim().toLowerCase();
  return printed && !isOwn(printed) ? printed : null;
}

/**
 * Remembers what the owner confirmed / corrected on this invoice for its sender (company + sender + direction):
 * name, tax id, currency, category, the label that held the number, confirmations + 1.
 * Called on confirm (review → open) and on owner edits. Never throws for a missing sender.
 */
export async function learnVendor(invoiceId: string): Promise<void> {
  const [inv] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, invoiceId));
  if (!inv || inv.status === "void" || inv.status === "review") return;
  const own = await ownKeys();
  const key = senderKey(await counterpartyAddress(inv, own));
  if (!key || own.has(key)) return;
  const values = {
    companyId: inv.companyId,
    senderKey: key,
    direction: inv.direction,
    counterpartyName: inv.counterpartyName,
    counterpartyTaxId: inv.counterpartyTaxId,
    currency: inv.currency,
    category: inv.category,
    numberLabel: numberLabelFromNotes(inv.notes),
    confirmations: 1,
    updatedAt: new Date(),
  };
  const P = schema.vendorProfiles;
  await db
    .insert(P)
    .values(values)
    .onConflictDoUpdate({
      target: [P.companyId, P.senderKey, P.direction],
      set: {
        counterpartyName: sql`coalesce(excluded.counterparty_name, ${P.counterpartyName})`,
        counterpartyTaxId: sql`coalesce(excluded.counterparty_tax_id, ${P.counterpartyTaxId})`,
        currency: sql`coalesce(excluded.currency, ${P.currency})`,
        category: sql`coalesce(excluded.category, ${P.category})`,
        numberLabel: sql`coalesce(excluded.number_label, ${P.numberLabel})`,
        confirmations: sql`${P.confirmations} + 1`,
        updatedAt: new Date(),
      },
    });
}

/** What was learned about this sender for the company and direction (null = nothing yet). */
export async function getVendorProfile(companyId: string, senderEmail: string | null | undefined, direction: "received" | "sent"): Promise<VendorProfile | null> {
  const key = senderKey(senderEmail);
  if (!key) return null;
  const P = schema.vendorProfiles;
  const [row] = await db
    .select()
    .from(P)
    .where(sql`${P.companyId} = ${companyId} and ${P.senderKey} = ${key} and ${P.direction} = ${direction}`)
    .limit(1);
  return row ?? null;
}
