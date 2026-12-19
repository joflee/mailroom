import Link from "next/link";
import { eq } from "drizzle-orm";
import { ChevronLeft, PlugZap, TriangleAlert } from "lucide-react";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { PageHeader } from "@/components/PageHeader";
import { Select } from "@/components/ui/Select";

export default async function ZohoPage({ searchParams }: PageProps<"/accounts/zoho">) {
  await requireOwner();
  const sp = await searchParams;
  const id = typeof sp.id === "string" && /^[0-9a-f-]{36}$/i.test(sp.id) ? sp.id : null;
  const error = typeof sp.error === "string" ? sp.error.slice(0, 400) : null;
  const [account] = id ? await db.select({ id: schema.accounts.id, email: schema.accounts.email, zoho: schema.accounts.zoho }).from(schema.accounts).where(eq(schema.accounts.id, id)) : [];
  const profiles = await db.select({ id: schema.companies.id, name: schema.companies.name, kind: schema.companies.kind }).from(schema.companies).orderBy(schema.companies.name);

  return (
    <div className="max-w-2xl">
      <Link href="/accounts" className="-ml-2 inline-flex min-h-10 items-center gap-1 rounded-xl px-2 text-sm text-muted hover:text-fg">
        <ChevronLeft className="size-4" /> Accounts
      </Link>
      <PageHeader
        title={account ? `Reconnect ${account.email}` : "Connect Zoho Mail"}
        subtitle="For Zoho Mail's free plan, which has no IMAP or SMTP. The app reads and sends through Zoho's own MCP server."
      />

      {error && (
        <p className="mb-4 flex items-start gap-2 rounded-2xl bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          {error}
        </p>
      )}

      <div className="card space-y-4 p-4 md:p-5">
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted">
          <li>
            Open <b>mcp.zoho.com</b> (mcp.zoho.in for India accounts) and create an MCP server.
          </li>
          <li>
            Under <b>Tools</b>, add <b>Zoho Mail</b> and switch on at least: List mails, Get mail original, Get account, Send mail,
            Mark mails as read / unread and Archive mails.
          </li>
          <li>
            Open <b>Connect</b>, copy the server URL and paste it below. You then sign in to Zoho once.
          </li>
        </ol>

        <form method="post" action="/api/zoho/connect" className="space-y-4">
          {account && <input type="hidden" name="id" value={account.id} />}
          <div>
            <label className="label" htmlFor="url">MCP server URL</label>
            <input
              id="url"
              name="url"
              type="url"
              required
              autoComplete="off"
              spellCheck={false}
              defaultValue={account?.zoho?.resource ?? ""}
              placeholder="https://your-server.zohomcp.in/mcp/…/message"
              className="input font-mono text-[0.8125rem]"
            />
          </div>
          {!account && (
            <div>
              <label className="label" htmlFor="companyId">Belongs to</label>
              <Select
                id="companyId"
                name="companyId"
                defaultValue=""
                options={[{ value: "", label: "— not set —" }, ...profiles.map((c) => ({ value: c.id, label: c.kind === "personal" ? `${c.name} (hidden from staff)` : c.name }))]}
              />
            </div>
          )}
          <button className="btn">
            <PlugZap className="size-4" /> {account ? "Sign in to Zoho again" : "Sign in to Zoho"}
          </button>
        </form>

        <p className="text-xs text-faint">
          New mail is checked every 2 minutes. Mail is fetched with plain tool calls, not AI. The sign-in is stored encrypted. Replies go out through
          Zoho, so they show in Zoho&apos;s Sent folder. Attachments can&apos;t be sent this way yet, because Zoho&apos;s MCP has no upload tool.
        </p>
      </div>
    </div>
  );
}
