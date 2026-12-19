import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth/session";
import { appUrl } from "@/lib/google/oauth";
import { PageHeader } from "@/components/PageHeader";
import { AgentsPanel } from "@/components/agents/AgentsPanel";

export default async function AgentsPage() {
  const user = await requireUser();
  const tokens = await db
    .select({ id: schema.mcpTokens.id, agent: schema.mcpTokens.agent, scope: schema.mcpTokens.scope, prefix: schema.mcpTokens.prefix, lastUsedAt: schema.mcpTokens.lastUsedAt, createdAt: schema.mcpTokens.createdAt })
    .from(schema.mcpTokens)
    .where(and(eq(schema.mcpTokens.userId, user.id), isNull(schema.mcpTokens.revokedAt)))
    .orderBy(desc(schema.mcpTokens.createdAt));
  const mcpUrl = `${appUrl()}/api/mcp`;
  const local = /localhost|127\.0\.0\.1/.test(mcpUrl);

  return (
    <div className="max-w-3xl">
      <PageHeader title="Connect your agents" subtitle="Let Claude, Cursor, Codex or any MCP app read your mail, write drafts and — if you allow — send replies or run the whole app (clean-up, contacts, companies, billing, settings)." />
      {local && (
        <p className="mb-4 rounded-xl bg-warn-bg px-3 py-2 text-[0.8125rem] text-warn-fg">
          Right now the app runs only on this computer, so only AI apps on this computer can connect. Once it is live, they can connect from anywhere at https://mail.example.com/api/mcp.
        </p>
      )}
      <AgentsPanel
        isOwner={user.role === "owner"}
        mcpUrl={mcpUrl}
        tokens={tokens.map((t) => ({ ...t, lastUsedAt: t.lastUsedAt?.toISOString() ?? null, createdAt: t.createdAt.toISOString() }))}
      />
      <p className="mt-6 text-xs text-faint">
        Every agent action is written to the audit log. Hard rules (like never sharing passwords or server access by e-mail) and [placeholders] are checked before anything is sent, even by an agent.
      </p>
    </div>
  );
}
