import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { appUrl } from "@/lib/google/oauth";
import { parseServerUrl } from "@/lib/zoho/mcp";
import { startZohoConnect, ZohoConnectError, ZOHO_STATE_COOKIE } from "@/lib/zoho/oauth";

const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

function backToForm(msg: string, accountId?: string) {
  const u = new URL("/accounts/zoho", appUrl());
  u.searchParams.set("error", msg);
  if (accountId) u.searchParams.set("id", accountId);
  return NextResponse.redirect(u, 303);
}

async function begin(opts: { server: string; accountId?: string; companyId?: string }) {
  let r;
  try {
    r = await startZohoConnect(opts);
  } catch (err) {
    if (err instanceof ZohoConnectError) return backToForm(err.message, opts.accountId);
    console.error("[zoho] connect", (err as Error).message);
    return backToForm("Could not start the Zoho sign-in. Try again in a minute.", opts.accountId);
  }
  const res = NextResponse.redirect(r.authorizeUrl, 303);
  res.cookies.set(ZOHO_STATE_COOKIE, r.cookie, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/zoho",
    maxAge: 600,
  });
  return res;
}

/** New inbox: the form posts the MCP server URL (kept out of the address bar and server logs). */
export async function POST(req: NextRequest) {
  await requireOwner();
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(appUrl()).host && new URL(origin).host !== req.nextUrl.host) {
    return new NextResponse("Bad origin", { status: 403 });
  }
  const form = await req.formData();
  const accountId = isUuid(form.get("id")) ? String(form.get("id")) : undefined;
  const companyId = isUuid(form.get("companyId")) ? String(form.get("companyId")) : undefined;
  const parsed = parseServerUrl(String(form.get("url") ?? ""));
  if (!parsed) return backToForm("That is not a Zoho MCP server URL. Copy it from mcp.zoho.com → your server → Connect (it looks like https://….zohomcp.in/mcp/…/message).", accountId);
  return begin({ server: parsed.server, accountId, companyId });
}

/** Reconnect an existing inbox with its saved server: /api/zoho/connect?id=<account id>. */
export async function GET(req: NextRequest) {
  await requireOwner();
  const id = req.nextUrl.searchParams.get("id");
  if (!isUuid(id)) return NextResponse.redirect(new URL("/accounts/zoho", appUrl()), 303);
  const [a] = await db.select({ id: schema.accounts.id, zoho: schema.accounts.zoho }).from(schema.accounts).where(eq(schema.accounts.id, id));
  if (!a?.zoho?.server) return backToForm("Paste the MCP server URL to connect this inbox.", id);
  return begin({ server: a.zoho.server, accountId: a.id });
}
