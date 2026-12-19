import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { can, UNTRUSTED, type Ctx } from "./tools/shared";
import { registerMail } from "./tools/mail";
import { registerDrafts } from "./tools/drafts";
import { registerWork } from "./tools/work";
import { registerCleanup } from "./tools/cleanup";
import { registerAdmin } from "./tools/admin";
import { registerBilling } from "./tools/billing";

/**
 * One MCP server per request. Which tools are listed depends on the token's scope and the user's role:
 * read < draft < send < manage (send and manage: owner only). See the coverage table in src/lib/mcp/README.md.
 */
export function buildMcpServer(ctx: Ctx) {
  const owner = ctx.user.role === "owner";
  const server = new McpServer(
    { name: "mailroom", version: "2.0.0" },
    {
      instructions: [
        "the owner's unified business inbox (an IT services and product company: custom apps, websites, own products), with tasks, follow-ups, contacts, companies" + (owner ? ", billing (invoices ↔ bank payments) and settings." : "."),
        "Use list_inbox or search_mail to find mail, get_thread to read it, inbox_overview / list_pending for a quick picture.",
        can(ctx, "draft") ? "draft_reply / compose_mail write drafts in the app for the owner to review; tasks, follow-ups, labels, pin and snooze can be changed." : "This token is read-only.",
        can(ctx, "send") ? "send_reply sends from the same account in the same thread. Only send when the owner clearly asked for this exact reply; prefer draft_reply when unsure." : "",
        can(ctx, "manage")
          ? "This token has full control: new mail (send_draft), deleting and clean-up, contacts, companies, inboxes, billing and settings. Tools marked destructive can't be undone or reach people outside: do them only when the owner asked for exactly that, and use the preview / confirm step where a tool has one."
          : "",
        UNTRUSTED,
      ]
        .filter(Boolean)
        .join("\n"),
    },
  );
  const r = { server, ctx };
  registerMail(r);
  registerDrafts(r);
  registerWork(r);
  registerCleanup(r);
  registerAdmin(r);
  registerBilling(r);
  return server;
}
