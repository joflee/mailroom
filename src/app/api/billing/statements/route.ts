import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { saveFile } from "@/lib/files";
import { getBoss, JOBS, type BillingStatementJob } from "@/lib/queue";
import { MAX_STATEMENT_BYTES, STATEMENT_EXT, getStatement, listStatements, parseStatement } from "@/lib/billing/statements";

// parseNow=1 reads PDFs with the AI in chunks while the request waits
export const maxDuration = 300;

/** GET ?bankAccountId=&companyId= — uploaded statements, newest first. */
export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const sp = new URL(req.url).searchParams;
  const bankAccountId = sp.get("bankAccountId");
  const companyId = sp.get("companyId");
  if ((bankAccountId && !isUuid(bankAccountId)) || (companyId && !isUuid(companyId))) return jsonError("Not found", 404);
  return NextResponse.json({ statements: await listStatements({ bankAccountId: bankAccountId ?? undefined, companyId: companyId ?? undefined }) });
}

/**
 * POST multipart { bankAccountId, file, parseNow? } — stores the file and queues parsing.
 * parseNow=1 parses in the request instead (for when the worker isn't running) and returns the result.
 */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const form = await req.formData().catch(() => null);
  if (!form) return jsonError("Send the statement as a file upload");
  const file = form.get("file");
  const bankAccountId = String(form.get("bankAccountId") ?? "");
  const parseNow = ["1", "true"].includes(String(form.get("parseNow") ?? new URL(req.url).searchParams.get("parseNow") ?? ""));
  if (!isUuid(bankAccountId)) return jsonError("Pick a bank account");
  const [account] = await db.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).where(eq(schema.bankAccounts.id, bankAccountId));
  if (!account) return jsonError("Bank account not found", 404);
  if (!(file instanceof File) || file.size === 0) return jsonError("Choose a statement file");
  if (file.size > MAX_STATEMENT_BYTES) return jsonError("Keep statement files under 15 MB", 413);
  if (!STATEMENT_EXT.test(file.name)) return jsonError("Upload the statement as CSV, Excel (.xlsx) or PDF");

  const data = Buffer.from(await file.arrayBuffer());
  const rel = await saveFile("billing", file.name, data);
  const [s] = await db
    .insert(schema.bankStatements)
    .values({ bankAccountId, filename: file.name.slice(-200), mime: file.type || null, size: file.size, path: rel, uploadedByUserId: user.id })
    .returning({ id: schema.bankStatements.id });
  await audit("billing.statement.uploaded", { userId: user.id, target: s.id, details: { bankAccountId, filename: file.name, size: file.size } });

  if (parseNow) {
    try {
      const result = await parseStatement(s.id);
      return NextResponse.json({ ok: true, id: s.id, ...result, statement: await getStatement(s.id) });
    } catch {
      return NextResponse.json({ ok: false, id: s.id, statement: await getStatement(s.id) }, { status: 500 });
    }
  }
  await (await getBoss()).send(JOBS.billingStatement, { statementId: s.id } satisfies BillingStatementJob, { retryLimit: 2, retryDelay: 60 });
  return NextResponse.json({ ok: true, id: s.id, queued: true });
}
