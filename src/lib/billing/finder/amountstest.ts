// Pure self-test for the invoice finder's amount reader (no DB). Run: npx tsx src/lib/billing/finder/amountstest.ts
import assert from "node:assert/strict";
import { findMoney, isBankAlert, isBankStatement, isInvoiceLike, sheetText, type FoundMoney } from "./amounts";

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
const dump = (r: FoundMoney[]) => r.map((x) => `${x.minor}:${x.kind}:${x.currency}:[${x.context}]`).join("\n");
const minors = (r: FoundMoney[]) => r.map((x) => x.minor.toString());
const has = (r: FoundMoney[], minor: number | string, kind?: "total" | "other", currency?: string | null) =>
  r.some((x) => x.minor === B(minor) && (kind === undefined || x.kind === kind) && (currency === undefined || x.currency === currency));
const one = (text: string, opts?: { defaultCurrency?: string }) => {
  const r = findMoney(text, opts);
  assert.equal(r.length, 1, `expected one amount in ${JSON.stringify(text)}, got ${JSON.stringify(minors(r))}`);
  return r[0];
};

// ---------- formats ----------
t("US $101,500.50", () => {
  const r = one("Payment of $101,500.50 received");
  assert.equal(r.minor, B(10150050));
  assert.equal(r.currency, "USD");
});
t("USD prefix", () => assert.equal(one("USD 101,500.50").minor, B(10150050)));
t("USD suffix", () => {
  const r = one("Amount 101,500.50 USD");
  assert.equal(r.minor, B(10150050));
  assert.equal(r.currency, "USD");
});
t("Total: $5,000 integer with currency, kind total", () => {
  const r = one("Total: $5,000");
  assert.equal(r.minor, B(500000));
  assert.equal(r.kind, "total");
});
t("Indian ₹1,01,500.50", () => {
  const r = one("Received ₹1,01,500.50 today");
  assert.equal(r.minor, B(10150050));
  assert.equal(r.currency, "INR");
});
t("Rs. 12,000/-", () => {
  const r = one("Please pay Rs. 12,000/- by Friday");
  assert.equal(r.minor, B(1200000));
  assert.equal(r.currency, "INR");
});
t("Rs.12000 glued", () => assert.equal(one("fee Rs.12000 only").minor, B(1200000)));
t("INR 12,000.00", () => assert.equal(one("INR 12,000.00").currency, "INR"));
t("bare Indian grouping 1,23,456.78", () => {
  const r = one("value 1,23,456.78");
  assert.equal(r.minor, B(12345678));
  assert.equal(r.currency, null);
});
t("plain decimal 101500.50", () => assert.equal(one("credited 101500.50").minor, B(10150050)));
t("EU 1.234,56 €", () => {
  const r = one("Gesamtbetrag 1.234,56 €");
  assert.equal(r.minor, B(123456));
  assert.equal(r.currency, "EUR");
});
t("€ 99,90 EU with tag", () => assert.equal(one("Preis € 99,90").minor, B(9990)));
t("$ default currency CAD", () => assert.equal(one("$1,000.00", { defaultCurrency: "CAD" }).currency, "CAD"));
t("credit (500.00) is positive, other", () => {
  const r = one("Less credit note (500.00)");
  assert.equal(r.minor, B(50000));
  assert.equal(r.kind, "other");
});
t("negative after Total label stays other", () => {
  const r = one("Total -$250.00");
  assert.equal(r.minor, B(25000));
  assert.equal(r.kind, "other");
});

// ---------- things that are NOT money ----------
t("dates", () => assert.deepEqual(minors(findMoney("Date 12/01/2026, due 2026-12-01, delivered 01.12.2026, Dec 1, 2026")), []));
t("times", () => assert.deepEqual(minors(findMoney("Call at 10:30 or 14:45:00 IST")), []));
t("phones", () => assert.deepEqual(minors(findMoney("Ph: +1 (555) 123-4567, +91 98765 43210, +1-415-555-0100")), []));
t("GSTIN / PAN / IFSC / SWIFT / account", () =>
  assert.deepEqual(minors(findMoney("GSTIN 27AAPFZ1234F1ZV PAN AAPFZ1234F IFSC HDFC0001234 SWIFT CHASUS33 A/c No 50100123456789 ABA 026009593")), []));
t("invoice numbers", () => assert.deepEqual(minors(findMoney("Invoice INV-2026-0042 / #1042 / No. 2026/27/0042")), []));
t("percent, year, page, quantity", () =>
  assert.deepEqual(minors(findMoney("GST 18% (9.5 %) for FY 2026 Page 1 of 2 Qty 12 Hours 40")), []));
t("percentage with decimals", () => assert.deepEqual(minors(findMoney("Rate 18.00% discount 2.50 %")), []));
t("exchange rate 83.2500 / version 1.2.3", () => assert.deepEqual(minors(findMoney("FX 83.2500 build 1.2.3")), []));

// ---------- total labels ----------
t("subtotal is not total, grand total is", () => {
  const r = findMoney("Subtotal 1,000.00\nTax 180.00\nGrand Total 1,180.00");
  assert.ok(has(r, 100000, "other"));
  assert.ok(has(r, 18000, "other"));
  assert.ok(has(r, 118000, "total"));
});
t("label on the line above (PDF table)", () => {
  const r = findMoney("Balance Due\n$7,500.00");
  assert.ok(has(r, 750000, "total", "USD"));
});
t("Total Tax / Total Amount Before Tax are not totals", () => {
  const r = findMoney("Total Amount Before Tax 10,000.00\nTotal Tax Amount 1,800.00\nTotal Amount After Tax ₹ 11,800.00");
  assert.ok(has(r, 1000000, "other"));
  assert.ok(has(r, 180000, "other"));
  assert.ok(has(r, 1180000, "total", "INR"));
});
t("dedupe identical (minor, kind), keeps currency", () => {
  const r = findMoney("Amount Due 5,000.00\n... Amount Due $5,000.00");
  assert.equal(r.filter((x) => x.minor === B(500000)).length, 1);
  assert.equal(r[0].currency, "USD");
});
t("cap 400 per document", () => {
  const text = Array.from({ length: 500 }, (_, i) => `item ${i + 1}.00`).join("\n");
  assert.equal(findMoney(text).length, 400);
});

// ---------- realistic documents ----------
const US_INVOICE = `NORTHWIND MEDIA SOLUTIONS INC.
1200 Market Street, Suite 400, San Francisco, CA 94103
Phone: (415) 555-0142   billing@northwindmedia.example

INVOICE
Invoice #: INV-2026-0042
Invoice Date: 10/28/2026
Due Date: 11/27/2026
Bill To: DL Minds LLC, 30 N Gould St, Sheridan, WY 82801

Description                         Qty     Rate         Amount
Paid media management - Oct 2026    1       $45,000.00   $45,000.00
Creative production                 12      $2,500.00    $30,000.00
Ad spend reimbursement              1       $26,887.23   $26,887.23

Subtotal                                                 $101,500.50
Sales Tax (0%)                                           $0.00
Total                                                    $101,500.50
Amount Due (USD)                                         $101,500.50

Payment terms: Net 30. Wire to Chase Bank, ABA 021000021, Acct 123456789, SWIFT CHASUS33.
Page 1 of 1`;

t("US agency invoice: amounts", () => {
  const r = findMoney(US_INVOICE);
  assert.ok(has(r, 10150050, "total", "USD"), dump(r));
  assert.ok(has(r, 4500000, "other"));
  assert.ok(has(r, 250000, "other"));
  assert.ok(has(r, 2688723, "other"));
  // nothing from zip codes, phones, dates, routing / account numbers
  for (const bad of ["94103", "82801", "021000021", "123456789", "4155550142", "2026"]) assert.ok(!minors(r).includes(bad + "00"), bad);
  assert.ok(!r.some((x) => x.kind === "total" && x.minor !== B(10150050)));
});
t("US agency invoice: invoice-like", () => assert.equal(isInvoiceLike(US_INVOICE), true));

const IN_INVOICE = `TAX INVOICE
Zephyr Agency Pvt Ltd
GSTIN: 29AABCK1234M1Z5   PAN: AABCK1234M
Invoice No: KA/2026-27/118      Date: 05-11-2026
Buyer: DL Minds India Pvt Ltd, GSTIN 27AAKCD5678P1ZQ
Sl  Description of Services   HSN/SAC   Qty   Rate        Amount
1   Influencer campaign       998361    1     42,372.88   42,372.88
                          Total Amount Before Tax         42,372.88
                          CGST @ 9%                       3,813.56
                          SGST @ 9%                       3,813.56
                          Total Tax Amount                7,627.12
                          Total Amount After Tax          ₹ 50,000.00
Total Amount (in words): Rupees Fifty Thousand Only
Bank: HDFC Bank, A/c No 50200012345678, IFSC HDFC0000123
E. & O.E.   Authorised Signatory`;

t("Indian GST invoice: totals", () => {
  const r = findMoney(IN_INVOICE);
  assert.ok(has(r, 5000000, "total", "INR"), dump(r));
  assert.ok(has(r, 4237288, "other"));
  assert.ok(has(r, 381356, "other"));
  assert.ok(has(r, 762712, "other"));
  assert.equal(r.filter((x) => x.kind === "total").length, 1);
});
t("Indian GST invoice: no IDs or codes", () => {
  const r = findMoney(IN_INVOICE);
  assert.deepEqual(minors(r).sort(), ["381356", "4237288", "5000000", "762712"].sort());
});
t("Indian GST invoice: invoice-like", () => assert.equal(isInvoiceLike(IN_INVOICE), true));

t("Amount column, no total label: largest near the end is total", () => {
  const text = `Invoice 77\nBill To: Acme\nItem            Amount\nDesign          1,200.00\nHosting           300.00\n                1,500.00\nThank you`;
  const r = findMoney(text);
  assert.ok(has(r, 150000, "total"));
  assert.ok(has(r, 120000, "other"));
});
t("not invoice-like: newsletter / contract", () => {
  assert.equal(isInvoiceLike("Join our webinar next week to learn about growth marketing."), false);
  assert.equal(isInvoiceLike("This Agreement is made between the parties. Term: 12 months."), false);
});
t("mail body: remittance advice", () => {
  const r = findMoney("Hi team, we have released the payment of USD 101,500.50 against your invoice INV-2026-0042 dated 10/28/2026. Regards");
  assert.deepEqual(minors(r), ["10150050"]);
});

t("total row with columns: last figure is the total, middle is not", () => {
  const r = findMoney("Total 10,000.00 1,800.00 11,800.00");
  assert.ok(has(r, 1180000, "total"));
  assert.ok(has(r, 180000, "other"));
});
t("receipt: Total Paid is a total", () => assert.ok(has(findMoney("Receipt\nTotal Paid: 1,225.00 USD"), 122500, "total", "USD")));

t("qty column before a $ price is not money", () => {
  const r = findMoney("Description Qty Amount\nProvide Auto (Aug 01-31 2026) 20 $132.64\nGRAND TOTAL 134 $1507.74");
  assert.deepEqual(minors(r).sort(), ["13264", "150774"].sort(), dump(r));
  assert.ok(has(r, 150774, "total", "USD"));
});

// ---------- review fixes ----------
t("rates under a header ending in Total are not totals", () => {
  const r = findMoney("Tax Invoice\nItem Qty Rate Total\n2 500.00 1,000.00\nGrand Total 1,180.00");
  assert.ok(has(r, 50000, "other") && has(r, 100000, "other") && has(r, 118000, "total"), dump(r));
  assert.ok(!has(r, 50000, "total") && !has(r, 100000, "total"), dump(r));
});
t("Total row with taxable / tax / total columns: only the last is the total", () => {
  const r = findMoney("Total 10,000.00 1,800.00 11,800.00");
  assert.deepEqual(r.filter((x) => x.kind === "total").map((x) => x.minor), [B(1180000)], dump(r));
});
t("stacked label column then value column pairs by position", () => {
  const r = findMoney("Tax Invoice\nSub Total\nIGST 18%\nTotal\n10,000.00\n1,800.00\n11,800.00");
  assert.deepEqual(r.filter((x) => x.kind === "total").map((x) => x.minor), [B(1180000)], dump(r));
});
t("Indian ':-' and ' - ' separators are not minus signs", () => {
  for (const [s, v] of [
    ["Total:-1,200.00", 120000],
    ["Grand Total:-₹11,800.00", 1180000],
    ["Total Amount :- Rs. 12,000/-", 1200000],
    ["Total Amount Rs.-11,800/-", 1180000],
    ["Balance Due - $1,200.00", 120000],
    ["Total - Rs. 5,000", 500000],
  ] as const) {
    const r = one(s);
    assert.equal(r.minor, B(v), s);
    assert.equal(r.kind, "total", s);
  }
});
t("a grand total after hundreds of line amounts is kept", () => {
  const text = "Invoice\n" + Array.from({ length: 450 }, (_, i) => `Item ${i} ${(1000 + i).toFixed(2)}`).join("\n") + "\nGrand Total 99,999.99";
  assert.ok(has(findMoney(text), 9999999, "total"));
});
t("bank statements are not invoice-like", () => {
  const stmt = "HDFC BANK\nStatement of Account\nAccount No 50200012345678 IFSC HDFC0000123\nOpening Balance 10,000.00\n" +
    Array.from({ length: 20 }, (_, i) => `${String(i + 1).padStart(2, "0")}/02/2026 UPI/RAZORPAY/${i} 1,000.00 Dr 9,000.00 Cr`).join("\n") +
    "\nClosing Balance 5,000.00\nTotal 20,000.00";
  assert.equal(isBankStatement(stmt), true);
  assert.equal(isInvoiceLike(stmt), false);
  assert.equal(isBankStatement(US_INVOICE), false);
  assert.equal(isBankStatement(IN_INVOICE), false);
  assert.equal(isBankAlert("Dear Customer, INR 5,000.00 has been debited from A/c XX1234 on 01-02-26 to VPA zephyr@upi. Avl Bal INR 10,000.00"), true);
  assert.equal(isBankAlert(US_INVOICE), false);
});

// ---------- spreadsheets (.xlsx cells → text) ----------
t("sheet: Total label + amount in a later cell is the total, quantities stay whole", () => {
  const text = sheetText([
    ["Tax Invoice", null, null, null],
    ["Item", "Qty", "Rate", "Amount"],
    ["Web development", 160, 25, 4000],
    ["Hosting", 12, 1507.74 / 12, 1507.74],
    [null, null, null, null],
    ["Total", null, null, 5507.74],
  ]);
  assert.match(text, /^Web development {2}160 {2}25\.00 {2}4000\.00$/m, text);
  assert.match(text, /^Hosting {2}12 {2}125\.6\d {2}1507\.74$/m, text);
  assert.match(text, /^Total {2}5507\.74$/m, text);
  const r = findMoney(text);
  assert.ok(has(r, 550774, "total"), dump(r));
  assert.ok(has(r, 400000, "other") && has(r, 150774, "other") && has(r, 2500, "other"), dump(r));
  assert.ok(!has(r, 16000) && !has(r, 1200) && !has(r, 1600) && !has(r, 12), dump(r));
});
t("sheet: whole-number money under an Amount header, years / IDs / counts stay non-money", () => {
  const text = sheetText([
    ["Invoice No", "Year", "Hours", "Amount"],
    [10234, 2026, 40, 20000],
    ["Grand Total", null, null, 20000],
  ]);
  assert.match(text, /^10234 {2}2026 {2}40 {2}20000\.00$/m, text);
  const r = findMoney(text);
  assert.deepEqual(minors(r).sort(), ["2000000", "2000000"], dump(r));
  assert.ok(has(r, 2000000, "total"), dump(r));
});
t("sheet: label-less footer row equal to the column sum is labelled Total; long-decimal columns stay non-money", () => {
  const text = sheetText([
    ["Account name", "Reach", "Frequency", "Currency", "Amount spent", "Reporting starts"],
    ["Acct-1036", 10825, 1.73672055, "USD", 2293.98, new Date(Date.UTC(2026, 8, 1))],
    ["Acct-1034", 3573, 1.21270641, "USD", 489.7, new Date(Date.UTC(2026, 8, 1))],
    ["Acct-1021", 583, 1.16123499, "USD", 10.08, new Date(Date.UTC(2026, 8, 1))],
    [null, null, null, null, 2793.7599999999998],
  ]);
  assert.match(text, /USD {2}489\.70 {2}2026-09-01/, text);
  assert.match(text, /^Total {2}2793\.76$/m, text);
  const r = findMoney(text);
  assert.ok(has(r, 279376, "total"), dump(r));
  assert.ok(has(r, 229398, "other", "USD"), dump(r));
  assert.ok(!has(r, 174) && !has(r, 173) && !r.some((x) => x.minor === B(1082500)), dump(r));
});
t("sheet: a total row that is not the sum stays unlabelled", () => {
  const text = sheetText([
    ["Item", "Amount"],
    ["A", 100.5],
    ["B", 200.25],
    [null, 999.99],
  ]);
  assert.ok(!/Total/.test(text), text);
});

t("sheet: GST % / Tax Year / Corporate ID whole numbers stay non-money", () => {
  const text = sheetText([
    ["Item", "Corporate ID", "GST %", "Tax Year", "Amount"],
    ["Widget", 12345, 18, 2026, 300],
  ]);
  assert.match(text, /^Widget {2}12345 {2}18 {2}2026 {2}300\.00$/m, text);
  const r = findMoney(text);
  assert.ok(has(r, 30000), dump(r));
  assert.ok(!has(r, 1234500) && !has(r, 1800) && !has(r, 202600), dump(r));
});
t("sheet: count marker loses to a strong money noun (Total Amount #, Amount (incl. GST %))", () => {
  const text = sheetText([
    ["Item", "Total Amount #", "Amount (incl. GST %)"],
    ["Widget", 300, 354],
  ]);
  assert.match(text, /^Widget {2}300\.00 {2}354\.00$/m, text);
});

console.log(`amounts self-test: ${n} checks passed`);
