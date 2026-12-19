import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { getBoss, JOBS, type BillingStatementJob } from "@/lib/queue";
import { deleteStatement, getStatement, parseStatement } from "@/lib/billing/statements";

export const maxDuration = 300;

/** GET — one statement (the UI polls this while it's parsing). */
export async function GET(req: Request, ctx: RouteContext<"/api/billing/statements/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  const s = isUuid(id) ? await getStatement(id) : null;
  if (!s) return jsonError("Not found", 404);
  return NextResponse.json({ statement: s });
}

/**
 * POST { action: "reparse", parseNow? } — try a failed (or stuck) statement again, e.g. after adding the AI key.
 * Parsed statements aren't re-read: delete and upload again instead, so confirmed matches are never lost silently.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/billing/statements/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  const s = isUuid(id) ? await getStatement(id) : null;
  if (!s) return jsonError("Not found", 404);
  const b = (await req.json().catch(() => ({}))) as { action?: string; parseNow?: boolean };
  if (b.action !== "reparse") return jsonError("Unknown action");
  if (s.status === "parsed") return jsonError("This statement is already read. Delete it and upload it again to re-read it.");
  if (b.parseNow) {
    try {
      const result = await parseStatement(id);
      return NextResponse.json({ ok: true, ...result, statement: await getStatement(id) });
    } catch {
      return NextResponse.json({ ok: false, statement: await getStatement(id) }, { status: 500 });
    }
  }
  await (await getBoss()).send(JOBS.billingStatement, { statementId: id } satisfies BillingStatementJob, { retryLimit: 2, retryDelay: 60 });
  return NextResponse.json({ ok: true, queued: true });
}

/** DELETE — removes the statement and the transactions it imported (their invoice matches too). */
export async function DELETE(req: Request, ctx: RouteContext<"/api/billing/statements/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  if (!isUuid(id) || !(await getStatement(id))) return jsonError("Not found", 404);
  const r = await deleteStatement(id);
  await audit("billing.statement.deleted", { userId: user.id, target: id, details: r });
  return NextResponse.json({ ok: true, ...r });
}
