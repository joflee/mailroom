// Cheap counterparty guess from a bank narration (no AI). Pure functions.

const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/i;
/** 4-letter UPI/IMPS bank short codes that show up as their own segment */
const BANK_CODES = new Set(
  "HDFC ICIC SBIN UTIB KKBK YESB IDFB RATN PUNB BARB CNRB UBIN INDB FDRL IOBA BKID MAHB CBIN PYTM AIRP JIOP FINO SCBL CITI HSBC DBSS AUBL ESFB IDIB UCBA KVBL SIBL TMBL CSBK DLXB".split(" "),
);
/** rail keywords and filler that is never the other party */
const NOISE = new Set(
  [
    "upi", "neft", "imps", "rtgs", "ach", "nach", "ecs", "pos", "inf", "inft", "mmt", "cr", "dr", "p2m", "p2a", "upiab", "upiar",
    "by transfer", "to transfer", "transfer", "trf", "by", "to", "from", "neft cr", "neft dr", "rtgs cr", "rtgs dr", "imps cr", "imps dr",
    "ach d", "ach c", "ach dr", "ach cr", "nach dr", "nach cr", "ecs dr", "netbank", "mob", "ib", "onl", "bil", "billpay", "me dc si", "dc si",
    "payment", "pay", "paid", "sent", "received", "collect", "txn", "ref", "na", "null", "nil", "upi payment", "paytm", "phonepe", "gpay",
    "mum", "del", "blr", "chn", "netbank mum", "neft inward", "neft outward", "inward", "outward", "rev", "reversal", "chq", "clg", "cheque",
  ],
);

const tidy = (s: string) => s.replace(/\s+/g, " ").replace(/^[\s,.;:#*/-]+|[\s,.;:#*/-]+$/g, "").trim();
const cap = (s: string) => (s.length > 80 ? s.slice(0, 80).trim() : s);

function isNoise(tok: string): boolean {
  const t = tidy(tok);
  if (t.length < 3) return true;
  const lower = t.toLowerCase();
  if (NOISE.has(lower) || NOISE.has(lower.replace(/[^a-z ]/g, "").trim())) return true;
  if (IFSC.test(t) || BANK_CODES.has(t.toUpperCase())) return true;
  if (t.includes("@")) return true; // UPI VPA
  if (/x{3,}|\*{3,}/i.test(t)) return true; // masked card / account
  const digits = (t.match(/\d/g) ?? []).length;
  const letters = (t.match(/[a-z]/gi) ?? []).length;
  if (digits >= 6 || digits > letters) return true; // UTR, ref, account numbers
  if (letters < 3) return true;
  return false;
}

/** First segment that looks like a name, after splitting on the separators Indian banks use. */
function firstName(rest: string): string | null {
  for (const seg of rest.split(/[/*|]+|\s-\s|-(?=\S)|\s{2,}|:/)) {
    if (!isNoise(seg)) return cap(tidy(seg));
  }
  return null;
}

const US_PATTERNS: RegExp[] = [
  /ORIG CO NAME:\s*(.+?)(?=\s+(?:ORIG ID|DESC DATE|CO ENTRY|SEC|TRACE|IND ID|IND NAME):|$)/i,
  /\bB\/O:\s*(.+?)(?=\s+[A-Z/]{2,}:|$)/i,
  /\bORG:\s*(.+?)(?=\s+[A-Z/]{2,}:|$)/i,
  /\bBNF:\s*(.+?)(?=\s+[A-Z/]{2,}:|$)/i,
  /^(.+?)\s+DES:/i, // Bank of America: "GUSTO DES:NET 123 ID:…"
  /\bissued by\s+(.+?)$/i, // Wise card transactions
  /\b(?:sent money to|received money from|payment from|payment to|zelle payment (?:to|from)|online transfer (?:to|from)|transfer (?:to|from))\s+(.+?)(?:\s+with reference.*|\s+(?:conf|ref)#?.*|$)/i,
  /^ACH\s+(?:DEBIT|CREDIT|PULL|DEPOSIT|PMT|PAYMENT)\s+(.+)$/i,
  /^(?:DEBIT CARD PURCHASE|CARD PURCHASE|POS (?:DEBIT|PURCHASE)|PURCHASE AUTHORIZED ON \d{2}\/\d{2})\s*-?\s*(.+)$/i,
];

/**
 * Guesses who the money went to / came from:
 * "UPI/DR/412345678901/RAJ TEXTILES/YESB/raj@ybl/Payment" → "RAJ TEXTILES",
 * "NEFT CR-HDFC0000001-ACME LLC-NETBANK, MUM-N12345" → "ACME LLC",
 * "ORIG CO NAME:GUSTO ORIG ID:…" → "GUSTO". Returns null when nothing name-like is found.
 */
export function extractCounterparty(narration: string): string | null {
  const s = narration.replace(/\s+/g, " ").trim();
  if (!s) return null;

  for (const re of US_PATTERNS) {
    const m = re.exec(s);
    if (m?.[1]) {
      const name = tidy(m[1].replace(/\s+(?:CO ID|ID)[:\s].*$/i, "").replace(/\s+(?:PPD|CCD|WEB|TEL)$/i, ""));
      if (!isNoise(name)) return cap(name);
    }
  }

  // Indian rails: strip the "BY TRANSFER-" / "TO TRANSFER-" wrapper (SBI) then read past the rail keyword
  const rail = /^(?:(?:BY|TO)\s+TRANSFER\s*-\s*)?(?:UPI|NEFT|IMPS|RTGS|NACH|ACH|ECS|MMT\/IMPS|INF\/INFT|INFT|POS|ME DC SI|BIL\/ONL|BIL\/INFT)\b/i;
  if (rail.test(s)) return firstName(s);

  // short, clean narrations are usually the name itself (Mercury, Brex: "Gusto", "Amazon Web Services")
  return firstName(s);
}
