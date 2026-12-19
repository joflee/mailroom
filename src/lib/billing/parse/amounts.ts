import { toMinor } from "@/lib/billing/money";
import type { Cell } from "./types";

export type ParsedAmount = {
  /** signed minor units as written ("-12.50", "(12.50)" and "12.50 Dr" are negative) */
  minor: bigint;
  /** explicit Dr / Cr marker on the value, if any */
  hint: "dr" | "cr" | null;
  /** the value carried its own sign (minus, brackets or Dr/Cr) */
  signed: boolean;
};

const CURRENCY = /(₹|\$|€|£|rs\.?|inr|usd|eur|gbp|aed|cad|aud|sgd)/gi;

/**
 * Reads a bank amount cell: "1,23,456.78", "12,345.67 Cr", "(12.50)", "-12.50", "12.50-", "12.50Dr", "₹ 500", "USD 1,200.00".
 * Returns null for blanks, dashes and text, so callers can tell "no amount" from zero.
 */
export function parseAmount(cell: Cell): ParsedAmount | null {
  if (cell == null || cell instanceof Date) return null;
  if (typeof cell === "number") return Number.isFinite(cell) ? { minor: toMinor(cell), hint: null, signed: cell < 0 } : null;
  let s = cell.replace(/ /g, " ").trim();
  if (!s || /^[-–—.]+$/.test(s)) return null;
  let hint: ParsedAmount["hint"] = null;
  const m = /^(.*?[\d)])\s*\(?(dr|cr|debit|credit)\.?\)?$/i.exec(s);
  if (m) {
    hint = m[2].toLowerCase().startsWith("d") ? "dr" : "cr";
    s = m[1].trim();
  }
  s = s.replace(CURRENCY, "").replace(/\s+/g, "");
  // must look like a number once grouping commas are gone: 1,23,456.78 / 1,234.50 / (12.50) / -12.50 / 12.50- / +5
  if (!/^[+-]?\(?[+-]?(\d{1,3}(,\d{2,3})*|\d+)(\.\d+)?\)?-?$/.test(s) && !/^[+-]?\.\d+$/.test(s)) return null;
  let minor = toMinor(s);
  const signed = minor < BigInt(0) || hint != null;
  if (hint === "dr" && minor > BigInt(0)) minor = -minor;
  return { minor, hint, signed };
}

/** True for a Dr/Cr-style marker cell; returns the side, or null when it isn't one. */
export function parseDrCr(cell: Cell): "dr" | "cr" | null {
  if (typeof cell !== "string") return null;
  const s = cell.trim().toLowerCase().replace(/[^a-z]/g, "");
  if (["dr", "d", "debit", "db", "withdrawal", "wdl", "out", "sent", "paid"].includes(s)) return "dr";
  if (["cr", "c", "credit", "deposit", "dep", "in", "received"].includes(s)) return "cr";
  return null;
}
