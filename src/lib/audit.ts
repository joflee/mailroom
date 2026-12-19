import { db, schema } from "@/db";

export async function audit(action: string, opts: { userId?: string | null; target?: string; details?: unknown } = {}) {
  await db.insert(schema.auditLog).values({
    action,
    userId: opts.userId || null,
    target: opts.target,
    details: (opts.details ?? null) as never,
  });
}
