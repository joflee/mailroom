// Money helpers. Amounts are kept as integer minor units (paise / cents) in bigint —
// never add or compare money as floats. No "server-only" so client components and
// the pure test script can use these too.

/** Parse "1,234.5", "-12.50", "(12.50)", "₹ 1,23,456.78", "12.50 Dr" or a number into minor units (half-up to 2 dp). */
export function toMinor(v: string | number | bigint | null | undefined): bigint {
  if (v == null) return BigInt(0);
  if (typeof v === "bigint") return v * BigInt(100);
  let s: string;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return BigInt(0);
    // toFixed(6) avoids exponent notation and float noise like 0.1+0.2 beyond 2 dp
    s = v.toFixed(6);
  } else s = v.trim();
  if (!s) return BigInt(0);
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/\bdr\.?$/i.test(s)) { neg = true; s = s.replace(/\s*dr\.?$/i, ""); }
  s = s.replace(/\s*cr\.?$/i, "");
  s = s.replace(/[^0-9.\-+]/g, "");
  if (s.startsWith("-")) { neg = !neg; s = s.slice(1); } else if (s.startsWith("+")) s = s.slice(1);
  if (s.endsWith("-")) { neg = !neg; s = s.slice(0, -1); } // "12.50-" trailing minus (some bank exports)
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (!m[1] && !m[2])) return BigInt(0);
  const whole = BigInt(m[1] || "0");
  const frac = (m[2] || "").padEnd(3, "0");
  let cents = whole * BigInt(100) + BigInt(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += BigInt(1); // half-up on magnitude
  return neg ? -cents : cents;
}

/** Minor units → plain decimal string "-1234.50" (what numeric columns take). */
export function fromMinor(n: bigint): string {
  const neg = n < BigInt(0);
  const a = neg ? -n : n;
  const h = BigInt(100);
  return `${neg ? "-" : ""}${(a / h).toString()}.${(a % h).toString().padStart(2, "0")}`;
}

export function sumMinor(list: (string | number | bigint | null | undefined)[]): bigint {
  return list.reduce<bigint>((acc, v) => acc + toMinor(v), BigInt(0));
}

export function absMinor(n: bigint): bigint {
  return n < BigInt(0) ? -n : n;
}

export function minMinor(a: bigint, ...rest: bigint[]): bigint {
  return rest.reduce((m, v) => (v < m ? v : m), a);
}

export function maxMinor(a: bigint, ...rest: bigint[]): bigint {
  return rest.reduce((m, v) => (v > m ? v : m), a);
}

/** "₹1,23,456.78" / "$1,234.50" / "€1,234.50". Accepts a decimal string or minor units. */
export function formatMoney(amount: string | number | bigint | null | undefined, currency: string): string {
  const minor = typeof amount === "bigint" ? amount : toMinor(amount);
  const cur = (currency || "INR").toUpperCase();
  const locale = cur === "INR" ? "en-IN" : "en-US";
  const neg = minor < BigInt(0);
  const a = neg ? -minor : minor;
  const whole = a / BigInt(100);
  const frac = Number(a % BigInt(100));
  let out: string;
  try {
    // Format the integer part via bigint (exact for any size) and splice in the fraction.
    const fmt = new Intl.NumberFormat(locale, { style: "currency", currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const parts = fmt.formatToParts(0.5); // template: symbol position + decimal separator
    const intStr = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(whole);
    out = parts
      .map((p) => (p.type === "integer" ? intStr : p.type === "fraction" ? String(frac).padStart(2, "0") : p.value))
      .join("");
  } catch {
    out = `${cur} ${fromMinor(a)}`; // unknown currency code
  }
  return neg ? `-${out}` : out;
}
