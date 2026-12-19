import { requireUser } from "@/lib/auth/session";
import { MailPane } from "@/components/mail/MailPane";

/** Full-width list; opening a mail switches to the split view (list left, mail right) on wide screens. */
export default async function InboxPage({ searchParams }: PageProps<"/">) {
  const user = await requireUser();
  return <MailPane user={user} searchParams={await searchParams} />;
}
