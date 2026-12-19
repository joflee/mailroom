// Pure self-test for money + matching score (no DB). Run: npx tsx src/lib/billing/matchtest.ts
import assert from "node:assert/strict";
import { toMinor, fromMinor, formatMoney, sumMinor, absMinor, minMinor } from "./money";
import { scorePair, subsetSum, scoreSplit, normInvoiceNo, refInText, partyTokens, partyOverlap, AUTO_CONFIRM, type ScoreInvoice, type ScoreTxn } from "./score";

let n = 0;
const t = (name: string, fn: () => void) => {
  try {
    fn();
    n++;
  } catch (e) {
    console.error(`FAIL ${name}`);
    throw e;
  }
};
const B = (v: number | string) => BigInt(v);

t("toMinor parsing", () => {
  assert.equal(toMinor("1,234.5"), B(123450));
  assert.equal(toMinor("-12.50"), B(-1250));
  assert.equal(toMinor("1,23,456.78"), B(12345678));
  assert.equal(toMinor("₹ 11,800.00"), B(1180000));
  assert.equal(toMinor("$1,234.56"), B(123456));
  assert.equal(toMinor("(12.50)"), B(-1250));
  assert.equal(toMinor("500.00 Dr"), B(-50000));
  assert.equal(toMinor("500.00 Cr"), B(50000));
  assert.equal(toMinor("12.50-"), B(-1250));
  assert.equal(toMinor(""), B(0));
  assert.equal(toMinor(null), B(0));
  assert.equal(toMinor("abc"), B(0));
  assert.equal(toMinor(0.1 + 0.2), B(30));
  assert.equal(toMinor(19.99), B(1999));
  assert.equal(toMinor(-7), B(-700));
  assert.equal(toMinor(".5"), B(50));
});

t("toMinor rounds half-up", () => {
  assert.equal(toMinor("1.005"), B(101));
  assert.equal(toMinor("1.004"), B(100));
  assert.equal(toMinor("-1.005"), B(-101));
  assert.equal(toMinor("2.675"), B(268)); // float math would give 2.67
});

t("fromMinor / sum / helpers", () => {
  assert.equal(fromMinor(B(-123450)), "-1234.50");
  assert.equal(fromMinor(B(5)), "0.05");
  assert.equal(fromMinor(B(-5)), "-0.05");
  assert.equal(fromMinor(B(0)), "0.00");
  assert.equal(sumMinor(["0.10", "0.20", "-0.05"]), B(25));
  assert.equal(absMinor(B(-3)), B(3));
  assert.equal(minMinor(B(5), B(2), B(9)), B(2));
  assert.equal(fromMinor(toMinor("99999999999999.99")), "99999999999999.99");
});

t("formatMoney", () => {
  assert.equal(formatMoney("123456.78", "INR"), "₹1,23,456.78");
  assert.equal(formatMoney("1234.5", "USD"), "$1,234.50");
  assert.equal(formatMoney("-1234.5", "USD"), "-$1,234.50");
  assert.equal(formatMoney(B(1180000), "INR"), "₹11,800.00");
  assert.ok(formatMoney("10", "XYZ").includes("10.00"));
});

const inv = (o: Partial<ScoreInvoice> = {}): ScoreInvoice => ({
  id: "i1",
  direction: "received",
  currency: "INR",
  invoiceNumber: "INV-204",
  counterpartyName: "Raj Textiles Pvt Ltd",
  counterpartyEmail: "accounts@rajtextiles.in",
  issueDate: "2026-10-01",
  dueDate: "2026-10-31",
  total: B(1180000),
  subtotal: B(1000000),
  tds: null,
  remaining: B(1180000),
  ...o,
});
const txn = (o: Partial<ScoreTxn> = {}): ScoreTxn => ({
  id: "t1",
  txnDate: "2026-11-03",
  description: "NEFT/HDFC0001/RAJ TEXTILES/INV204",
  reference: null,
  counterparty: "RAJ TEXTILES",
  currency: "INR",
  amount: B(-1180000),
  unallocated: B(1180000),
  ...o,
});

t("invoice number & names", () => {
  assert.equal(normInvoiceNo("INV-204"), "INV204");
  assert.equal(normInvoiceNo("204"), null);
  assert.equal(normInvoiceNo("12"), null);
  assert.equal(normInvoiceNo("20456"), "20456");
  assert.ok(refInText("INV-204", "NEFT RAJ INV 204 PAYMENT"));
  assert.ok(!refInText("INV-204", "NEFT RAJ INV2045"));
  assert.ok(!refInText("20456", "UTR 120456789"));
  assert.deepEqual(partyTokens("Raj Textiles Pvt Ltd", "a@rajtextiles.in"), ["raj", "textiles", "rajtextiles"]);
  assert.deepEqual(partyTokens("Amazon Web Services", "billing@gmail.com"), ["amazon", "web"]);
  assert.equal(partyOverlap(["raj", "textiles"], "RAJ TEXTIL"), 1); // truncated narration
  assert.equal(partyOverlap(["acme"], "SALARY JUNE"), 0);
});

t("exact amount + invoice no. + name auto-confirms", () => {
  const s = scorePair(inv(), txn())!;
  assert.equal(s.kind, "exact");
  assert.equal(s.allocation, B(1180000));
  assert.ok(s.score >= AUTO_CONFIRM, String(s.score));
  assert.ok(s.reason.startsWith("Amount ₹11,800 matches exactly · invoice no. INV-204 in narration"), s.reason);
  assert.ok(s.reason.includes("3 days after due date"), s.reason);
});

t("exact amount alone is only a suggestion", () => {
  const s = scorePair(inv(), txn({ description: "ATM WDL", counterparty: null }))!;
  assert.equal(s.kind, "exact");
  assert.ok(s.score < AUTO_CONFIRM && s.score > 0.6, String(s.score));
});

t("direction / sign mismatch", () => {
  assert.equal(scorePair(inv(), txn({ amount: B(1180000) })), null);
  assert.equal(scorePair(inv({ direction: "sent" }), txn()), null);
});

t("outside the date window", () => {
  assert.equal(scorePair(inv(), txn({ txnDate: "2026-09-01" })), null);
  assert.equal(scorePair(inv(), txn({ txnDate: "2027-02-01", description: "x", counterparty: null })), null);
  assert.ok(scorePair(inv(), txn({ txnDate: "2027-02-01" }))); // invoice no. in narration: late payment still found
});

t("TDS known", () => {
  const s = scorePair(inv({ direction: "sent", tds: B(20000) }), txn({ amount: B(1160000), unallocated: B(1160000) }))!;
  assert.equal(s.kind, "tds");
  assert.equal(s.allocation, B(1180000)); // settles the invoice in full
});

t("TDS guessed at 1/2/10% of subtotal", () => {
  for (const [rate, paid] of [[1, 1170000], [2, 1160000], [10, 1080000]] as const) {
    const s = scorePair(inv(), txn({ amount: B(-paid), unallocated: B(paid) }))!;
    assert.equal(s?.kind, "tds_guess", `rate ${rate}`);
    assert.ok(s.reason.includes(`${rate}% TDS`), s.reason);
  }
  // not for USD
  assert.equal(scorePair(inv({ currency: "USD" }), txn({ currency: "USD", amount: B(-1080000), unallocated: B(1080000) }))?.kind, "partial");
});

t("gateway fee on a sent invoice", () => {
  const i = inv({ direction: "sent", currency: "USD", total: B(50000), subtotal: B(50000), remaining: B(50000), counterpartyName: "Bruce K", counterpartyEmail: null, invoiceNumber: null });
  const s = scorePair(i, txn({ currency: "USD", amount: B(49850), unallocated: B(49850), description: "STRIPE PAYOUT", counterparty: "STRIPE" }))!;
  assert.equal(s.kind, "fee");
  assert.equal(s.allocation, B(50000));
  assert.ok(s.score < AUTO_CONFIRM);
  // received bills don't get the fee allowance
  assert.equal(scorePair({ ...i, direction: "received" }, txn({ currency: "USD", amount: B(-49850), unallocated: B(49850), description: "x", counterparty: null })), null);
});

t("partial payment needs name or number, allocates txn amount, never auto", () => {
  assert.equal(scorePair(inv(), txn({ amount: B(-500000), unallocated: B(500000), description: "UPI/123", counterparty: null })), null);
  const s = scorePair(inv(), txn({ amount: B(-500000), unallocated: B(500000) }))!;
  assert.equal(s.kind, "partial");
  assert.equal(s.allocation, B(500000));
  assert.ok(s.score <= 0.85);
});

t("balance due after a part payment", () => {
  const s = scorePair(inv({ remaining: B(680000) }), txn({ amount: B(-680000), unallocated: B(680000) }))!;
  assert.equal(s.kind, "balance");
});

t("cross-currency only with name, capped", () => {
  assert.equal(scorePair(inv({ currency: "USD" }), txn({ description: "x", counterparty: null })), null);
  const s = scorePair(inv({ currency: "USD" }), txn())!;
  assert.equal(s.kind, "fx");
  assert.ok(s.crossCurrency && s.score <= 0.6);
});

t("subset sum", () => {
  const items = [
    { id: "a", amount: B(100000) },
    { id: "b", amount: B(250000) },
    { id: "c", amount: B(75000) },
    { id: "d", amount: B(990000) },
  ];
  const r = subsetSum(B(425000), items)!;
  assert.deepEqual([...r.ids].sort(), ["a", "b", "c"]);
  assert.equal(r.unique, true);
  assert.equal(subsetSum(B(100000), items), null); // single item isn't a split
  assert.equal(subsetSum(B(123), items), null);
  // two equal invoices → ambiguous
  const amb = subsetSum(B(350000), [...items, { id: "e", amount: B(250000) }])!;
  assert.equal(amb.unique, false);
  // bounded: 30 items still terminates fast
  const many = Array.from({ length: 30 }, (_, k) => ({ id: `x${k}`, amount: B(1000 + k * 7) }));
  const t0 = Date.now();
  subsetSum(B(999999), many);
  assert.ok(Date.now() - t0 < 500);
  const sp = scoreSplit(inv({ remaining: B(100000) }), txn({ amount: B(-425000), unallocated: B(425000) }), 3, true);
  assert.ok(sp.score < AUTO_CONFIRM && sp.score > 0.5 && sp.allocation === B(100000));
});

t("TDS / fee shortfall only on an untouched payment", () => {
  // ₹10,000 bill, no TDS recorded; the payment is ₹9,000 = total less 10% TDS
  const bill = inv({ total: B(1000000), subtotal: B(1000000), remaining: B(1000000) });
  const whole = scorePair(bill, txn({ amount: B(-900000), unallocated: B(900000) }))!;
  assert.equal(whole.kind, "tds_guess");
  assert.equal(whole.allocation, B(1000000));
  // the ₹9,000 left of a ₹10,000 payment already part-linked elsewhere is plain cash, not a TDS-net payment
  const leftover = scorePair(bill, txn({ amount: B(-1000000), unallocated: B(900000) }))!;
  assert.equal(leftover.kind, "partial");
  assert.equal(leftover.allocation, B(900000));
});

console.log(`billing matchtest: ${n} groups passed`);
