"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth/session";
import { createMcpToken, MCP_SCOPES, ownerOnlyScope, type McpScope } from "@/lib/mcp/tokens";
import { audit } from "@/lib/audit";

export type TokenState = { token?: string; agent?: string; error?: string } | undefined;

export async function createAgentToken(_: TokenState, form: FormData): Promise<TokenState> {
  const user = await requireUser();
  const agent = String(form.get("agent") ?? "").slice(0, 40);
  const scope = String(form.get("scope") ?? "draft") as McpScope;
  if (!agent) return { error: "Pick an agent" };
  if (!MCP_SCOPES.includes(scope)) return { error: "Pick what it may do" };
  if (ownerOnlyScope(scope) && user.role !== "owner") return { error: "Only the owner can allow sending or full control" };
  const token = await createMcpToken({ userId: user.id, name: `${agent} (${scope})`, agent, scope });
  await audit("mcp.token_created", { userId: user.id, details: { agent, scope } });
  revalidatePath("/agents");
  return { token, agent };
}

export async function revokeAgentToken(form: FormData) {
  const user = await requireUser();
  const id = String(form.get("id"));
  await db.update(schema.mcpTokens).set({ revokedAt: new Date() }).where(and(eq(schema.mcpTokens.id, id), eq(schema.mcpTokens.userId, user.id)));
  await audit("mcp.token_revoked", { userId: user.id, target: id });
  revalidatePath("/agents");
}
