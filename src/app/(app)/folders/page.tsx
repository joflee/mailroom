import Link from "next/link";
import { and, eq, sql } from "drizzle-orm";
import { FolderTree } from "lucide-react";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { FolderManager } from "@/components/folders/FolderManager";
import { editable } from "@/lib/imap/folders";

/** Settings › Folders — the folders of each IMAP inbox: add, rename, delete (on the mail server too). */
export default async function FoldersPage({ searchParams }: PageProps<"/folders">) {
  await requireOwner();
  const sp = await searchParams;
  const inboxes = await db
    .select({ id: schema.accounts.id, email: schema.accounts.email, nickname: schema.accounts.nickname, folders: schema.accounts.folders, status: schema.accounts.status })
    .from(schema.accounts)
    .where(eq(schema.accounts.provider, "imap"))
    .orderBy(schema.accounts.sortOrder, schema.accounts.email);
  const picked = inboxes.find((a) => a.id === sp.account) ?? inboxes[0];
  const counts = picked
    ? new Map(
        (
          await db
            .select({ folder: schema.messages.folder, n: sql<number>`count(*)::int` })
            .from(schema.messages)
            .where(and(eq(schema.messages.accountId, picked.id), sql`not (${schema.messages.labels} && array['DELETED']::text[])`))
            .groupBy(schema.messages.folder)
        ).map((r) => [r.folder ?? "INBOX", r.n]),
      )
    : new Map<string, number>();

  return (
    <div className="max-w-3xl">
      <PageHeader title="Folders" subtitle="Add, rename or delete folders of your inboxes. Changes happen on the mail server too, so other mail apps see them." />
      {!picked ? (
        <EmptyState icon={FolderTree} title="No IMAP inboxes">Folders can be managed for IMAP inboxes (Hostinger, cPanel, Zoho over IMAP…). Gmail uses labels.</EmptyState>
      ) : (
        <>
          {inboxes.length > 1 && (
            <nav aria-label="Inbox" className="mb-4 flex flex-wrap gap-1.5">
              {inboxes.map((a) => (
                <Link
                  key={a.id}
                  href={`/folders?account=${a.id}`}
                  aria-current={a.id === picked.id ? "page" : undefined}
                  className={`flex min-h-8 items-center rounded-full border px-3 text-[0.8125rem] transition ${a.id === picked.id ? "border-accent bg-accent-soft font-medium text-accent" : "border-line text-muted hover:bg-surface-2 hover:text-fg"}`}
                >
                  {a.nickname || a.email}
                </Link>
              ))}
            </nav>
          )}
          <FolderManager
            key={picked.id}
            accountId={picked.id}
            inbox={picked.nickname || picked.email}
            needsPassword={picked.status !== "ok"}
            folders={[
              { id: "INBOX", name: "Inbox", type: "inbox", editable: false, count: counts.get("INBOX") ?? 0 },
              ...(picked.folders ?? []).map((f) => ({ id: f.id, name: f.name, type: f.type, editable: editable(f), count: counts.get(f.id) ?? 0 })),
            ]}
          />
        </>
      )}
    </div>
  );
}
