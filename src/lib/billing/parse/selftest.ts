// Self-test for statement parsing (no DB, no network):
//   npx tsx src/lib/billing/parse/selftest.ts
import assert from "node:assert/strict";
import { fromMinor } from "@/lib/billing/money";
import { parseAmount } from "./amounts";
import { detectHeader } from "./columns";
import { parseDelimited } from "./csv";
import { detectDateOrder, parseDate } from "./dates";
import { extractCounterparty } from "./narration";
import { dedupeHashes, extractRows, reconcileBalances } from "./table";
import type { Cell } from "./types";
import { readXlsx } from "./xlsx";

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}\n`, e);
    process.exitCode = 1;
  }
}

function parse(text: string, currency: string) {
  const rows = parseDelimited(text);
  const h = detectHeader(rows);
  assert.ok(h, "header not found");
  const r = extractRows(rows, h.headerIndex, h.map, { currency });
  const rec = reconcileBalances(r.txns, { unsigned: r.unsigned, opening: r.opening, authoritative: r.authoritative });
  return { h, ...r, rec, amounts: rec.txns.map((t) => fromMinor(t.amount)) };
}

test("amounts: Indian grouping, Dr/Cr suffix, brackets, symbols", () => {
  const v = (s: string) => {
    const a = parseAmount(s);
    return a && fromMinor(a.minor);
  };
  assert.equal(v("1,23,456.78"), "123456.78");
  assert.equal(v("12,345.67 Cr"), "12345.67");
  assert.equal(v("12.50 Dr"), "-12.50");
  assert.equal(v("12.50Dr"), "-12.50");
  assert.equal(v("(12.50)"), "-12.50");
  assert.equal(v("-12.50"), "-12.50");
  assert.equal(v("12.50-"), "-12.50");
  assert.equal(v("₹ 1,00,000"), "100000.00");
  assert.equal(v("INR 5,000.00"), "5000.00");
  assert.equal(v("$1,234.5"), "1234.50");
  assert.equal(v("USD 99"), "99.00");
  assert.equal(v(""), null);
  assert.equal(v("-"), null);
  assert.equal(v("Opening Balance"), null);
});

test("dates: Indian, US, month names, ISO, Excel serial", () => {
  assert.equal(parseDate("05/04/24", "dmy"), "2024-04-05");
  assert.equal(parseDate("05-04-2024", "dmy"), "2024-04-05");
  assert.equal(parseDate("05/04/2024", "mdy"), "2024-05-04");
  assert.equal(parseDate("01-Apr-2024"), "2024-04-01");
  assert.equal(parseDate("1 Sept 2024"), "2024-09-01");
  assert.equal(parseDate("01 APR 24"), "2024-04-01");
  assert.equal(parseDate("Apr 3, 2024"), "2024-04-03");
  assert.equal(parseDate("2024-04-03 10:22:11"), "2024-04-03");
  assert.equal(parseDate(45383), "2024-04-01");
  assert.equal(parseDate(new Date(Date.UTC(2024, 3, 1))), "2024-04-01");
  assert.equal(detectDateOrder(["03/04/2024", "13/04/2024"], "USD"), "dmy");
  assert.equal(detectDateOrder(["03/04/2024", "04/13/2024"], "INR"), "mdy");
  assert.equal(detectDateOrder(["03/04/2024"], "USD"), "mdy");
  assert.equal(detectDateOrder(["03/04/2024"], "INR"), "dmy");
});

const HDFC = `HDFC BANK Ltd.,,,,,,
Page No .: 1,,,,,,
Account Branch : MUMBAI - KANDIVALI,,,,,,
Address : 12 SOME ROAD,,,,,,
City : MUMBAI 400067,,,,,,
State : MAHARASHTRA,,,,,,
Phone no. : 18002026161,,,,,,
OD Limit : 0,,,,,,
Cust ID : 12345678,,,,,,
Account No : 50200012345678,,,,,,
A/C Open Date : 01/01/20,,,,,,
Account Status : Regular,,,,,,
RTGS/NEFT IFSC : HDFC0000001,,,,,,
Statement From : 01/04/24 To : 30/04/24,,,,,,
,,,,,,
Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
********,********,********,********,********,********,********
 01/04/24  ,UPI-RAJ TEXTILES-rajtex@ybl-YESB0000001-412345678901-PAYMENT  ,0000412345678901  , 01/04/24  ,   5000.00,         ,  "1,20,000.00"
 03/04/24  ,NEFT CR-CITI0000001-ACME LLC-NETBANK  MUM-N123456789  ,N123456789  , 03/04/24  ,         ,  250000.00,  370000.00
 03/04/24  ,"POS 512345XXXXXX1234 AMAZON PAY IN"  ,0000000000000000  , 03/04/24  ,   1180.00,         ,  368820.00
 13/04/24  ,UPI-RAJ TEXTILES-rajtex@ybl-YESB0000001-412345678902-PAYMENT  ,0000412345678902  , 13/04/24  ,   5000.00,         ,  363820.00
 13/04/24  ,UPI-RAJ TEXTILES-rajtex@ybl-YESB0000001-412345678902-PAYMENT  ,0000412345678902  , 13/04/24  ,   5000.00,         ,  358820.00
,,,,,,
**Statement Summary  :-,,,,,,
Opening Balance,Dr Count,Cr Count,Debits,Credits,Closing Bal,
"1,25,000.00",4,1,"16,180.00","2,50,000.00","3,58,820.00",
`;

test("HDFC-style CSV with preamble, footer and duplicate same-day rows", () => {
  const r = parse(HDFC, "INR");
  assert.equal(r.h.headerIndex, 15);
  assert.equal(r.txns.length, 5);
  assert.deepEqual(r.amounts, ["-5000.00", "250000.00", "-1180.00", "-5000.00", "-5000.00"]);
  assert.equal(r.rec.txns[0].txnDate, "2024-04-01");
  assert.equal(r.rec.txns[3].txnDate, "2024-04-13");
  assert.equal(r.rec.txns[0].counterparty, "RAJ TEXTILES");
  assert.equal(r.rec.txns[1].counterparty, "ACME LLC");
  assert.equal(r.rec.txns[1].reference, "N123456789");
  assert.equal(r.rec.flipped, false);
  assert.deepEqual(r.rec.mismatchRows, []);
  const hashes = dedupeHashes("acct-1", r.rec.txns);
  assert.equal(new Set(hashes).size, 5, "identical same-day rows must keep distinct hashes");
  assert.deepEqual(dedupeHashes("acct-1", parse(HDFC, "INR").rec.txns), hashes, "re-upload gives the same hashes");
});

const ICICI = `Detailed Statement
Account Number,XXXXXXXX1234
Transaction Period,From 01/04/2024 To 30/04/2024

Sl No,Tran Id,Value Date,Transaction Date,Transaction Posted Date,Cheque no / Ref No,Transaction Remarks,Cr/Dr,Transaction Amount(INR),Available Balance(INR)
1,S1234,02/04/2024,02/04/2024,02/04/2024 10:11:12 AM,-,MMT/IMPS/412345678901/RAJ TEXTILES/YES BANK,DR,"12,000.00","88,000.00"
2,S1235,15/04/2024,15/04/2024,15/04/2024 09:00:00 AM,-,NEFT-N105241234567-ACME LLC-INV 1001,CR,"1,00,000.00","1,88,000.00"
3,S1236,20/04/2024,20/04/2024,20/04/2024 09:00:00 AM,-,UPI/DR/412345678903/GOOGLE INDIA/UTIB/gpay@okaxis/Workspace,DR,"1,770.00","1,86,230.00"
`;

test("ICICI-style single amount with Cr/Dr column", () => {
  const r = parse(ICICI, "INR");
  assert.deepEqual(r.amounts, ["-12000.00", "100000.00", "-1770.00"]);
  assert.equal(r.rec.txns[1].txnDate, "2024-04-15");
  assert.equal(r.rec.txns[0].counterparty, "RAJ TEXTILES");
  assert.equal(r.rec.txns[1].counterparty, "ACME LLC");
  assert.equal(r.rec.txns[2].counterparty, "GOOGLE INDIA");
  assert.deepEqual(r.rec.mismatchRows, []);
});

const CHASE = `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #
DEBIT,04/15/2024,"ORIG CO NAME:GUSTO ORIG ID:9876543210 DESC DATE:240415 CO ENTRY DESCR:NET PAY SEC:CCD",-8250.00,ACH_DEBIT,41750.00,,
CREDIT,04/10/2024,"FEDWIRE CREDIT VIA: CITIBANK N.A. B/O: GLOBEX CORPORATION REF: INV-2024-07",15000.00,WIRE_INCOMING,50000.00,,
DEBIT,04/02/2024,"ACH DEBIT AMAZON WEB SERVICES",-123.45,ACH_DEBIT,35000.00,,
CREDIT,04/01/2024,"Online Transfer from CHK ...1234",35123.45,ACCT_XFER,35123.45,,
`;

test("US Chase-style signed amounts, MM/DD/YYYY, newest first", () => {
  const r = parse(CHASE, "USD");
  assert.deepEqual(r.amounts, ["-8250.00", "15000.00", "-123.45", "35123.45"]);
  assert.equal(r.rec.txns[0].txnDate, "2024-04-15");
  assert.equal(r.rec.txns[0].counterparty, "GUSTO");
  assert.equal(r.rec.txns[1].counterparty, "GLOBEX CORPORATION");
  assert.equal(r.rec.txns[2].counterparty, "AMAZON WEB SERVICES");
  assert.equal(r.rec.flipped, false);
  assert.deepEqual(r.rec.mismatchRows, []);
});

// a card / wallet export that prints purchases as positive amounts
const FLIPPED = `Date,Description,Amount,Balance
01/04/2024,Opening Balance,,"10,000.00"
02/04/2024,Payment to vendor,"500.00","9,500.00"
03/04/2024,Refund from vendor,"-200.00","9,700.00"
04/04/2024,Payment to other vendor,"1,000.00","8,700.00"
05/04/2024,Payment to vendor,"300.00","8,400.00"
`;

test("Mercury: signed Amount + Status 'Sent' column keeps deposits positive", () => {
  const csv = [
    "Date (UTC),Description,Amount,Status,Source Account,Bank Description,Reference,Note,Timestamp,Original Currency,Failure Reason",
    "12-01-2026,Card Cashback,12.34,Sent,Checking xx0001,,,,12-01-2026 01:03:13,,",
    "12-01-2026,Card Payment,-1500.00,Sent,Checking xx0001,AUTOPAY,,,12-01-2026 00:34:06,,",
    "11-28-2026,EXAMPLE MEDIA CO,25000.75,Sent,Checking xx0001,,,,11-28-2026 10:00:00,,",
    "11-27-2026,\"Sample Ads (SAMPLE AGENCY CO.,LTD)\",-8000.00,Sent,Checking xx0001,,,,11-27-2026 09:00:00,,",
    "11-26-2026,Demo Vendor Inc.,-400.00,Failed,Checking xx0001,,,,11-26-2026 09:00:00,,Insufficient funds",
  ].join("\n");
  const r = parse(csv, "USD");
  assert.equal(r.h.map.drcr, undefined, "Status must not be used as a Dr/Cr column");
  assert.deepEqual(r.amounts.slice().sort(), ["-1500.00", "-8000.00", "25000.75", "12.34"].sort());
  assert.equal(r.rec.txns.length, 4, "the Failed row is skipped");
});

test("flipped sign convention detected from the running balance", () => {
  const r = parse(FLIPPED, "INR");
  assert.equal(r.rec.flipped, true);
  assert.deepEqual(r.amounts, ["-500.00", "200.00", "-1000.00", "-300.00"]);
  assert.equal(fromMinor(r.opening!), "10000.00");
});

const UNSIGNED = `Txn Date,Description,Amount,Balance
02/04/2024,Fees,"500.00","9,500.00"
03/04/2024,Client receipt,"2,000.00","11,500.00"
04/04/2024,Rent,"1,000.00","10,500.00"
`;

test("unsigned amounts get their sign from balance movements", () => {
  const r = parse(UNSIGNED, "INR");
  assert.equal(r.unsigned, true);
  assert.deepEqual(r.amounts.slice(1), ["2000.00", "-1000.00"]);
});

test("balance mismatch reported, rows still imported", () => {
  const bad = CHASE.replace("41750.00", "41000.00");
  const r = parse(bad, "USD");
  assert.equal(r.rec.txns.length, 4);
  assert.ok(r.rec.mismatchRows.length >= 1);
});

test("semicolon / tab delimiters and wrapped narration", () => {
  const rows = parseDelimited("Txn Date\tDescription\tDebit\tCredit\tBalance\n01-Apr-2024\tNEFT DR-HDFC0000001-RAJ\t100.00\t\t900.00\n\tTEXTILES LTD\t\t\t\n02-Apr-2024\tINTEREST\t\t5.00\t905.00\n");
  const h = detectHeader(rows as Cell[][]);
  assert.ok(h);
  const r = extractRows(rows, h.headerIndex, h.map, { currency: "INR" });
  assert.equal(r.txns.length, 2);
  assert.equal(r.txns[0].description, "NEFT DR-HDFC0000001-RAJ TEXTILES LTD");
});

test("counterparty heuristics", () => {
  assert.equal(extractCounterparty("UPI/DR/412345678901/RAJ TEXTILES/YESB/rajtex@ybl/Payment"), "RAJ TEXTILES");
  assert.equal(extractCounterparty("NEFT CR-HDFC0000001-ACME LLC-NETBANK, MUM-N123456789"), "ACME LLC");
  assert.equal(extractCounterparty("TO TRANSFER-UPI/DR/412345678901/RAJ TEX/YESB/rajtex@ybl/Payment--"), "RAJ TEX");
  assert.equal(extractCounterparty("BY TRANSFER-NEFT*HDFC0000001*N123456*ACME LLC--"), "ACME LLC");
  assert.equal(extractCounterparty("IMPS-412345678901-RAJ TEXTILES-YESB-XXXXXXXX1234-PAYMENT"), "RAJ TEXTILES");
  assert.equal(extractCounterparty("ACH DEBIT GUSTO"), "GUSTO");
  assert.equal(extractCounterparty("WIRE IN 240410 ORG: ACME LTD REF: 123"), "ACME LTD");
  assert.equal(extractCounterparty("GUSTO DES:NET 123456 ID:7ABC INDN:ACME CO ID:9876 CCD"), "GUSTO");
  assert.equal(extractCounterparty("Card transaction of 12.00 USD issued by Github"), "Github");
  assert.equal(extractCounterparty("Received money from ACME LTD with reference INV-7"), "ACME LTD");
});

test("Chase: 'Description' beats 'Details' even with CHECK / DSLIP rows", () => {
  const r = parse(
    `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #
DEBIT,04/10/2024,AMAZON WEB SERVICES AWS.AMAZON.CO,-120.00,ACH_DEBIT,880.00,
CHECK,04/09/2024,CHECK 1042,-500.00,CHECK_PAID,1000.00,1042
DSLIP,04/08/2024,REMOTE ONLINE DEPOSIT,1500.00,DEPOSIT,1500.00,
`,
    "USD",
  );
  assert.equal(r.h.map.description, 2);
  assert.deepEqual(r.rec.txns.map((t) => t.description), ["AMAZON WEB SERVICES AWS.AMAZON.CO", "CHECK 1042", "REMOTE ONLINE DEPOSIT"]);
  assert.deepEqual(r.amounts, ["-120.00", "-500.00", "1500.00"]);
});

test("a stray quote inside an unquoted narration doesn't swallow later lines", () => {
  const rows = parseDelimited('Date,Narration,Debit,Credit\n01/01/2026,NEFT-12" PIPES TRADERS,100,\n02/01/2026,UPI-ABC,50,\n03/01/2026,UPI-DEF,,70\n04/01/2026,"multi\nline",10,\n').filter((r) => r.some((c) => c != null));
  assert.equal(rows.length, 5);
  assert.equal(rows[1][1], 'NEFT-12" PIPES TRADERS');
  assert.equal(rows[4][1], "multi line");
});

test("overdraft balance (Dr marker after Balance) is not read as a sign flip", () => {
  const r = parse(
    `Date,Description,Amount,Dr / Cr,Balance,Dr / Cr
01/04/2024,NEFT TO RAJ TEXTILES,"10,000.00",DR,"60,000.00",DR
02/04/2024,CLIENT RECEIPT,"5,000.00",CR,"55,000.00",DR
03/04/2024,RENT,"2,000.00",DR,"57,000.00",DR
`,
    "INR",
  );
  assert.equal(r.rec.flipped, false);
  assert.deepEqual(r.amounts, ["-10000.00", "5000.00", "-2000.00"]);
  assert.equal(fromMinor(r.rec.txns[0].balance!), "-60000.00");
  assert.deepEqual(r.rec.mismatchRows, []);
});

test("summary rows with numbers in the date column are not transactions", () => {
  const rows: Cell[][] = [
    ["Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"],
    [new Date(Date.UTC(2024, 3, 1)), "UPI-RAJ", 100, null, 900],
    [new Date(Date.UTC(2024, 3, 2)), "NEFT-ACME", null, 50, 950],
    ["STATEMENT SUMMARY", null, null, null, null],
    [50123.5, 1, 0, 5000, 45123.5],
  ];
  const h = detectHeader(rows);
  assert.ok(h);
  const r = extractRows(rows, h.headerIndex, h.map, { currency: "INR" });
  assert.equal(r.txns.length, 2);
});

test("ambiguous DD/MM vs MM/DD: rows in date order decide before the currency", () => {
  assert.equal(detectDateOrder(["05-03-2024", "06-03-2024", "11-03-2024"], "USD"), "dmy");
  assert.equal(detectDateOrder(["03/05/2024", "03/06/2024", "03/11/2024"], "INR"), "mdy");
  assert.equal(detectDateOrder(["05-03-2024"], "USD", { bankName: "Wise" }), "dmy");
});

async function xlsxRoundTrip() {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Statement");
  ws.addRow(["Kotak Mahindra Bank"]);
  ws.addRow(["Account No", "XXXX1234"]);
  ws.addRow([]);
  ws.addRow(["Sl. No.", "Transaction Date", "Value Date", "Description", "Chq / Ref No.", "Amount", "Dr / Cr", "Balance", "Dr / Cr"]);
  ws.addRow([1, new Date(Date.UTC(2024, 3, 2)), new Date(Date.UTC(2024, 3, 2)), "UPI/RAJ TEXTILES/412345678901/Payment", "UPI-412345678901", 1500, "DR", 8500, "CR"]);
  ws.addRow([2, new Date(Date.UTC(2024, 3, 5)), new Date(Date.UTC(2024, 3, 5)), "NEFT ACME LLC INV 77", "", { formula: "1000*2", result: 2000 }, "CR", 10500, "CR"]);
  const buf = new Uint8Array(await wb.xlsx.writeBuffer());
  const rows = await readXlsx(buf);
  const h = detectHeader(rows);
  assert.ok(h);
  const r = extractRows(rows, h.headerIndex, h.map, { currency: "INR" });
  const rec = reconcileBalances(r.txns);
  assert.deepEqual(rec.txns.map((t) => [t.txnDate, fromMinor(t.amount)]), [["2024-04-02", "-1500.00"], ["2024-04-05", "2000.00"]]);
  assert.deepEqual(rec.mismatchRows, []);
}

xlsxRoundTrip()
  .then(() => { passed++; console.log("ok   XLSX (Kotak-style Amount + Dr/Cr, Date cells, formula)"); })
  .catch((e) => { console.error("FAIL XLSX\n", e); process.exitCode = 1; })
  .finally(() => console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`));
