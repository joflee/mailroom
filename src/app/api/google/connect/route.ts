import { NextResponse, type NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { requireOwner } from "@/lib/auth/session";
import { authUrl } from "@/lib/google/oauth";

export async function GET(req: NextRequest) {
  await requireOwner();
  const state = randomBytes(24).toString("base64url");
  const hint = req.nextUrl.searchParams.get("hint") ?? undefined;
  const res = NextResponse.redirect(authUrl(state, hint));
  res.cookies.set("em_oauth_state", state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/google",
    maxAge: 600,
  });
  return res;
}
