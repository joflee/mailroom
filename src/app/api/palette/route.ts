import { NextResponse } from "next/server";
import { apiUser } from "@/lib/api";
import { listInbox } from "@/lib/inbox";
import { listContacts } from "@/lib/contacts";
import { searchTasks } from "@/lib/tasks";

/** ⌘K quick results (plain word match, no AI, fast): mail, contacts, open tasks. */
export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 100);
  if (q.length < 2) return NextResponse.json({ mails: [], contacts: [], tasks: [] });
  const [mails, contacts, tasks] = await Promise.all([
    listInbox(user, { view: "all", q, limit: 7 }),
    listContacts(user, { q, sort: "recent" }).then((r) => r.slice(0, 4)),
    searchTasks(user, q, 4),
  ]);
  return NextResponse.json(
    {
      mails: mails.map((m) => ({ id: m.id, subject: m.subject, from: m.fromName || m.fromEmail, at: m.receivedAt, where: m.isPersonal ? "Personal" : m.companyName, summary: m.summary })),
      contacts: contacts.map((c) => ({ email: c.email, name: c.name, location: c.location })),
      tasks,
    },
    { headers: { "cache-control": "private, no-store" } },
  );
}
