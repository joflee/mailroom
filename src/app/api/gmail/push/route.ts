import { NextResponse, type NextRequest } from "next/server";
import { OAuth2Client } from "google-auth-library";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { enqueueSync } from "@/lib/queue";

const verifier = new OAuth2Client();

/**
 * Pub/Sub push endpoint. Google signs each push with an OIDC JWT
 * (audience = PUBSUB_PUSH_AUDIENCE). We verify it, then only enqueue a sync —
 * the payload itself is never trusted beyond the e-mail address.
 */
export async function POST(req: NextRequest) {
  const audience = process.env.PUBSUB_PUSH_AUDIENCE;
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!audience || !token) return new NextResponse("unauthorized", { status: 401 });

  try {
    const ticket = await verifier.verifyIdToken({ idToken: token, audience });
    const claims = ticket.getPayload();
    const expectedSa = process.env.PUBSUB_PUSH_SERVICE_ACCOUNT;
    // in production only our own Pub/Sub service account may wake the sync
    if (!expectedSa && process.env.NODE_ENV === "production") return new NextResponse("PUBSUB_PUSH_SERVICE_ACCOUNT not set", { status: 403 });
    if (!claims?.email_verified || (expectedSa && claims.email !== expectedSa)) {
      return new NextResponse("forbidden", { status: 403 });
    }
  } catch {
    return new NextResponse("unauthorized", { status: 401 });
  }

  let emailAddress: string | undefined;
  try {
    const body = (await req.json()) as { message?: { data?: string } };
    const decoded = JSON.parse(Buffer.from(body.message?.data ?? "", "base64").toString("utf8")) as { emailAddress?: string };
    emailAddress = decoded.emailAddress?.toLowerCase();
  } catch {
    return new NextResponse(null, { status: 204 }); // malformed: ack so Pub/Sub stops retrying
  }
  if (!emailAddress) return new NextResponse(null, { status: 204 });

  const [account] = await db
    .select({ id: schema.accounts.id })
    .from(schema.accounts)
    .where(eq(schema.accounts.email, emailAddress));
  if (account) await enqueueSync(account.id, "push");
  return new NextResponse(null, { status: 204 });
}
