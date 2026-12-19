import { NextResponse } from "next/server";
import { db, schema } from "@/db";
import { apiUser } from "@/lib/api";
import { listContacts, type ContactSort } from "@/lib/contacts";

const cell = (v: unknown) => {
  const s = v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  // spreadsheet formula injection guard + CSV quoting
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** CSV of the contact list (same filters as the page) — opens in Excel / Google Sheets. */
export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const u = new URL(req.url);
  const rows = await listContacts(user, {
    companyId: /^[0-9a-f-]{36}$/i.test(u.searchParams.get("company") ?? "") ? u.searchParams.get("company")! : undefined,
    kind: u.searchParams.get("kind") ?? undefined,
    q: u.searchParams.get("q") ?? undefined,
    sort: (u.searchParams.get("sort") as ContactSort) ?? "recent",
  });
  const companies = new Map((await db.select({ id: schema.companies.id, name: schema.companies.name }).from(schema.companies)).map((c) => [c.id, c.name]));
  const head = ["Name", "Email", "Phone", "Location", "Type", "Companies", "What we did", "Notes", "Mails from them", "Mails from us", "First mail", "Last mail"];
  const lines = rows.map((c) =>
    [c.name, c.email, c.phone, c.location, c.kind, c.companyIds.map((i) => companies.get(i)).filter(Boolean).join(" / "), c.aiNote, c.notes, c.mailCount, c.sentCount, c.firstAt, c.lastAt].map(cell).join(","),
  );
  const csv = "﻿" + [head.map(cell).join(","), ...lines].join("\r\n");
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"` } });
}
