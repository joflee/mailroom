import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { binCount, emptyBin, type Bin } from "@/lib/emptyBin";

/**
 * POST { action: "count" | "empty", accountId, bin: "trash" | "spam" } — Clean up → Empty Trash / Spam.
 * Owner only, IMAP inboxes only. "empty" permanently deletes on the mail server; it cannot be undone.
 */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Only the owner can empty Trash or Spam.", 403);
  const body = (await req.json().catch(() => ({}))) as { action?: string; accountId?: string; bin?: string };
  if (!isUuid(body.accountId)) return jsonError("Not found", 404);
  if (body.bin !== "trash" && body.bin !== "spam") return jsonError("Pick Trash or Spam");
  const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, body.accountId!));
  if (!account) return jsonError("Not found", 404);
  if (account.provider !== "imap") return jsonError("Only IMAP inboxes can be emptied here. Gmail empties its Trash after 30 days by itself.");
  const bin = body.bin as Bin;
  try {
    if (body.action === "count") return NextResponse.json({ ok: true, count: await binCount(account, bin) });
    if (body.action === "empty") {
      const r = await emptyBin(account, bin);
      await audit(`mailbox.empty_${bin}`, { userId: user.id, target: account.email, details: r });
      return NextResponse.json({ ok: true, ...r });
    }
  } catch (err) {
    return jsonError(`The mail server said: ${String((err as Error)?.message ?? err).slice(0, 160)}`, 502);
  }
  return jsonError("Unknown action");
}
