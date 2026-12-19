import { z } from "zod";

/** Legal / tax identity of a company, used by Billing (stored in companies.billing). Shared by the app and MCP. */
export const ENTITY_TYPES = ["llc", "llp", "proprietorship", "pvt_ltd", "partnership", "other"] as const;
const opt = (re?: RegExp, msg?: string, max = 200) => {
  let s = z.string().trim().max(max);
  if (re) s = s.regex(re, msg);
  return s.optional().or(z.literal("").transform(() => undefined));
};
export const BillingProfileSchema = z.object({
  legalName: opt(undefined, undefined, 160),
  entityType: z.enum(ENTITY_TYPES).optional().or(z.literal("").transform(() => undefined)),
  country: opt(/^[A-Z]{2}$/, "Country must be a 2-letter code, e.g. IN or US", 2),
  baseCurrency: opt(/^[A-Z]{3}$/, "Currency must be a 3-letter code, e.g. INR or USD", 3),
  gstin: opt(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "That GSTIN doesn't look right (15 characters, e.g. 27ABCDE1234F1Z5)", 15),
  pan: opt(/^[A-Z]{5}[0-9]{4}[A-Z]$/, "That PAN doesn't look right (10 characters, e.g. ABCDE1234F)", 10),
  ein: opt(/^\d{2}-?\d{7}$/, "That EIN doesn't look right (e.g. 12-3456789)", 10),
  state: opt(undefined, undefined, 60),
  address: opt(undefined, undefined, 400),
  fyStartMonth: z.coerce.number().int().min(1).max(12).optional(),
  aliases: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
});

