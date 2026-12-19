import { NextResponse } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { visibleAccounts } from "@/lib/access";
import { FolderError, moveTargets, moveThreads } from "@/lib/imap/folders";

/** POST { ids: threadIds, folder: "INBOX" | folder path } — moves conversations of one IMAP inbox to another folder on the server. */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const body = (await req.json().catch(() => ({}))) as { ids?: unknown; folder?: unknown };
  const ids = Array.isArray(body.ids) ? body.ids.filter(isUuid).slice(0, 500) : [];
  if (!ids.length) return jsonError("Pick at least one conversation");
  if (typeof body.folder !== "string" || !body.folder || body.folder.length > 300) return jsonError("Pick a folder");
  const accs = await db
    .selectDistinct({ id: schema.threads.accountId })
    .from(schema.threads)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.threads.accountId))
    .where(and(inArray(schema.threads.id, ids), visibleAccounts(user)));
  if (!accs.length) return jsonError("Not found", 404);
  if (accs.length > 1) return jsonError("Pick conversations from one inbox: folders belong to an inbox");
  try {
    const res = await moveThreads(user, accs[0].id, ids, body.folder);
    return NextResponse.json({ ok: true, ...res });
  } catch (e) {
    if (e instanceof FolderError) return jsonError(e.message);
    console.error("[move]", (e as Error)?.message ?? e);
    return jsonError("The mail server didn't accept the move. Try again.", 502);
  }
}

/** GET ?ids=… — the folders the ticked conversations can move to (empty when they span inboxes or aren't IMAP). */
export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const ids = (new URL(req.url).searchParams.get("ids") ?? "").split(",").filter(isUuid).slice(0, 500);
  if (!ids.length) return jsonError("Pick at least one conversation");
  const accs = await db
    .selectDistinct({ provider: schema.accounts.provider, folders: schema.accounts.folders })
    .from(schema.threads)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.threads.accountId))
    .where(and(inArray(schema.threads.id, ids), visibleAccounts(user)));
  if (accs.length > 1) return jsonError("These conversations are in different inboxes. Pick ones from one inbox to move them.");
  return NextResponse.json({ targets: accs.length ? moveTargets(accs[0]) : [] });
}
