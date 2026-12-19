import { NextResponse, type NextRequest } from "next/server";
import { requireOwner } from "@/lib/auth/session";
import { appUrl } from "@/lib/google/oauth";
import { audit } from "@/lib/audit";
import { getBoss, JOBS, enqueueSync } from "@/lib/queue";
import { finishZohoConnect, ZohoConnectError, ZOHO_STATE_COOKIE } from "@/lib/zoho/oauth";

function back(param: "connected" | "error", msg: string) {
  const u = new URL(param === "error" ? "/accounts/zoho" : "/accounts", appUrl());
  u.searchParams.set(param, msg);
  const res = NextResponse.redirect(u);
  res.cookies.delete({ name: ZOHO_STATE_COOKIE, path: "/api/zoho" });
  return res;
}

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const user = await requireOwner();
  let r;
  try {
    r = await finishZohoConnect(req.cookies.get(ZOHO_STATE_COOKIE)?.value, req.nextUrl.searchParams);
  } catch (err) {
    if (err instanceof ZohoConnectError) return back("error", err.message);
    console.error("[zoho] callback", (err as Error).message);
    return back("error", "Zoho sign-in failed. Try again in a minute.");
  }
  await audit(r.reconnect ? "account.reconnected" : "account.connected", { userId: user.id, target: r.account.email, details: { provider: "zoho_mcp" } });
  if (r.account.backfillDoneAt) {
    await enqueueSync(r.account.id, "reconnect");
  } else {
    const boss = await getBoss();
    await boss.send(JOBS.backfill, { accountId: r.account.id, reason: "connect" }, { singletonKey: r.account.id, retryLimit: 2 });
  }
  return back("connected", r.account.email);
}
