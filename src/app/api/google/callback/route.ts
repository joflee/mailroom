import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { oauthClient, appUrl } from "@/lib/google/oauth";
import { encrypt } from "@/lib/crypto";
import { audit } from "@/lib/audit";
import { getBoss, JOBS } from "@/lib/queue";

function back(msg: string, ok = false) {
  const u = new URL("/accounts", appUrl());
  u.searchParams.set(ok ? "connected" : "error", msg);
  const res = NextResponse.redirect(u);
  res.cookies.delete({ name: "em_oauth_state", path: "/api/google" });
  return res;
}

export async function GET(req: NextRequest) {
  const user = await requireOwner();
  const p = req.nextUrl.searchParams;
  if (p.get("error")) return back(`Google said: ${p.get("error")}`);

  const state = p.get("state") ?? "";
  const expected = req.cookies.get("em_oauth_state")?.value ?? "";
  if (!state || state.length !== expected.length || !timingSafeEqual(Buffer.from(state), Buffer.from(expected))) {
    return back("Login state mismatch, please try again");
  }
  const code = p.get("code");
  if (!code) return back("No code from Google");

  const client = oauthClient();
  const { tokens } = await client.getToken(code);
  if (!tokens.id_token) return back("Google did not return an id token");
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: process.env.GOOGLE_CLIENT_ID });
  const claims = ticket.getPayload();
  const email = claims?.email?.toLowerCase();
  if (!email || !claims?.email_verified) return back("Google account e-mail is not verified");
  if (!tokens.refresh_token) {
    return back("Google did not give offline access. Remove the app at myaccount.google.com/permissions and connect again.");
  }
  const granted = (tokens.scope ?? "").split(" ");
  if (!granted.includes("https://www.googleapis.com/auth/gmail.modify")) {
    return back("Gmail permission was not granted. Tick the Gmail checkbox on Google's consent screen.");
  }

  const [account] = await db
    .insert(schema.accounts)
    .values({ email, displayName: claims.name ?? null, refreshTokenEnc: encrypt(tokens.refresh_token), isPersonal: email.endsWith("@gmail.com") })
    .onConflictDoUpdate({
      target: schema.accounts.email,
      set: { refreshTokenEnc: encrypt(tokens.refresh_token), status: "ok", lastError: null, displayName: claims.name ?? null },
    })
    .returning();

  await audit("account.connected", { userId: user.id, target: email });
  const boss = await getBoss();
  await boss.send(JOBS.backfill, { accountId: account.id, reason: "connect" }, { singletonKey: account.id, retryLimit: 2 });
  return back(email, true);
}
