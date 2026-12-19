import { NUDGE_NOTE } from "@/lib/nudge";
import { getMessageForViewer } from "@/lib/inbox";
import { messagePlainText } from "@/lib/ai/classify";
import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { ChevronLeft, AtSign } from "lucide-react";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth/session";
import { visibleAccounts } from "@/lib/access";
import { aiEnabled, getMailPrefs } from "@/lib/settings";
import { hasBrand } from "@/lib/brand";
import { EmptyState } from "@/components/EmptyState";
import { ComposeForm } from "@/components/compose/ComposeForm";

export default async function ComposePage({ searchParams }: PageProps<"/compose">) {
  const user = await requireUser();
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);

  const accts = await db
    .select({ a: schema.accounts, c: schema.companies })
    .from(schema.accounts)
    .leftJoin(schema.companies, eq(schema.companies.id, schema.accounts.companyId))
    .where(and(visibleAccounts(user), eq(schema.accounts.status, "ok")))
    .orderBy(schema.accounts.sortOrder, schema.accounts.email);
  const quick = await db.select({ id: schema.quickFiles.id, label: schema.quickFiles.label, size: schema.quickFiles.size, companyId: schema.quickFiles.companyId }).from(schema.quickFiles);

  // reopening a saved / scheduled new-mail draft
  const draftId = one("draft");
  let initial = null;
  if (draftId && /^[0-9a-f-]{36}$/i.test(draftId)) {
    const [d] = await db.select().from(schema.drafts).where(and(eq(schema.drafts.id, draftId), eq(schema.drafts.createdByUserId, user.id)));
    if (d && !d.messageId && d.accountId && (d.status === "draft" || d.status === "scheduled")) {
      const atts = await db
        .select({ id: schema.draftAttachments.id, filename: schema.draftAttachments.filename, size: schema.draftAttachments.size, source: schema.draftAttachments.source })
        .from(schema.draftAttachments)
        .where(eq(schema.draftAttachments.draftId, d.id));
      initial = {
        id: d.id,
        accountId: d.accountId,
        to: d.toAddr ?? "",
        cc: d.ccAddr ?? "",
        bcc: d.bccAddr ?? "",
        subject: d.subject ?? "",
        text: d.draftText ?? "",
        status: d.status,
        scheduledAt: d.scheduledAt?.toISOString() ?? null,
        attachments: atts,
        html: d.bodyHtml,
      };
    }
  }

  // which companies this person has a signature card for
  const sigCompanies = new Set((await db.select({ c: schema.signatures.companyId }).from(schema.signatures).where(eq(schema.signatures.userId, user.id))).map((r) => r.c));
  const accounts = accts.map(({ a, c }) => ({
    id: a.id,
    label: a.nickname || a.email,
    email: a.email,
    companyId: a.companyId,
    companyName: c?.name ?? null,
    brand: !!c && c.kind === "business" && hasBrand(c.brand),
    signature: !!a.companyId && sigCompanies.has(a.companyId),
  }));
  // Forward: quote the original (only mail this person may see), same inbox, same attachments
  let fwd: { accountId: string; subject: string; text: string; files: { id: string; label: string; size: number }[] } | null = null;
  const fwdId = one("forward");
  if (!initial && fwdId && /^[0-9a-f-]{36}$/i.test(fwdId)) {
    const data = await getMessageForViewer(user, fwdId);
    if (data) {
      const { m, files } = data;
      const when = m.receivedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
      fwd = {
        accountId: data.account.id,
        subject: /^fwd?:/i.test(m.subject ?? "") ? (m.subject ?? "") : `Fwd: ${m.subject ?? ""}`,
        text: `\n\n---------- Forwarded message ----------\nFrom: ${m.fromName ? `${m.fromName} <${m.fromEmail}>` : m.fromEmail}\nDate: ${when}\nSubject: ${m.subject ?? ""}\nTo: ${m.to || data.account.email}\n\n${messagePlainText(m)}`,
        files: files.map((f) => ({ id: f.id, label: f.filename, size: f.size ?? 0 })),
      };
    }
  }
  const prefs = await getMailPrefs();
  const fromParam = fwd?.accountId ?? one("from") ?? prefs.defaultFrom ?? undefined;
  const defaultAccountId =
    (fromParam && accounts.find((a) => a.id === fromParam)?.id) ?? accts.find(({ c }) => c?.kind === "business")?.a.id ?? accounts[0]?.id ?? "";

  return (
    <div className="mx-auto max-w-3xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-3.5">
      <div className="mb-3 flex items-center gap-2 md:pr-14">
        <Link href="/" className="icon-btn -ml-2" aria-label="Back to inbox">
          <ChevronLeft className="size-5" />
        </Link>
        <h1 className="text-[1.375rem] leading-tight font-bold tracking-tight md:text-[1.25rem]">{fwd ? "Forward" : "New message"}</h1>
      </div>
      {accounts.length === 0 ? (
        <div className="card">
          <EmptyState icon={AtSign} title="No inbox to send from">
            <Link href="/accounts" className="font-medium text-accent">Connect an inbox</Link> first.
          </EmptyState>
        </div>
      ) : (
        <ComposeForm accounts={accounts} quickFiles={quick} defaultAccountId={defaultAccountId} prefillTo={one("to") ?? ""} prefillSubject={fwd?.subject ?? one("subject")?.slice(0, 300) ?? ""} prefillText={fwd?.text ?? ""} forwardFiles={fwd?.files ?? []} prefillNote={one("nudge") ? NUDGE_NOTE : ""} aiEnabled={await aiEnabled()} initial={initial} undoSeconds={prefs.undoSeconds} />
      )}
    </div>
  );
}
