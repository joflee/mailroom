import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Ban, ChevronLeft, Folder as FolderIcon, Download, Forward, ImageOff, Image as ImageIcon, MessageCircle, Paperclip, Reply, ReplyAll, Sparkles } from "lucide-react";
import { findPhone, whatsappLink } from "@/lib/whatsapp";
import { messagePlainText } from "@/lib/ai/classify";
import { db, schema } from "@/db";
import { defaultRecipients } from "@/lib/google/send";
import { ReplyComposer } from "@/components/reply/ReplyComposer";
import { requireUser } from "@/lib/auth/session";
import { getMessageForViewer } from "@/lib/inbox";
import { filterQuery, parseFilters } from "@/lib/filters";
import { emailDocument, hasRemoteImages } from "@/lib/sanitize";
import { inlineOwnLogo } from "@/lib/ownCid";
import { EmailFrame } from "@/components/EmailFrame";
import { labelDot } from "@/components/labelColors";
import { hasBrand } from "@/lib/brand";
import { Avatar } from "@/components/Avatar";
import { SeenStatus } from "@/components/mail/SeenStatus";
import { receiptsForThreads } from "@/lib/receipts";
import { stripOwnPixels } from "@/lib/tracking";
import { AiOverview } from "@/components/mail/AiOverview";
import { MailPane } from "@/components/mail/MailPane";
import { SplitView } from "@/components/mail/SplitView";
import { MoveMenu } from "@/components/actions/MoveMenu";
import { moveTargets } from "@/lib/imap/folders";
import { KeepScroll } from "@/components/mail/KeepScroll";
import { SenderMailsPane, SendersPane, cleanupHref, cleanupMailQuery, parseCleanup } from "@/components/cleanup/CleanupPanes";
import { ThreadTasks } from "@/components/tasks/TaskBits";
import { invoicesForMessage } from "@/lib/billing/invoices";
import { AddToBilling } from "@/components/billing/AddToBilling";
import { MailInvoices } from "@/components/billing/MailInvoices";
import { tasksForThread } from "@/lib/tasks";
import { BlockSenderButton, DeleteAllButton, UnblockButton, UnsubscribeButton } from "@/components/actions/SenderTools";
import { canBlockDomain, ownDomains, ruleFor } from "@/lib/blocking";
import { getSignature } from "@/lib/signatures";
import { unsubscribeInfo } from "@/lib/unsubscribe";
import { DeleteButton, DoneButton, LabelMenu, MailMoreMenu, PinButton, SnoozeMenu } from "@/components/actions/ThreadActions";
import { MarkReadOnOpen, MarkUnreadButton } from "@/components/actions/ReadState";
import { listLabels } from "@/lib/inbox";
import { aiEnabled, getMailPrefs } from "@/lib/settings";
import { NUDGE_NOTE } from "@/lib/nudge";
import { CATEGORY_CLASS, CATEGORY_LABEL, PRIORITY_LABEL, TODAY_CLASS, URGENT_CLASS, avatarColors, formatFull, formatWhen, inPriority, isFuture, willBeSorted } from "@/components/labels";

function formatSize(n: number | null) {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export default async function MessagePage({ params, searchParams }: PageProps<"/m/[id]">) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const data = await getMessageForViewer(user, id);
  if (!data) notFound();

  const { m, account, company, c, thread, files } = data;
  const f = parseFilters(sp);
  // opened from Clean up: keep the senders + their mail beside it, and go back there
  const cl = sp.from === "cleanup" ? parseCleanup(user, sp) : null;
  const fromCleanup = cl && cl.pick ? cl : null;
  const keep = fromCleanup ? cleanupMailQuery(fromCleanup) : {};
  const listQs = filterQuery(f, keep);
  const back = fromCleanup ? cleanupHref(fromCleanup.by, fromCleanup.pick) : `/${filterQuery(f)}`;
  const allowImages = sp.images === "1";
  const nudge = sp.nudge === "1";
  // our own read-status image never belongs in the app (it would also offer "Show images" for nothing)
  const mailHtml = m.bodyHtml ? stripOwnPixels(m.bodyHtml) : null;
  const remote = mailHtml ? hasRemoteImages(mailHtml) : false;
  const shownHtml = mailHtml ? await inlineOwnLogo(mailHtml, company?.brand) : null;
  const mailbox = account.isPersonal ? "Personal" : company?.name ?? "No company";
  // the Zoho folder this mail is in (Inbox, Notification, Newsletter, Archive, own folders)
  const zohoFolder = m.folder ? (account.folders ?? []).find((x) => x.id === m.folder) : undefined;
  const imagesHref = `/m/${id}${filterQuery(f, { ...keep, images: allowImages ? undefined : "1" })}`;

  // Billing is owner-only: invoices made from this mail + the companies it can go to (started early, runs alongside the rest)
  const owner = user.role === "owner";
  const billingP = owner
    ? Promise.all([
        invoicesForMessage(m.id),
        db.select({ id: schema.companies.id, name: schema.companies.name }).from(schema.companies).where(eq(schema.companies.kind, "business")).orderBy(schema.companies.name),
      ])
    : Promise.resolve<[Awaited<ReturnType<typeof invoicesForMessage>>, { id: string; name: string }[]]>([[], []]);

  // reply composer data
  const threadIds = thread.map((t) => t.id);
  const [threadFiles, quickFiles, [openDraft], allLabels, [ts], threadLabelRows, [scheduledRow], aiOn, prefs, threadTasks, receipts] = await Promise.all([
    db.select({ id: schema.attachments.id, label: schema.attachments.filename, size: schema.attachments.size }).from(schema.attachments).where(inArray(schema.attachments.messageId, threadIds)),
    company
      ? db.select({ id: schema.quickFiles.id, label: schema.quickFiles.label, size: schema.quickFiles.size }).from(schema.quickFiles).where(eq(schema.quickFiles.companyId, company.id))
      : Promise.resolve([]),
    db
      .select()
      .from(schema.drafts)
      .where(and(eq(schema.drafts.messageId, id), eq(schema.drafts.status, "draft"), eq(schema.drafts.createdByUserId, user.id)))
      .orderBy(desc(schema.drafts.createdAt))
      .limit(1),
    listLabels(),
    db.select().from(schema.threadStatus).where(eq(schema.threadStatus.threadId, m.threadId)),
    db.select({ id: schema.labels.id, name: schema.labels.name, color: schema.labels.color }).from(schema.threadLabels).innerJoin(schema.labels, eq(schema.labels.id, schema.threadLabels.labelId)).where(eq(schema.threadLabels.threadId, m.threadId)),
    db
      .select({ id: schema.drafts.id, at: schema.drafts.scheduledAt, to: schema.drafts.toAddr })
      .from(schema.drafts)
      .where(and(eq(schema.drafts.messageId, id), eq(schema.drafts.status, "scheduled")))
      .limit(1),
    aiEnabled(),
    getMailPrefs(),
    tasksForThread(user, m.threadId),
    receiptsForThreads([m.threadId]),
  ]);
  const [mailInvoices, billingCompanies] = await billingP;
  // read status: of this mail when we sent it, else of our latest mail in the conversation (only while they haven't answered it)
  const receiptOf = new Map(receipts.map((r) => [r.messageId, r]));
  const headReceipt = m.isOutgoing ? receiptOf.get(m.id) : receipts[0] && !receipts[0].replied ? receipts[0] : undefined;
  const conversation = [...thread].reverse(); // latest mail first
  const scheduled = openDraft ? null : (scheduledRow ?? null);
  const draftAtts = openDraft
    ? await db
        .select({ id: schema.draftAttachments.id, filename: schema.draftAttachments.filename, size: schema.draftAttachments.size, source: schema.draftAttachments.source })
        .from(schema.draftAttachments)
        .where(eq(schema.draftAttachments.draftId, openDraft.id))
    : [];
  const phone = findPhone(messagePlainText(m));
  // newsletters / promotions: offer one-tap unsubscribe
  const unsub = !m.isOutgoing && m.fromEmail && (unsubscribeInfo(m) || c?.category === "promotion") ? m.fromEmail : null;
  // "Never show" (owner only): this sender, or their whole domain when that is safe
  const canBlock = user.role === "owner" && !m.isOutgoing && !!m.fromEmail;
  const senderHost = m.fromEmail?.toLowerCase().split("@")[1] ?? "";
  const blockDomain = canBlock && senderHost && canBlockDomain(senderHost, await ownDomains()) ? senderHost : null;
  const blockRule = m.blocked ? await ruleFor(m.fromEmail) : null;
  const hasSignature = !!(await getSignature(user.id, account.companyId));
  const recipients = defaultRecipients(m, account.email, false);
  const allRecipients = defaultRecipients(m, account.email, true);

  const detail = (
    <article className="pb-10">
      {/* top bar: back on mobile/tablet */}
      <div className="sticky top-0 z-20 flex items-center gap-1 border-b border-line bg-surface/90 px-2 pt-[env(safe-area-inset-top,0px)] backdrop-blur md:px-4 md:pt-3 md:pb-2 md:pr-16">
        <Link href={back} className="icon-btn lg:hidden" aria-label="Back to list" title="Back">
          <ChevronLeft className="size-6" />
        </Link>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-muted lg:pl-2">{mailbox}</span>
        <MarkReadOnOpen messageId={m.id} unread={!m.isRead} />
        <span hidden data-current-thread={m.threadId} data-back={back} />
        {/* phone: Delete stays, the rest goes in More (HIG toolbars.md); tablet and desktop: every action */}
        <span className="hidden md:contents">
          <MarkUnreadButton messageId={m.id} backHref={back} />
          <PinButton threadId={m.threadId} pinned={!!ts?.pinned} />
          <SnoozeMenu threadId={m.threadId} snoozedUntil={ts?.snoozedUntil ? ts.snoozedUntil.toISOString() : null} backHref={back} />
          <LabelMenu threadId={m.threadId} labels={allLabels} current={threadLabelRows} />
        </span>
        {inPriority({ priority: c?.priority ?? null, category: c?.category ?? null, status: data.status, isRead: m.isRead, receivedAt: m.receivedAt }) && (
          <DoneButton threadId={m.threadId} prev={data.status} backHref={back} className="btn-ghost gap-1.5 px-2.5" label />
        )}
        <MoveMenu threadId={m.threadId} targets={moveTargets(account)} current={m.folder ?? "INBOX"} backHref={back} />
        <DeleteButton threadId={m.threadId} backHref={back} />
        <span className="contents md:hidden">
          <MailMoreMenu
            threadId={m.threadId}
            messageId={m.id}
            pinned={!!ts?.pinned}
            snoozedUntil={ts?.snoozedUntil ? ts.snoozedUntil.toISOString() : null}
            labels={allLabels}
            current={threadLabelRows}
            backHref={back}
          />
        </span>
      </div>

      <div className="mx-auto max-w-4xl px-4 pt-4 md:px-8 md:pt-6">
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          {c ? (
            <>
              {c.priority === "urgent" && <span className={`chip ${URGENT_CLASS}`}>Urgent</span>}
              {c.priority === "today" && <span className={`chip ${TODAY_CLASS}`}>{PRIORITY_LABEL.today}</span>}
              {c.priority === "later" && <span className="chip bg-(--cat-quiet-bg) text-(--cat-quiet)">{PRIORITY_LABEL.later}</span>}
              <span className={`chip ${CATEGORY_CLASS[c.category]}`}>{CATEGORY_LABEL[c.category]}</span>
            </>
          ) : aiOn && !m.isOutgoing && !m.blocked && willBeSorted(m.receivedAt) ? (
            <span className="chip bg-(--cat-quiet-bg) text-(--cat-quiet)">Sorting…</span>
          ) : null}
          {threadLabelRows.map((l) => (
            <span key={l.id} className="chip border border-line text-muted">
              <span className="size-1.5 rounded-full" style={{ background: labelDot(l.color) }} />
              {l.name}
            </span>
          ))}
          {headReceipt && <SeenStatus r={headReceipt} prefix={m.isOutgoing ? "" : "Your reply: "} />}
          {ts?.snoozedUntil && isFuture(ts.snoozedUntil) && (
            <span className="chip bg-priority-bg text-priority-fg">Snoozed until {formatFull(ts.snoozedUntil)}</span>
          )}
          <span className="chip bg-(--cat-quiet-bg) text-muted">
            <span className="size-1.5 rounded-full" style={{ background: avatarColors(mailbox).fg }} />
            {mailbox}
          </span>
          {zohoFolder && (
            <Link href={`/?view=all&account=${account.id}&folder=${encodeURIComponent(zohoFolder.id)}`} className="chip border border-line text-muted hover:text-fg" title="Folder in Zoho Mail">
              <FolderIcon className="size-3" /> {zohoFolder.name}
            </Link>
          )}
        </div>

        <h1 className="text-[1.375rem] leading-snug font-bold tracking-tight md:text-[1.625rem]">{m.subject || "(no subject)"}</h1>

        {m.blocked && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-surface-2 px-4 py-2.5 text-sm text-muted" role="status">
            <Ban className="size-4 shrink-0" />
            <span className="flex-1">You blocked {blockRule?.scope === "domain" ? `everyone at ${blockRule.value}` : "this sender"}. Their mail stays out of every list.</span>
            {blockRule && user.role === "owner" && <UnblockButton ruleId={blockRule.id} label={`Blocked ${blockRule.value}`} />}
          </div>
        )}

        {c && (
          <div className="mt-4 flex gap-2.5 rounded-2xl bg-accent-soft px-4 py-3 text-[0.9375rem] leading-snug">
            <Sparkles className="mt-0.5 size-4 shrink-0 text-accent" />
            <p>{c.summaryOneLine}</p>
          </div>
        )}

        {threadTasks.length > 0 && <ThreadTasks tasks={threadTasks} messageId={m.id} />}

        <MailInvoices invoices={mailInvoices} />

        {/* long conversations: what happened so far + next step (auto from 4 mails on) */}
        {aiOn && thread.length >= 3 && <AiOverview key={m.threadId} thread={m.threadId} auto={thread.length >= 4} canReply title="Conversation so far" />}

        <div className="mt-5 flex items-center gap-3">
          {m.fromEmail && !m.isOutgoing ? (
            <Link href={`/contact?email=${encodeURIComponent(m.fromEmail)}`} aria-label="Customer card" className="shrink-0 rounded-full">
              <Avatar name={m.fromName} email={m.fromEmail} size={44} />
            </Link>
          ) : (
            <Avatar name={m.fromName} email={m.fromEmail} size={44} />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              {m.fromEmail && !m.isOutgoing ? (
                <Link href={`/contact?email=${encodeURIComponent(m.fromEmail)}`} className="truncate font-semibold hover:underline" title="Customer card">
                  {m.fromName || m.fromEmail}
                </Link>
              ) : (
                <span className="truncate font-semibold">{m.fromName || m.fromEmail}</span>
              )}
              <span className="ml-auto shrink-0 text-xs text-faint tabular-nums">
                {formatFull(m.receivedAt)}
              </span>
            </div>
            <div className="truncate text-[0.8125rem] text-muted">
              {m.fromName && <>{m.fromEmail} · </>}to {account.email}
              {m.cc && <> · cc {m.cc}</>}
            </div>
          </div>
        </div>

        {shownHtml ? (
          <section className="mt-5">
            {remote && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-surface-2 px-3 py-2 text-xs text-muted">
                <span className="flex items-center gap-1.5">
                  {allowImages ? <ImageIcon className="size-3.5" /> : <ImageOff className="size-3.5" />}
                  {allowImages ? "Showing remote images" : "Remote images blocked for privacy"}
                </span>
                <Link className="-my-2 -mr-2 px-2 py-2 font-semibold text-accent" href={imagesHref} scroll={false}>
                  {allowImages ? "Hide" : "Show images"}
                </Link>
              </div>
            )}
            <div className="mail-frame overflow-hidden rounded-2xl border border-line">
              <EmailFrame doc={emailDocument(shownHtml, { allowImages })} />
            </div>
          </section>
        ) : (
          <pre className="mt-5 font-sans text-[0.9375rem] leading-relaxed whitespace-pre-wrap">{m.bodyText || m.snippet}</pre>
        )}

        {files.length > 0 && (
          <section className="mt-6">
            <h2 className="section-title mb-2">Attachments · {files.length}</h2>
            <ul className="flex flex-wrap gap-2">
              {files.map((fl) => {
                const previewable = /^(image\/|application\/pdf)/.test(fl.mime ?? "");
                return (
                  <li key={fl.id} className="flex items-center rounded-xl border border-line bg-surface text-sm">
                    <a
                      href={`/api/attachments/${fl.id}${previewable ? "?inline=1" : ""}`}
                      target="_blank"
                      rel="noopener"
                      className="flex min-h-10 items-center gap-2 rounded-l-xl py-2 pr-2 pl-3 hover:bg-surface-2"
                    >
                      <Paperclip className="size-4 text-faint" />
                      <span className="max-w-48 truncate">{fl.filename}</span>
                      <span className="text-xs text-faint">{formatSize(fl.size)}</span>
                    </a>
                    <a href={`/api/attachments/${fl.id}`} className="inline-flex size-10 items-center justify-center rounded-r-xl border-l border-line text-muted hover:bg-surface-2" aria-label={`Download ${fl.filename}`}>
                      <Download className="size-4" />
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {thread.length > 1 && (
          <section className="mt-8">
            <h2 className="section-title mb-2">Conversation · {thread.length}</h2>
            <ol className="card divide-y divide-line overflow-hidden">
              {conversation.map((t) => (
                <li key={t.id}>
                  <Link
                    href={`/m/${t.id}${listQs}`}
                    scroll={false}
                    className={`flex items-center gap-3 px-3 py-2.5 text-sm transition hover:bg-surface-2 ${t.id === m.id ? "bg-selected" : ""}`}
                  >
                    <Avatar name={t.isOutgoing ? "You" : t.fromName} email={t.isOutgoing ? "you" : t.fromEmail} size={28} />
                    <span className="w-28 shrink-0 truncate font-medium">{t.isOutgoing ? "You" : t.fromName || t.fromEmail}</span>
                    <span className="min-w-0 flex-1 truncate text-muted">{t.snippet}</span>
                    {receiptOf.has(t.id) && <SeenStatus r={receiptOf.get(t.id)!} />}
                    <span className="shrink-0 text-xs text-faint tabular-nums">{formatWhen(t.receivedAt)}</span>
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        )}

        {/* Spark-style quick actions at the end of the conversation */}
        <div className="mt-8 flex flex-wrap gap-2">
          <a href="#reply" className="btn-ghost border border-line">
            <Reply className="size-4" /> Reply
          </a>
          {allRecipients.cc && (
            <a href="#reply-all" className="btn-ghost border border-line">
              <ReplyAll className="size-4" /> Reply all
            </a>
          )}
          <Link href={`/compose?forward=${m.id}`} className="btn-ghost border border-line">
            <Forward className="size-4" /> Forward
          </Link>
          {threadTasks.length === 0 && <ThreadTasks tasks={[]} messageId={m.id} />}
          {owner && (
            <AddToBilling
              messageId={m.id}
              isOutgoing={m.isOutgoing}
              companyId={account.companyId}
              companies={billingCompanies}
              files={files.filter((fl) => /^(application\/pdf|image\/)/.test(fl.mime ?? "")).map((fl) => ({ id: fl.id, filename: fl.filename }))}
            />
          )}
          {unsub && <UnsubscribeButton messageId={m.id} sender={unsub} label={m.hidden ? "Unsubscribe again" : "Unsubscribe"} />}
          {canBlock && !m.blocked && <BlockSenderButton messageId={m.id} sender={m.fromEmail!} domain={blockDomain} backHref={back} />}
          {!m.isOutgoing && m.fromEmail && <DeleteAllButton messageId={m.id} sender={m.fromEmail} subject={m.subject} domain={user.role === "owner" ? blockDomain : null} backHref={back} />}
          {phone && (
            <a href={whatsappLink(phone, m.fromName, m.subject)} target="_blank" rel="noopener noreferrer" className="btn-ghost border border-line text-ok">
              <MessageCircle className="size-4" /> WhatsApp
            </a>
          )}
        </div>

        <div className="mt-4 scroll-mt-20" id="reply">
          <ReplyComposer
            key={id}
            messageId={id}
            defaultTo={recipients.to}
            replyAllCc={allRecipients.cc}
            quickFiles={quickFiles.map((q) => ({ ...q, size: q.size ?? 0 }))}
            threadFiles={threadFiles.map((t) => ({ ...t, size: t.size ?? 0 }))}
            aiEnabled={aiOn}
            suggestedInstruction={nudge ? NUDGE_NOTE : ""}
            undoSeconds={prefs.undoSeconds}
            existing={openDraft ? { id: openDraft.id, text: openDraft.draftText ?? "", instruction: openDraft.instruction ?? "", attachments: draftAtts, error: openDraft.sendError, html: openDraft.bodyHtml } : null}
            brandAvailable={!!company && company.kind === "business" && hasBrand(company.brand)}
            hasSignature={hasSignature}
            scheduled={scheduled && scheduled.at ? { id: scheduled.id, at: scheduled.at.toISOString(), to: scheduled.to ?? "" } : null}
          />
        </div>
      </div>
    </article>
  );

  // wide screens: the list stays on the left (Apple Mail style); phones show only the mail
  if (fromCleanup)
    return (
      <SplitView
        listKey={listQs}
        aside={
          <KeepScroll id={`cleanup:${fromCleanup.by}`} nav={false} className="hidden xl:block xl:w-[260px] xl:shrink-0 xl:overflow-y-auto xl:overscroll-contain xl:border-r xl:border-line 2xl:w-[300px]">
            <SendersPane user={user} {...fromCleanup} />
          </KeepScroll>
        }
        list={<SenderMailsPane user={user} {...fromCleanup} selectedThreadId={m.threadId} />}
        detail={detail}
      />
    );
  return <SplitView listKey={listQs} list={<MailPane user={user} searchParams={sp} split selectedThreadId={m.threadId} />} detail={detail} />;
}
