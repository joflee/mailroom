// Pure self-test for the rule-based invoice reader (no DB, no AI). Run: npx tsx src/lib/billing/finder/rulestest.ts
// Every fixture is SYNTHETIC: invented companies, tax ids, numbers and amounts, modelled on common layouts.
import assert from "node:assert/strict";
import { amountInWords, docDateOrder, parseDateIn, parseInvoiceText, type RuleCompany, type RuleResult } from "./invoiceRules";

let n = 0;
const eq = (actual: unknown, expected: unknown, msg: string) => {
  assert.deepEqual(actual, expected, msg);
  n++;
};
const ok = (cond: boolean, msg: string) => {
  assert.ok(cond, msg);
  n++;
};
const show = (r: RuleResult) => JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1);
const run = (name: string, fn: () => void) => {
  try {
    fn();
  } catch (e) {
    console.error(`FAIL ${name}`);
    throw e;
  }
};

// Owner: a US LLC and an Indian LLP that share a trade name (the LLC vs LLP trap).
const US: RuleCompany = { id: "co-us", names: ["Quillfeather Labs LLC", "Quillfeather Labs"], taxIds: ["98-7654321"], country: "US", currency: "USD" };
const IN: RuleCompany = { id: "co-in", names: ["Quillfeather Labs LLP"], taxIds: ["27AAQFQ1234K1Z5", "AAQFQ1234K"], country: "IN", currency: "INR" };
const COS = [US, IN];

// ---------- 1. US agency invoice (we are the seller), "Bill To" + EIN ----------
const usAgency = `
                                          INVOICE

                                                          Quillfeather
QUILLFEATHER LABS LLC
EIN: 98-7654321
Email: billing@quillfeather.example
12 Harbor Rd Ste 4,
Cheyenne, WY 82001

Invoice No.: 2026/10/017
Date: 3rd Oct 2026

Bill To:
Bluefin Ventures Inc
ap@bluefin.example
400 Market St, Suite 9,
Austin, TX 78701, United States

 Description                                      Qty        Amount

 Lead generation - Insurance - 1 to 30 Sep        1,250      $ 18,437.50

 GRAND TOTAL                                      1,250      $ 18,437.50 /-

Bank Name: Example Bank N.A.
Beneficiary Name: Quillfeather Labs LLC
Account Number: 000123456789
`;
run("us agency", () => {
  const r = parseInvoiceText(usAgency, COS, { companyId: "co-us", direction: "sent", amountMinor: BigInt(1843750), mailDate: "2026-10-03" });
  eq(r.kind, "invoice", "us: kind");
  eq(r.isInvoice, true, "us: isInvoice");
  eq(r.invoiceNumber.value, "2026/10/017", "us: number with slashes is not a date");
  eq(r.issueDate.value, "2026-10-03", "us: '3rd Oct 2026'");
  eq(r.total.value, "18437.50", "us: total");
  ok(r.total.source.startsWith("bank line"), "us: total from bank line");
  eq(r.currency.value, "USD", "us: currency");
  eq(r.companyId.value, "co-us", "us: company");
  eq(r.direction.value, "sent", "us: direction sent");
  ok(r.direction.confidence >= 0.9, "us: direction confident");
  eq(r.counterpartyName.value, "Bluefin Ventures Inc", "us: counterparty from Bill To");
  eq(r.counterpartyEmail, "ap@bluefin.example", "us: counterparty email");
  ok(r.description?.startsWith("Lead generation") ?? false, "us: description");
  ok(r.overall >= 0.8, `us: overall ${r.overall}`);
});

// ---------- 2. Indian GST tax invoice (CGST/SGST, GSTIN both sides, amount in words), we are the buyer ----------
const gstInvoice = `
                            Marigold Softworks Private Limited
                            21, Lotus Business Park, Ring Road
                            Pune Maharashtra 411001
                            India
                            GSTIN 27AACCM5678P1ZQ                                   TAX INVOICE
#                                   : INV-2627-044           Place Of Supply           : Maharashtra (27)
Invoice Date                        : 04/06/2026
Due Date                            : 19/06/2026

Bill To

QUILLFEATHER LABS LLP
GSTIN 27AAQFQ1234K1Z5

    #     Item & Description                                        HSN/SAC      Qty              Rate     Amount
    1     App maintenance                                          998313      10.00         2,500.00    25,000.00
          May 2026                                                             Hours
                                                                                    Sub Total             25,000.00
Total In Words
                                                                                  CGST9 (9%)               2,250.00
Indian Rupee Twenty-Nine Thousand Five Hundred Only
                                                                                  SGST9 (9%)               2,250.00
                                                                                          Total           29,500.00
                                                                                Balance Due               29,500.00
Account Holder
MARIGOLD SOFTWORKS PRIVATE LIMITED
IFSC Code : ABCD0001234
`;
run("gst", () => {
  const r = parseInvoiceText(gstInvoice, COS, { companyId: "co-in", direction: "received" });
  eq(r.kind, "tax_invoice", "gst: kind");
  eq(r.invoiceNumber.value, "INV-2627-044", "gst: '#' number");
  eq(r.issueDate.value, "2026-06-04", "gst: dd/mm for INR");
  eq(r.dueDate.value, "2026-06-19", "gst: due");
  eq(r.currency.value, "INR", "gst: INR");
  eq(r.subtotal.value, "25000.00", "gst: subtotal");
  eq(r.taxTotal.value, "4500.00", "gst: tax total");
  eq(r.taxBreakdown, { "CGST 9%": "2250.00", "SGST 9%": "2250.00" }, "gst: breakdown");
  eq(r.total.value, "29500.00", "gst: total");
  ok(r.total.confidence >= 0.95, "gst: sum check raises confidence");
  eq(r.companyId.value, "co-in", "gst: company by GSTIN");
  eq(r.direction.value, "received", "gst: we are the buyer");
  eq(r.counterpartyName.value, "Marigold Softworks Private Limited", "gst: seller from header");
  eq(r.counterpartyTaxId.value, "27AACCM5678P1ZQ", "gst: seller GSTIN");
  eq(r.notes.filter((x) => x.startsWith("CONFLICT")).length, 0, "gst: no conflict");
});

// ---------- 3. IGST export / interstate invoice (we are the seller, two-column header) ----------
const igst = `
                                                                                     TAX INVOICE
                                                                                           Invoice No: QL/EX/0031
                                                                                                   Date: 15/09/2026

 Business Information:                                     Bill To:

 Quillfeather Labs LLP                                     NORTHWIND RETAIL PRIVATE
 4 Orchid Lane, Andheri East                               LIMITED
 Mumbai, Maharashtra - 400069                              Plot 7, Sector 5, Salt Lake
 Email: accounts@quillfeather.example                      Kolkata, West Bengal - 700091
 GSTIN: 27AAQFQ1234K1Z5     PAN: AAQFQ1234K                 GSTIN: 19AABCN4321M1Z2

S.No     Item Name & Description                        HSN/SAC          Unit       Rate        Total Amount
  1      Dashboard build - Phase 2                       998314           1 NOS      ₹80,000.00   ₹80,000.00

                                                                      Sub Total:                      ₹80,000.00
                                                                      IGST @ 18%:                     ₹14,400.00
                                                                      Total Amount:                   ₹94,400.00

Amount in Words:
Ninety Four Thousand Four Hundred Rupees Only

Bank: Example Bank          A/C Holder: Quillfeather Labs LLP
`;
run("igst", () => {
  const r = parseInvoiceText(igst, COS, { companyId: "co-in", direction: "sent" });
  eq(r.kind, "tax_invoice", "igst: kind");
  eq(r.invoiceNumber.value, "QL/EX/0031", "igst: number");
  eq(r.issueDate.value, "2026-09-15", "igst: 15/09 unambiguous");
  eq(r.taxBreakdown, { "IGST 18%": "14400.00" }, "igst: breakdown");
  eq(r.total.value, "94400.00", "igst: total");
  eq(r.direction.value, "sent", "igst: Business Information block = seller");
  eq(r.companyId.value, "co-in", "igst: LLP");
  eq(r.counterpartyName.value, "NORTHWIND RETAIL PRIVATE LIMITED", "igst: wrapped buyer name joined");
  eq(r.counterpartyTaxId.value, "19AABCN4321M1Z2", "igst: buyer GSTIN");
  eq(amountInWords("Ninety Four Thousand Four Hundred Rupees Only"), BigInt(9440000), "words: 94,400");
});

// ---------- 4. Singapore-style "Tax Invoice" with full-width colons ----------
const sg = `
Harborlight Digital Pte. Ltd.
88 Example Road, #10-01, SINGAPORE 118000
201912345K

                                                     Tax Invoice
Billed To: Quillfeather Labs LLC                                   Invoice Date：2026-11-05
Address: 12 Harbor Rd Ste 4, Cheyenne, WY 82001,
United States                                                      Invoice Number：HD202611000000777

                                                                   Currency: USD

              DESCRIPTION                                   AMOUNT          GST RATE      GST AMOUNT
               advertising fee                              12,500.00          0%           0.00

                                                                            Net amount before GST    12,500.00
                                                                            GST                      0.00
                                                                            Total Amount             12,500.00
`;
run("sg", () => {
  const r = parseInvoiceText(sg, COS, { companyId: "co-us", direction: "received" });
  eq(r.invoiceNumber.value, "HD202611000000777", "sg: full-width colon number");
  eq(r.issueDate.value, "2026-11-05", "sg: ISO date");
  eq(r.currency.value, "USD", "sg: Currency label");
  eq(r.currency.source, "label 'Currency'", "sg: currency source");
  eq(r.total.value, "12500.00", "sg: total");
  eq(r.subtotal.value, "12500.00", "sg: net before GST");
  eq(r.companyId.value, "co-us", "sg: LLC billed");
  eq(r.direction.value, "received", "sg: received");
  eq(r.counterpartyName.value, "Harborlight Digital Pte. Ltd.", "sg: issuer from header");
  eq(r.counterpartyTaxId.value, "201912345K", "sg: UEN");
});

// ---------- 5. Stripe-style invoice and receipt ----------
const stripeInvoice = `
Invoice                                                                            Corvid Studio OÜ
Invoice number 7A1B2C3D-0042
Date of issue    September 15, 2026
Date due         September 29, 2026

Corvid Studio OÜ                                            Bill to
Example tn 1                                                Quillfeather Labs LLC
10111 Tallinn                                               82001
Estonia                                                     United States

€450.00 due September 29, 2026

Description                                Qty         Unit price           Amount
Monthly membership                           1         €450.00             €450.00

                                           Subtotal                         €450.00
                                           Total                            €450.00
                                           Amount due                       €450.00
`;
const stripeReceipt = stripeInvoice
  .replace("Invoice  ", "Receipt  ")
  .replace("Date due         September 29, 2026", "Receipt number 1111-2222\nDate paid        September 15, 2026")
  .replace("€450.00 due September 29, 2026", "€450.00 paid on September 15, 2026")
  .replace("Amount due", "Amount paid");
run("stripe", () => {
  const r = parseInvoiceText(stripeInvoice, COS, { companyId: "co-us", direction: "received", mailDate: "2026-09-15" });
  eq(r.kind, "invoice", "stripe: kind");
  eq(r.invoiceNumber.value, "7A1B2C3D-0042", "stripe: number");
  eq(r.issueDate.value, "2026-09-15", "stripe: date of issue");
  eq(r.dueDate.value, "2026-09-29", "stripe: date due");
  eq(r.currency.value, "EUR", "stripe: EUR");
  eq(r.total.value, "450.00", "stripe: total");
  eq(r.counterpartyName.value, "Corvid Studio OÜ", "stripe: seller");
  eq(r.direction.value, "received", "stripe: received");
  const rc = parseInvoiceText(stripeReceipt, COS, { companyId: "co-us", direction: "received" });
  eq(rc.kind, "receipt", "receipt: kind");
  eq(rc.isInvoice, true, "receipt: a received bill counts");
  eq(rc.invoiceNumber.value, "7A1B2C3D-0042", "receipt: invoice number preferred over receipt number");
  eq(rc.total.value, "450.00", "receipt: amount paid");
});

// ---------- 6. Zoho-Books-style US invoice (received), mm/dd vs dd/mm by mail date ----------
const zoho = `
 BRIGHTLINE MEDIA INC
 77 West 20th Street, 3rd Floor
 New York NY 10011
 United States
 finance@brightline.example
INVOICE
 BILL TO                                          INVOICE NO.  BM-3391
 Quillfeather Labs LLC                            DATE 03/11/2026
 12 Harbor Rd Ste 4                               DUE DATE 03/11/2026
 Cheyenne WY 82001
 ITEM          DESCRIPTION                     QTY        RATE           AMOUNT
 PPC-          Media spend Oct'26               1      $40,000.00     $40,000.00
               Management fee @4%               1       $1,600.00      $1,600.00
                                     SUBTOTAL                          $41,600.00
                                     TOTAL                             $41,600.00
                                     BALANCE DUE                       $41,600.00
 EIN -12-3456789
`;
run("zoho", () => {
  const r = parseInvoiceText(zoho, COS, { companyId: "co-us", mailDate: "2026-03-12" });
  eq(r.invoiceNumber.value, "BM-3391", "zoho: number");
  eq(r.issueDate.value, "2026-03-11", "zoho: mm/dd chosen by mail date");
  eq(r.total.value, "41600.00", "zoho: total");
  eq(r.counterpartyName.value, "BRIGHTLINE MEDIA INC", "zoho: header seller");
  eq(r.counterpartyTaxId.value, "123456789", "zoho: seller EIN");
  eq(r.counterpartyEmail, "finance@brightline.example", "zoho: email");
  eq(r.description, "Media spend Oct'26", "zoho: description column preferred over item code");
  eq(r.direction.value, "received", "zoho: billed to us");
  // a document forwarded months later keeps its own (locale) reading: the mail date never swaps a past date
  const later = parseInvoiceText(zoho, COS, { companyId: "co-us", mailDate: "2026-11-04" });
  eq(later.issueDate.value, "2026-03-11", "zoho: a later mail date does not swap mm/dd");
  // …but a reading dated after the mail is rejected for the other one
  const future = parseInvoiceText(zoho.replace(/03\/11\/2026/g, "11/03/2026"), COS, { companyId: "co-us", mailDate: "2026-03-12" });
  eq(future.issueDate.value, "2026-03-11", "zoho: mm/dd reading after the mail date → dd/mm");
});

// ---------- 7. Proforma and 8. quotation ----------
const proforma = `
PROFORMA INVOICE
#5512
Date                 Bill to                         From
11/28/2026           Quillfeather Labs LLC           Pixelmoor LLC
Valid until          12 Harbor Rd Ste 4              9 Example Ave, Denver CO
12/05/2026           VAT No. 98-7654321              ar@pixelmoor.example
 Service                                         Amount
 Advertising services                          $3,000.00
                                          Total $3,000.00
This is not a tax invoice.
`;
const quote = `
Tinbird Interiors Pvt Ltd
QUOTATION
Quotation No: Q-2026-118          Date: 02/11/2026
To:
Quillfeather Labs LLP
Item                       Qty       Rate         Amount
Office chairs               10    4,500.00     45,000.00
                                 Grand Total   45,000.00
`;
run("proforma/quote", () => {
  const p = parseInvoiceText(proforma, COS, { companyId: "co-us" });
  eq(p.kind, "proforma", "proforma: kind");
  eq(p.isInvoice, false, "proforma: not an invoice");
  eq(p.invoiceNumber.value, "5512", "proforma: '#5512'");
  eq(p.issueDate.value, "2026-11-28", "proforma: date under the 'Date' column header");
  eq(p.counterpartyName.value, "Pixelmoor LLC", "proforma: From column");
  eq(p.direction.value, "received", "proforma: we are under Bill to");
  ok(p.overall <= 0.5, "proforma: overall capped");
  const q = parseInvoiceText(quote, COS, {});
  eq(q.kind, "quote", "quote: kind");
  eq(q.isInvoice, false, "quote: not an invoice");
  eq(q.total.value, "45000.00", "quote: total still read");
  eq(q.companyId.value, "co-in", "quote: LLP named");
});

// ---------- 9. HDFC-style transfer confirmation (OCR, "₹" read as "%" and as "2") ----------
const transferOcr = `HT EXAMPLE BANK
We understand your world
To From
SAFFRON CLOUD SERVICES PRIVATE LIMITED QUILLFEATHER LABS LLP
Current A/C eo *¥** xxx 0905 To] Current A/C o *¥¥* x¥kx 439 10
Amount Transfer Mode
%17,700.00 NEFT
Seventeen Thousand Seven Hundred Rupees Only
Transfer Date Reference ID
16 Sept 2026 EXMPH001234567890
Note
INV2627 027`;
const transferBadDigits = transferOcr.replace("%17,700.00", "217,700.00");
run("transfer", () => {
  const r = parseInvoiceText(transferOcr, COS, { companyId: "co-in", direction: "received" });
  eq(r.kind, "payment_proof", "transfer: kind");
  eq(r.isInvoice, false, "transfer: not an invoice");
  eq(r.total.value, "17700.00", "transfer: amount (% glyph)");
  eq(r.currency.value, "INR", "transfer: % glyph read as rupee");
  eq(r.issueDate.value, "2026-09-16", "transfer: '16 Sept 2026'");
  eq(r.direction.value, "received", "transfer: we are 'From' = we paid a bill");
  eq(r.counterpartyName.value, "SAFFRON CLOUD SERVICES PRIVATE LIMITED", "transfer: payee from To/From line");
  const b = parseInvoiceText(transferBadDigits, COS, { companyId: "co-in" });
  eq(b.total.value, "17700.00", "transfer: amount in words beats a misread figure");
  eq(amountInWords("Seventy Thousand Two Hundred Sixty Rupees And Seventy Four Paise Only"), BigInt(7026074), "words: paise");
  eq(amountInWords("One Lakh Thirty Nine Thousand Two Hundred Rupees Only"), BigInt(13920000), "words: lakh");
});

// ---------- 10. Bank statement fragment ----------
const statement = `
STATEMENT OF ACCOUNT
Account No: 000111222333        IFSC: ABCD0000001
Statement Period: 01/10/2026 to 31/10/2026
Opening Balance                                   1,20,000.00
01/10/2026   NEFT-SAFFRON CLOUD            17,700.00 Dr      1,02,300.00
05/10/2026   IMPS-CLIENT PAYMENT                       50,000.00 Cr   1,52,300.00
Closing Balance                                   1,52,300.00
`;
run("statement", () => {
  const r = parseInvoiceText(statement, COS, { companyId: "co-in" });
  eq(r.kind, "statement", "statement: kind");
  eq(r.isInvoice, false, "statement: not an invoice");
  ok(r.overall <= 0.5, "statement: low overall");
});

// ---------- 11. LLC vs LLP: the document bills the LLP, the bank account is the LLC's ----------
const llpBilled = gstInvoice.replace("GSTIN 27AAQFQ1234K1Z5", "");
run("llc vs llp", () => {
  const r = parseInvoiceText(llpBilled, COS, { companyId: "co-us", direction: "received" });
  eq(r.companyId.value, "co-in", "conflict: the document's company is kept (LLP named)");
  ok(r.companyId.confidence <= 0.3, "conflict: low company confidence");
  ok(r.notes.some((x) => x.startsWith("CONFLICT")), "conflict: note added");
  ok(r.overall <= 0.3, "conflict: low overall");
  // only the LLC is an owner company: an "LLP" with the same trade name is someone else
  const onlyUs = parseInvoiceText(llpBilled, [US], { companyId: "co-us", direction: "received" });
  ok(onlyUs.companyId.value === "co-us" && onlyUs.companyId.confidence <= 0.55, "llp≠llc: falls back to bank account, weakly");
  ok(onlyUs.notes.some((x) => /legal suffix/.test(x)), "llp≠llc: suffix note");
  // "LLC" printed: must never resolve to the LLP
  const llc = parseInvoiceText(llpBilled.replace("QUILLFEATHER LABS LLP", "QUILLFEATHER LABS LLC"), COS, { companyId: "co-in" });
  eq(llc.companyId.value, "co-us", "llc printed → LLC even when hinted LLP");
  ok(llc.notes.some((x) => x.startsWith("CONFLICT")), "llc printed with LLP hint → conflict note");
  // a bare trade name is ambiguous between the two: the bank account decides, not too confidently
  const bare = parseInvoiceText(llpBilled.replace("QUILLFEATHER LABS LLP", "QUILLFEATHER LABS"), COS, { companyId: "co-us" });
  eq(bare.companyId.value, "co-us", "bare name → hinted company");
  ok(bare.companyId.confidence <= 0.7, "bare name → moderate confidence");
});

// ---------- misc: dates, vendor hints, OCR-mangled names ----------
run("misc", () => {
  eq(parseDateIn("05-Nov-26")?.iso, "2026-11-05", "date: 05-Nov-26");
  eq(parseDateIn("16 Dec 2025th")?.iso, "2025-12-16", "date: stray ordinal");
  eq(parseDateIn("September 15, 2026")?.iso, "2026-09-15", "date: Month d, y");
  eq(parseDateIn("16 Sept 2026")?.iso, "2026-09-16", "date: Sept");
  eq(parseDateIn("04/06/2026", { preferDmy: false })?.iso, "2026-04-06", "date: mdy for USD");
  eq(parseDateIn("04/06/2026", { preferDmy: true })?.iso, "2026-06-04", "date: dmy for INR");
  const custom = "Acme Widgets Ltd\nRef. Code: AW/7781\nInvoice Date: 01/12/2026\nBill To: Quillfeather Labs LLC\nTotal: $1,200.00\n";
  const r = parseInvoiceText(custom, COS, { vendor: { numberLabel: "Ref. Code", counterpartyName: "Acme Widgets Ltd" }, currency: "USD" });
  eq(r.invoiceNumber.value, "AW/7781", "vendor numberLabel");
  ok(r.counterpartyName.confidence >= 0.9, "vendor name agrees → confident");
  const ocrName = "Example Supplies Ltd\nInvoice No: ES-9\nDate: 2026-11-02\nBill To: Quilfeather Lab LLC\nTotal: $90.00\n";
  const o = parseInvoiceText(ocrName, [US]);
  eq(o.companyId.value, "co-us", "fuzzy OCR name");
  eq(o.direction.value, "received", "fuzzy OCR name role");
  // only the LLC is ours: a document issued by the LLP sibling (or one only showing our mail domain) is not ours
  const sibling = "TAX INVOICE\nInvoice No: QL/A/0003\nDate: 14/08/2026\n\nBusiness Information:        Bill To:\nQuillfeather Labs LLP        Harbor Tools Private Limited\nEmail: billing@quillfeatherlabs.example\n\nTotal Amount: ₹31,416.50\n";
  const sib = parseInvoiceText(sibling, [US]);
  eq(sib.companyId.value, null, "LLP sibling with only the LLC on file → no company");
  eq(sib.direction.value, null, "LLP sibling → no direction");
  const domainOnly = "INVOICE\nInvoice No: D-1\nDate: 2026-11-02\nReply to accounts@quillfeatherlabs.example\nTotal: $10.00\n";
  ok(!parseInvoiceText(domainOnly, [US]).companyId.source.includes("similar name"), "mail domain is not a fuzzy name hit");
  // three-column card: our EIN printed far below "Bill to" (outside the block) is not the vendor's tax id
  const card = [
    "PROFORMA INVOICE", "#77", "",
    "Date                    Bill to                       From",
    "11/02/2026              Quillfeather Labs LLC         Harbor Ads LLC",
    "", "Terms                   1 Main St", "Net 1", "", "                        Springfield", "", "                        United States", "",
    "                        VAT No. 11-2223334", "",
    "   Service                                                   Amount",
    "   Advertising                                               $900.00", "",
    "Total                                                        $900.00",
  ].join("\n");
  const cr = parseInvoiceText(card, COS, { direction: "received" });
  ok(cr.counterpartyTaxId.value !== "112223334", "id under our own name is not the counterparty's");
  const dueBefore = "INVOICE\nInvoice No: Z-1\nInvoice Date: 2026-11-10\nDue Date: 2026-10-01\nTotal: $5.00\n";
  eq(parseInvoiceText(dueBefore, COS).dueDate.value, null, "due before issue dropped");
});

// ---------- 12. Retail GST bill: indented "Bill To Party" over a left-aligned "Name : X" form, the buyer is our LLP
// sibling, figures in a columnar table ("Totals" row + "GST Total" box), an ambiguous date forwarded months later ----------
/** a line with each text starting at its column */
const at = (...parts: [number, string][]) => parts.reduce((s, [col, t]) => s.padEnd(col) + t, "");
const retail = [
  at([60, "Lakeview Electronics Pvt. Ltd."]),
  at([120, "TAX INVOICE"]),
  at([1, "NASHIK (CITY CENTRE)"], [118, "(Original for Recipient)"]),
  "Unit 4 to 6, Harbour Arcade, College Road",
  at([0, "State    : 27 - Maharashtra"], [45, "Tel No : Nashik"]),
  "GSTN No : 27AABCL4321Q1Z9",
  "PAN No     : AABCL4321Q",
  "",
  at([1, "Place of Supply : 27 - Maharashtra"], [97, "Invoice Number : LVE-N 0412"]),
  at([1, "Reverse Charge not Applicable"], [97, "Invoice Date    : 10-05-2026"]),
  "",
  at([30, "Bill To Party"], [125, "Ship To Party"]),
  at([1, "Name        : QUILLFEATHER LABS LLP"], [92, "Code         : 7700001"]),
  at([1, "Address    : 4 ORCHID LANE, ANDHERI EAST,"], [92, "Address      : 4 ORCHID LANE"]),
  at([12, ": Andheri (Nashik)"], [47, "Nashik"]),
  at([1, "State      : 27 - Maharashtra"], [38, "Pin : 422001"]),
  at([1, "GSTN No    : 27AAQFQ1234K1Z5"], [38, "PAN No:AAQFQ1234K"]),
  "",
  at([0, "SCode"], [22, "Item Name"], [69, "Qty"], [82, "Rate"], [94, "Taxable Value"], [117, "SGST"], [136, "CGST"], [151, "IGST"], [167, "Amount"]),
  at([114, "Rate%"], [123, "Value"], [132, "Rate% Value"], [148, "Rate% Value"]),
  at([1, "EL2201"], [20, "LAPTOP SLEEVE 14IN"], [69, "1"], [82, "11800"], [97, "10000"], [114, "9.00"], [124, "900"], [133, "9.00"], [141, "900"], [169, "11800"]),
  at([1, "EL2201"], [20, "LAPTOP SLEEVE 14IN"], [69, "1"], [82, "11800"], [97, "10000"], [114, "9.00"], [124, "900"], [133, "9.00"], [141, "900"], [169, "11800"]),
  "",
  at([73, "2"], [105, "20000"], [124, "1800"], [141, "1800"], [169, "23600"]),
  at([1, "Totals"]),
  at([1, "Amount in Words: Rupees Twenty Three Thousand Six Hundred Only"]),
  "",
  at([52, "(Valid From : 17.05.2026 To 16-05-2028)"]),
  "",
  at([16, "CGST Amt"], [36, "SGST Amt"], [58, "IGST Amt"], [79, "GST Total"]),
  at([6, "9%"], [23, "1800"], [46, "1800"], [85, "3600"]),
  "",
  at([100, "For LAKEVIEW ELECTRONICS PVT LTD"]),
].join("\n");
run("retail columns + sibling buyer", () => {
  // only the LLC is ours: the LLP in the buyer block is a sibling → the issuer in the header is the counterparty
  const r = parseInvoiceText(retail, [US], { mailDate: "2026-10-06" });
  eq(r.issueDate.value, "2026-05-10", "retail: the document's own dmy order beats mail-date proximity");
  eq(r.counterpartyName.value, "Lakeview Electronics Pvt. Ltd.", "retail: sibling billed → header issuer");
  eq(r.counterpartyTaxId.value, "27AABCL4321Q1Z9", "retail: issuer's GSTIN, never the sibling's PAN / GSTIN");
  eq(r.subtotal.value, "20000.00", "retail: subtotal from the Totals row");
  eq(r.taxTotal.value, "3600.00", "retail: tax from the GST Total box");
  eq(r.taxBreakdown, { SGST: "1800.00", CGST: "1800.00" }, "retail: tax columns");
  eq(r.total.value, "23600.00", "retail: total");
  ok(r.total.confidence >= 0.95, "retail: columns add up to the amount in words");
  // both companies ours: the "Name :" form under the indented heading is the buyer block → the LLP received it
  const both = parseInvoiceText(retail, COS, { mailDate: "2026-10-06" });
  eq(both.companyId.value, "co-in", "retail: LLP by its name / GSTIN in the left-aligned form");
  eq(both.direction.value, "received", "retail: the form is under 'Bill To Party'");
  eq(both.counterpartyName.value, "Lakeview Electronics Pvt. Ltd.", "retail: seller from header");
  // a figure-less table whose columns don't add up to the total is not used
  const off = parseInvoiceText(retail.replace("20000", "20500"), [US]);
  eq(off.subtotal.value, null, "retail: columns that don't add up are dropped");
});

// ---------- 13. dates: document order, locale, mail date only vetoes a future reading ----------
run("date order", () => {
  eq(docDateOrder("Invoice Date : 10-05-2026\nValid From : 17.05.2026"), "dmy", "order: day > 12 elsewhere → dmy");
  eq(docDateOrder("Date 05/10/2026  Due 05/24/2026"), "mdy", "order: second part > 12 → mdy");
  eq(docDateOrder("Date 05/10/2026"), null, "order: nothing proves it");
  eq(parseDateIn("10-05-2026", { preferDmy: false, docOrder: "dmy" })?.iso, "2026-05-10", "date: docOrder beats the currency's order");
  eq(parseDateIn("10-05-2026", { preferDmy: true, strongLocale: true, mailDate: "2026-10-06" })?.iso, "2026-05-10", "date: strong locale ignores a later mail");
  eq(parseDateIn("10-05-2026", { preferDmy: true, mailDate: "2026-10-06" })?.iso, "2026-05-10", "date: a reading before the mail is never swapped");
  eq(parseDateIn("05-10-2026", { preferDmy: true, mailDate: "2026-05-12" })?.iso, "2026-05-10", "date: a reading after the mail → the other one");
});

// ---------- 14. zero-rated invoice: an explicit "GST 0.00" is tax 0, not unknown ----------
const zeroGst = `
                                                                      TAX INVOICE
Ostara Media Pte. Ltd.
                                                                      Invoice Number: OM202611000000123
                                                                      Invoice Date: 2026-11-05
Billed To: Quillfeather Labs LLC                                      Currency: USD

 Description                                     Amount
 Advertising fee                                 20,000.00

                                  Net amount before GST    20,000.00
                                  GST                      0.00
                                  Total Amount             20,000.00
`;
run("zero gst", () => {
  const r = parseInvoiceText(zeroGst, COS, { companyId: "co-us" });
  eq(r.taxTotal.value, "0.00", "zero: tax total 0.00");
  eq(r.taxBreakdown, { GST: "0.00" }, "zero: breakdown");
  eq(r.subtotal.value, "20000.00", "zero: subtotal");
  ok(r.total.confidence >= 0.95, "zero: subtotal + 0 tax adds up");
  const usd = parseInvoiceText("INVOICE\nInvoice No: Z-9\nDate: 2026-11-05\nBill To: Quillfeather Labs LLC\nSubtotal: $310.00\nTax: $0.00\nTotal: $310.00\n", COS);
  eq(usd.taxTotal.value, "0.00", "zero: 'Tax: $0.00'");
});

// ---------- 15. transfer card "To | From" naming our sibling: the other name is the beneficiary ----------
const card2 = `
EXAMPLE BANK

To From

HARBOR TOOLS PRIVATE LIMITED QUILLFEATHER LABS LLP

Current A/C **** 0905 Current A/C **** 3310

Amount Transfer Mode
₹23,600.00 NEFT

Transfer Date Reference ID
14 Apr 2026 EXMP00932866209
`;
run("transfer card sibling", () => {
  for (const [cs, h] of [[[US], {}], [[US], { companyId: "co-us" }], [COS, {}]] as const) {
    const r = parseInvoiceText(card2, cs as unknown as RuleCompany[], h);
    eq(r.kind, "payment_proof", "card2: kind");
    eq(r.counterpartyName.value, "HARBOR TOOLS PRIVATE LIMITED", `card2: beneficiary, not the 'From' header (${cs.length} cos)`);
  }
});

void show;
console.log(`rulestest: ${n} assertions passed`);
