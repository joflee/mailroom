import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { FolderError, createFolder, deleteFolder, reloadFolders, renameFolder } from "@/lib/imap/folders";

type Body = { action?: string; accountId?: unknown; path?: unknown; name?: unknown };

/** POST { action: create|rename|delete|reload, accountId, path?, name? } — the owner's folders on an IMAP inbox. */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Only the owner can change folders", 403);
  const b = (await req.json().catch(() => ({}))) as Body;
  if (!isUuid(b.accountId)) return jsonError("Pick an inbox");
  const path = typeof b.path === "string" ? b.path.slice(0, 300) : "";
  const name = typeof b.name === "string" ? b.name.slice(0, 200) : "";
  try {
    switch (b.action) {
      case "create":
        return NextResponse.json({ ok: true, ...(await createFolder(user, b.accountId, name)) });
      case "rename":
        if (!path) return jsonError("Pick a folder");
        return NextResponse.json({ ok: true, ...(await renameFolder(user, b.accountId, path, name)) });
      case "delete":
        if (!path) return jsonError("Pick a folder");
        return NextResponse.json(await deleteFolder(user, b.accountId, path));
      case "reload":
        return NextResponse.json({ ok: true, folders: await reloadFolders(user, b.accountId) });
      default:
        return jsonError("Unknown action");
    }
  } catch (e) {
    if (e instanceof FolderError) return jsonError(e.message);
    console.error("[folders]", (e as Error)?.message ?? e);
    return jsonError("The mail server refused that. Try again.", 502);
  }
}
