// Pure self-test for the invoice finder ranker (no DB). Run: npx tsx src/lib/billing/finder/ranktest.ts
import assert from "node:assert/strict";
import { toMinor } from "../money";
import {
  classifyAmount,
  clearWinner,
  headerPartyScore,
  mailParty,
  mergeRanges,
  rankCandidates,
  scoreCandidate,
  targetRanges,
  textPartyScore,
  txnPartyTokens,
  type FinderCandidate,
  type RankRow,
  type RankTxn,
} from "./rank";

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
const M = (s: string) => toMinor(s);

const northwind: RankTxn = { amount: M("101500.50"), txnDate: "2026-03-10", currency: "USD", counterparty: "NORTHWIND MEDIA SOL", description: "NORTHWIND MEDIA SOL; ORIG CO NAME:NORTHWIND MEDIA SOL" };
const zephyr: RankTxn = { amount: M("-50000.00"), txnDate: "2026-04-02", currency: "USD", counterparty: "Zephyr Grow (ZEPHYR AGENCY CO.,LTD)", description: "Zephyr Grow (ZEPHYR AGENCY CO.,LTD)" };

const row = (p: Partial<RankRow>): RankRow => ({
  messageId: "m1",
  attachmentId: "a1",
  filename: "INV-0042.pdf",
  subject: "Invoice INV-0042",
  fromName: "DL Minds",
  fromEmail: "contact@example.com",
  to: "Accounts <ap@northwindmedia.com>",
  cc: null,
  replyTo: null,
  isOutgoing: true,
  receivedAt: "2026-02-20T10:00:00.000Z",
  amountMinor: M("101500.50"),
  docCurrency: "USD",
  docKind: "total",
  context: "Total due $101,500.50",
  invoiceLike: true,
  inbox: "company",
  alreadyInvoiceId: null,
  ...p,
});

t("exact / wire fee / gateway fee / TDS classification for credits", () => {
  assert.equal(classifyAmount(northwind, M("101500.50"), "total")?.kind, "exact_total");
  assert.equal(classifyAmount(northwind, M("101500.50"), "other")?.kind, "exact");
  assert.equal(classifyAmount(northwind, M("101525.50"))?.kind, "wire_fee"); // $25 wire fee
  // 2.07 % short: a gateway fee only when the line names a gateway; else a part payment, not this invoice
  assert.equal(classifyAmount(northwind, M("104000.00")), null);
  assert.equal(classifyAmount({ ...northwind, description: "STRIPE TRANSFER ST-1234" }, M("104000.00"))?.kind, "fee");
  assert.equal(classifyAmount(northwind, M("102000.00"))?.kind, "fee"); // ~0.5 %: rounding / bank charges
  assert.equal(classifyAmount(northwind, M("110000.00")), null); // too far
  assert.equal(classifyAmount(northwind, M("101500.49")), null); // less than paid: not one invoice
  const inr = { amount: M("99000.00"), currency: "INR" };
  assert.equal(classifyAmount(inr, M("100000.00"))?.kind, "tds"); // 1 % of total
  const gst = { amount: M("98305.08"), currency: "INR" }; // 100000 − 2 % × 100000/1.18
  assert.equal(classifyAmount(gst, M("100000.00"))?.kind, "tds");
  assert.equal(classifyAmount(gst, M("100000.99"))?.kind, "tds"); // ±1 rupee
  const tenPct = { amount: M("90000.00"), currency: "INR" };
  assert.equal(classifyAmount(tenPct, M("100000.00"))?.kind, "tds");
  // no wire-fee reading for INR
  assert.ok(!targetRanges(M("1000.00"), "INR").some((r) => r.kind === "wire_fee"));
});

t("debits: exact, or within 1 % either way", () => {
  assert.equal(classifyAmount(zephyr, M("50000.00"), "total")?.kind, "exact_total");
  assert.equal(classifyAmount(zephyr, M("50400.00"))?.kind, "fee");
  assert.equal(classifyAmount(zephyr, M("49600.00"))?.kind, "fee");
  assert.equal(classifyAmount(zephyr, M("51000.00")), null);
  assert.ok(!targetRanges(zephyr.amount, "USD").some((r) => r.kind === "tds"));
  assert.deepEqual(targetRanges(BigInt(0), "USD"), []);
});

t("ranges merge into disjoint SQL BETWEENs", () => {
  const merged = mergeRanges(targetRanges(northwind.amount, "USD"));
  for (let i = 1; i < merged.length; i++) assert.ok(merged[i].min > merged[i - 1].max + BigInt(1));
  // the exact amount, the wire fee and the gateway fee all sit in one block starting at A
  assert.equal(merged[0].min, M("101500.50"));
  const single = mergeRanges([
    { min: BigInt(10), max: BigInt(20), kind: "exact", label: "" },
    { min: BigInt(21), max: BigInt(30), kind: "fee", label: "" },
    { min: BigInt(50), max: BigInt(60), kind: "fee", label: "" },
  ]);
  assert.deepEqual(single, [{ min: BigInt(10), max: BigInt(30) }, { min: BigInt(50), max: BigInt(60) }]);
});

t("counterparty: e-mail domain spells the bank name", () => {
  const tokens = txnPartyTokens("NORTHWIND MEDIA SOL");
  assert.equal(headerPartyScore(tokens, mailParty(row({}))), 1);
  // webmail domains say nothing about the company
  assert.equal(headerPartyScore(tokens, mailParty(row({ to: "someone@gmail.com" }))), 0);
  // incoming mail: the sender is the other party
  const k = txnPartyTokens(zephyr.counterparty);
  const fromZephyr = mailParty({ isOutgoing: false, fromName: "Zephyr Agency Billing", fromEmail: "billing@zephyragency.co", to: "contact@example.com", cc: null, replyTo: null });
  assert.ok(headerPartyScore(k, fromZephyr) >= 0.6);
  assert.ok(textPartyScore(tokens, "BILL TO: Northwind Media Solutions LLC, 12 Main St") >= 0.6);
  assert.equal(textPartyScore(tokens, null), 0);
});

t("strong outgoing invoice for a credit is a clear winner", () => {
  const s = scoreCandidate(northwind, row({}))!;
  assert.equal(s.matchKind, "exact_total");
  assert.ok(s.score >= 0.95, `score ${s.score}`);
  assert.ok(s.reasons[0].includes("$101,500.50"));
  const list = rankCandidates(northwind, [row({}), row({ messageId: "m2", attachmentId: null, filename: null, isOutgoing: false, fromEmail: "news@randomshop.com", to: "contact@example.com", docKind: "other", invoiceLike: null, subject: "Your weekly digest" })]);
  assert.equal(list[0].messageId, "m1");
  assert.ok(list[1].score < list[0].score - 0.15);
  assert.equal(clearWinner(list)?.messageId, "m1");
  assert.equal(list[0].amountMinor, "10150050");
});

t("penalties: wrong direction, personal inbox, printed currency", () => {
  const base = scoreCandidate(northwind, row({}))!.score;
  const incoming = scoreCandidate(northwind, row({ isOutgoing: false, fromName: "Northwind Media", fromEmail: "ap@northwindmedia.com" }))!;
  assert.ok(Math.abs(base - 0.2 - incoming.score) < 0.051, `${base} vs ${incoming.score}`);
  assert.ok(incoming.reasons.some((r) => r.includes("remittance")));
  assert.ok(scoreCandidate(northwind, row({ inbox: "personal" }))!.score < base);
  assert.ok(scoreCandidate(northwind, row({ docCurrency: "EUR" }))!.score <= base - 0.3 + 1e-9);
  // debit: a bill received beats the same amount in a mail we sent
  const bill = row({ isOutgoing: false, fromName: "Zephyr Agency", fromEmail: "billing@zephyragency.co", to: "contact@example.com", amountMinor: M("50000.00"), receivedAt: "2026-03-20T00:00:00Z", filename: "zephyr-invoice-77.pdf" });
  const sent = row({ messageId: "m9", amountMinor: M("50000.00"), receivedAt: "2026-03-20T00:00:00Z", to: "billing@zephyragency.co" });
  const ranked = rankCandidates(zephyr, [sent, bill]);
  assert.equal(ranked[0].filename, "zephyr-invoice-77.pdf");
  assert.ok(ranked[0].score >= 0.75);
});

t("date: before the payment best, far before weaker, after only slightly", () => {
  const near = scoreCandidate(northwind, row({ receivedAt: "2026-02-28T00:00:00Z" }))!.score;
  const far = scoreCandidate(northwind, row({ receivedAt: "2025-11-20T00:00:00Z" }))!.score;
  const after = scoreCandidate(northwind, row({ receivedAt: "2026-03-15T00:00:00Z" }))!.score;
  assert.ok(near > far && near > after, `${near} ${far} ${after}`);
});

t("non-exact amounts from a stray line score lower than from a total", () => {
  const tot = scoreCandidate(northwind, row({ amountMinor: M("101525.50") }))!;
  const other = scoreCandidate(northwind, row({ amountMinor: M("101525.50"), docKind: "other" }))!;
  assert.equal(tot.matchKind, "wire_fee");
  assert.ok(other.score < tot.score);
  assert.ok(tot.reasons[0].includes("less"));
});

t("one entry per document (best amount), and clear-winner rules", () => {
  const list = rankCandidates(northwind, [row({ docKind: "other" }), row({})]);
  assert.equal(list.length, 1);
  assert.equal(list[0].matchKind, "exact_total");
  const c = (p: Partial<FinderCandidate>): FinderCandidate => ({ ...list[0], ...p });
  // same PDF forwarded in another mail of the same conversation is not a rival
  assert.ok(clearWinner([c({ score: 0.9, threadId: "t1" }), c({ messageId: "m3", threadId: "t1", score: 0.88 })]));
  // the same file name in another conversation (last month's Invoice.pdf) is: a tie never auto-suggests
  assert.equal(clearWinner([c({ score: 0.9, threadId: "t1" }), c({ messageId: "m3", threadId: "t2", score: 0.9 })]), null);
  // the mail text of the same message is not a rival of its PDF
  assert.ok(clearWinner([c({ score: 0.95 }), c({ attachmentId: null, filename: null, score: 0.9 })]));
  // a different document close behind is
  assert.equal(clearWinner([c({ score: 0.9 }), c({ messageId: "m4", filename: "other.pdf", score: 0.8 })]), null);
  assert.ok(clearWinner([c({ score: 0.9 }), c({ messageId: "m4", filename: "other.pdf", score: 0.7 })]));
  assert.equal(clearWinner([c({ score: 0.7 })]), null);
  assert.equal(clearWinner([]), null);
});

t("the body amount of a mail with the matching PDF is folded into the PDF", () => {
  const list = rankCandidates(northwind, [row({}), row({ attachmentId: null, filename: null, invoiceLike: null })]);
  assert.equal(list.length, 1);
  assert.equal(list[0].attachmentId, "a1");
  assert.ok(clearWinner(list));
});

console.log(`ranktest: ${n} groups passed`);
