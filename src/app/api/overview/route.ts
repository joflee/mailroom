import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { getOverview } from "@/lib/ai/overview";

/** GET ?thread=<id> | ?contact=<email>  — cached overview only. POST same query — build / refresh it with the AI. */
async function handle(req: Request, build: boolean) {
  const user = await requireUser();
  const u = new URL(req.url);
  const thread = u.searchParams.get("thread");
  const contact = u.searchParams.get("contact");
  let r;
  try {
    if (thread && /^[0-9a-f-]{36}$/i.test(thread)) r = await getOverview(user, "thread", thread, build);
    else if (contact && /^[^\s@<>]+@[^\s@<>]+$/.test(contact) && contact.length < 200) r = await getOverview(user, "contact", contact, build);
    else return NextResponse.json({ error: "bad request" }, { status: 400 });
  } catch (err) {
    console.error("[overview]", (err as Error).message);
    return NextResponse.json({ error: "The AI could not make an overview right now. Try again." }, { status: 502 });
  }
  if (r.status === "not_found") return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(r);
}

export const GET = (req: Request) => handle(req, false);
export const POST = (req: Request) => handle(req, true);
