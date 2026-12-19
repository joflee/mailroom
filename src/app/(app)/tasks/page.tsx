import Link from "next/link";
import { CheckCircle2, ListTodo, Mail, Sparkles } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { aiDoneCount, listTasks } from "@/lib/tasks";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { AddTask, DismissTask, DoneAll, TaskCheck } from "@/components/tasks/TaskBits";
import { dueLabel } from "@/lib/due";
import { avatarColors, formatWhen } from "@/components/labels";

type Task = Awaited<ReturnType<typeof listTasks>>[number];

const p2 = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

function groups(list: Task[]) {
  const today = ymd(new Date());
  const week = new Date();
  week.setDate(week.getDate() + 7);
  const wk = ymd(week);
  const g: [string, Task[]][] = [
    ["Overdue", list.filter((t) => t.due && t.due < today)],
    ["Today", list.filter((t) => t.due === today)],
    ["Next 7 days", list.filter((t) => t.due && t.due > today && t.due <= wk)],
    ["Later", list.filter((t) => t.due && t.due > wk)],
    ["No date", list.filter((t) => !t.due)],
  ];
  return g.filter(([, l]) => l.length);
}

/** To-do list built from mail: AI spots what you must do ("fix the 404 pages"), you tick it off. */
export default async function TasksPage({ searchParams }: PageProps<"/tasks">) {
  const user = await requireUser();
  const sp = await searchParams;
  const show = sp.show === "done" ? "done" : "open";
  const [list, autoDone] = await Promise.all([listTasks(user, show), show === "open" ? aiDoneCount(user) : Promise.resolve(0)]);

  const Row = ({ t }: { t: Task }) => {
    const d = dueLabel(t.due);
    const where = t.isPersonal ? "Personal" : t.company;
    return (
      <li className="flex items-start gap-3 px-3 py-3">
        <span className="pt-0.5">
          <TaskCheck id={t.id} done={t.status === "done"} title={t.title} />
        </span>
        <div className="min-w-0 flex-1">
          <p className={`text-[0.875rem] leading-snug ${t.status === "done" ? "text-muted line-through" : "font-medium"}`}>{t.title}</p>
          {t.status === "done" && t.doneBy === "ai" && t.doneNote ? (
            <p className="mt-0.5 line-clamp-2 text-[0.8125rem] text-muted">
              Proof: “{t.doneNote}”
              {t.doneMessageId && (
                <>
                  {" "}
                  <Link href={`/m/${t.doneMessageId}`} className="font-medium text-accent hover:underline">
                    See mail
                  </Link>
                </>
              )}
            </p>
          ) : (
            t.details && <p className="mt-0.5 line-clamp-1 text-[0.8125rem] text-muted">{t.details}</p>
          )}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
            {d && t.status === "open" && <span className={`tag ${d.late ? "bg-danger-soft text-danger" : "bg-surface-2 text-muted"}`}>{d.text}</span>}
            {where && (
              <span className="tag bg-(--cat-quiet-bg) text-muted">
                <span className="size-1.5 rounded-full" style={{ background: avatarColors(where).fg }} />
                {where}
              </span>
            )}
            {t.status === "done" && t.doneBy === "ai" && (
              <span className="tag bg-ok-soft text-ok">
                <Sparkles className="size-3" /> Done by AI
              </span>
            )}
            {t.source === "ai" && t.status === "open" && (
              <span className="inline-flex items-center gap-1 text-faint">
                <Sparkles className="size-3 text-accent" /> found in mail
              </span>
            )}
            {t.status === "done" && t.doneAt && <span className="text-faint">done {formatWhen(t.doneAt)}</span>}
          </div>
        </div>
        {t.messageId && (
          <Link href={`/m/${t.messageId}`} className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg" aria-label="Open the mail" title="Open the mail">
            <Mail className="size-4" />
          </Link>
        )}
        {t.status === "open" && <DismissTask id={t.id} />}
      </li>
    );
  };

  return (
    <div className="mx-auto max-w-3xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-5">
      <div className="md:pr-12">
        <PageHeader title="Tasks" subtitle="Things your mail asks you to do. AI adds them; you tick them off." />
      </div>
      <div role="tablist" aria-label="Show" className="mb-3 inline-flex rounded-[10px] bg-fill p-0.5 text-[0.8125rem]">
        {(
          [
            ["open", "To do"],
            ["done", "Done"],
          ] as const
        ).map(([k, l]) => (
          <Link key={k} role="tab" aria-selected={show === k} href={k === "open" ? "/tasks" : "/tasks?show=done"} className={`inline-flex h-9 items-center rounded-lg px-3 font-medium ${show === k ? "bg-surface text-fg shadow-[0_1px_3px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.04)]" : "text-muted hover:text-fg"}`}>
            {l}
          </Link>
        ))}
      </div>
      {show === "open" && (
        <div className="mb-4 space-y-2">
          <AddTask />
          {autoDone > 0 && (
            <Link href="/tasks?show=done" className="flex items-center gap-2 rounded-xl bg-ok-soft/60 px-3 py-2 text-[0.8125rem] text-ok hover:bg-ok-soft">
              <CheckCircle2 className="size-4 shrink-0" />
              <span className="flex-1">
                AI ticked off {autoDone} {autoDone === 1 ? "task" : "tasks"} this week because a later mail showed {autoDone === 1 ? "it" : "them"} done (receipt, payment confirmed, shipped).
              </span>
              <span className="font-medium">See</span>
            </Link>
          )}
        </div>
      )}
      {list.length === 0 ? (
        <div className="card">
          <EmptyState icon={ListTodo} title={show === "open" ? "Nothing to do" : "Nothing done yet"}>
            {show === "open" ? "When a mail asks you to fix, pay, renew or send something, it shows up here." : "Ticked tasks appear here."}
          </EmptyState>
        </div>
      ) : show === "open" ? (
        <div className="space-y-4">
          {groups(list).map(([title, items]) => (
            <section key={title}>
              <div className="mb-1 flex items-center gap-2 px-1">
                <h2 className={`section-title flex-1 ${title === "Overdue" ? "text-danger" : ""}`}>
                  {title} · {items.length}
                </h2>
                {items.length > 1 && <DoneAll ids={items.map((t) => t.id)} />}
              </div>
              <ul className="card divide-y divide-line">
                {items.map((t) => (
                  <Row key={t.id} t={t} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <ul className="card divide-y divide-line">
          {list.map((t) => (
            <Row key={t.id} t={t} />
          ))}
        </ul>
      )}
    </div>
  );
}
