"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { LogoMark, Wordmark } from "./Logo";
import {
  AlarmClock,
  CheckCheck,
  ChevronDown,
  Clock3,
  BellRing,
  Inbox,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  Pin,
  Plus,
  Search,
  Send,
  Sparkles,
  Tag,
  Users,
  ListTodo,
  ReceiptText,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { avatarColors } from "./labels";
import { labelDot, LABEL_COLORS } from "./labelColors";
import { renameAccount, reorderAccounts } from "@/app/(app)/accounts/actions";
import { Archive, Bell, Folder, Inbox as InboxIcon, Newspaper, Pencil } from "lucide-react";

type Company = { id: string; name: string; unread: number };
type MailFolderLink = { id: string; name: string; kind: string; unread: number };
type Account = { id: string; email: string; nickname: string | null; unread: number; status: string; folders?: MailFolderLink[] };
type Label = { id: string; name: string; color: string };

export type NavData = {
  role: "owner" | "staff";
  importantCount: number;
  companies: Company[];
  accounts: Account[];
  labels: Label[];
  scheduledCount: number;
  followUpCount: number;
  taskCount: number;
  /** owner only: invoices the AI found that wait for a check */
  billingCount?: number;
  /** hrefs left out of the menu because their feature is switched off */
  hide?: string[];
};

const onMail = (p: string) => p === "/" || p.startsWith("/m/");

function SideLink({
  href,
  icon: Icon,
  label,
  count,
  countLabel = "unread",
  active,
  dot,
  small,
}: {
  href: string;
  icon?: LucideIcon;
  label: string;
  count?: number;
  countLabel?: string;
  active: boolean;
  dot?: string;
  small?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      title={label}
      className={`group flex items-center gap-2.5 rounded-lg px-2.5 text-[0.8125rem] transition md:h-10 md:justify-center wide:h-8 wide:justify-start ${small ? "" : ""} ${
        active ? "bg-side-select font-semibold text-side-fg" : "text-side-fg hover:bg-side-hover"
      }`}
    >
      {/* sidebar symbols use the accent colour (HIG sidebars.md) */}
      {Icon && <Icon className="size-[17px] shrink-0 text-accent" strokeWidth={active ? 2.2 : 1.8} />}
      {dot && <span className="size-2.5 shrink-0 rounded-full" style={{ background: dot }} />}
      <span className="truncate md:sr-only wide:not-sr-only wide:flex-1">{label}</span>
      {!!count && (
        <span className="text-xs text-side-muted tabular-nums md:hidden wide:inline">
          {count}
          <span className="sr-only"> {countLabel}</span>
        </span>
      )}
    </Link>
  );
}

/** Wide windows: collapse the sidebar to the icon rail and back (button, or ⌃⌘S / Ctrl+Alt+S). Remembered on this device. */
function setSidebarCollapsed(next: boolean) {
  if (next) document.documentElement.dataset.sidebar = "collapsed";
  else delete document.documentElement.dataset.sidebar;
  try {
    localStorage.setItem("sidebar", next ? "collapsed" : "open");
  } catch {}
  window.dispatchEvent(new Event("sidebar:changed"));
}
const sidebarCollapsed = () => document.documentElement.dataset.sidebar === "collapsed";
const onSidebarChange = (cb: () => void) => {
  window.addEventListener("sidebar:changed", cb);
  return () => window.removeEventListener("sidebar:changed", cb);
};

function SidebarToggle() {
  // the state lives on <html data-sidebar> (set before first paint), so read it as an external store
  const collapsed = useSyncExternalStore(onSidebarChange, sidebarCollapsed, () => false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // the platform's Show/Hide Sidebar shortcut: ⌃⌘S on a Mac, Ctrl+Alt+S elsewhere
      if (e.key.toLowerCase() === "s" && e.ctrlKey && (e.metaKey || e.altKey) && !e.shiftKey) {
        e.preventDefault();
        setSidebarCollapsed(!sidebarCollapsed());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const label = collapsed ? "Show sidebar" : "Hide sidebar";
  return (
    <button
      type="button"
      onClick={() => setSidebarCollapsed(!collapsed)}
      aria-label={label}
      aria-pressed={collapsed}
      title={`${label} (⌃⌘S)`}
      className="hidden size-8 items-center justify-center rounded-lg text-side-muted transition hover:bg-side-hover hover:text-side-fg lg:inline-flex"
    >
      {collapsed ? <PanelLeftOpen className="size-[18px]" /> : <PanelLeftClose className="size-[18px]" />}
    </button>
  );
}

/** Sidebar group title (macOS source list): short, secondary colour; on the icon rail a hairline instead. */
function SideHeading({ children }: { children: React.ReactNode }) {
  return (
    <>
      <p className="mt-4 mb-1 hidden px-2.5 text-[0.6875rem] font-semibold text-side-muted wide:block">{children}</p>
      <div aria-hidden className="mx-3 my-2 hidden border-t border-side-line md:block wide:hidden" />
    </>
  );
}

function NewLabel() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>("blue");
  if (!open)
    return (
      <button onClick={() => setOpen(true)} className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[0.8125rem] text-side-muted hover:bg-side-hover hover:text-side-fg md:hidden wide:flex">
        <Plus className="size-4" /> New label
      </button>
    );
  return (
    <form
      className="space-y-2 rounded-xl bg-side-hover p-2 md:hidden wide:block"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim()) return;
        await fetch("/api/labels", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, color }) });
        setName("");
        setOpen(false);
        router.refresh();
      }}
    >
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Label name" aria-label="Label name" maxLength={40} className="h-9 w-full rounded-lg bg-surface px-2.5 text-[0.8125rem] text-side-fg outline-none placeholder:text-side-muted" />
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Colour">
        {LABEL_COLORS.map((c) => (
          <button key={c.key} type="button" role="radio" aria-checked={color === c.key} aria-label={c.key} onClick={() => setColor(c.key)} className={`size-6 rounded-full ring-offset-2 ring-offset-side-bg ${color === c.key ? "ring-2 ring-side-fg" : ""}`} style={{ background: c.dot }} />
        ))}
      </div>
      <div className="flex gap-1.5">
        <button className="h-8 flex-1 rounded-full bg-accent-fill text-[0.8125rem] font-semibold text-accent-fg">Add</button>
        <button type="button" onClick={() => setOpen(false)} className="h-8 rounded-lg px-3 text-[0.8125rem] text-side-muted hover:text-side-fg">
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Inboxes under Inbox. The owner drags one up or down to change the order (saved for everyone). */
function AccountList({ accounts, activeId, activeFolder, owner }: { accounts: Account[]; activeId: string | null; activeFolder: string | null; owner: boolean }) {
  const router = useRouter();
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  // local order while dragging / saving; otherwise what the server sent
  const list = order ? order.map((id) => byId.get(id)).filter((a): a is Account => !!a) : accounts;
  const ids = list.map((a) => a.id);
  if (order && (order.length !== accounts.length || accounts.some((a) => !order.includes(a.id)))) setOrder(null);

  return (
    <div className="my-1 flex flex-col gap-0.5 wide:ml-3 wide:border-l wide:border-side-line wide:pl-2" onDragOver={(e) => dragId && e.preventDefault()}>
      {list.map((a) => (
        <div
          key={a.id}
          draggable={owner}
          onDragStart={(e) => {
            setDragId(a.id);
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", a.id);
          }}
          onDragEnter={() => {
            if (!dragId || dragId === a.id) return;
            const next = ids.filter((x) => x !== dragId);
            next.splice(ids.indexOf(a.id), 0, dragId);
            setOrder(next);
          }}
          onDragEnd={async () => {
            const moved = dragId;
            setDragId(null);
            if (!moved || !order || order.join() === accounts.map((x) => x.id).join()) return;
            await reorderAccounts(order);
            router.refresh();
          }}
          className={dragId === a.id ? "opacity-40" : ""}
          title={owner ? "Drag to reorder" : undefined}
        >
          <AccountLink a={a} active={activeId === a.id && !activeFolder} canRename={owner} />
          {a.folders && a.folders.length > 0 && <FolderLinks a={a} activeFolder={activeId === a.id ? activeFolder : null} />}
        </div>
      ))}
    </div>
  );
}

/** Icon for a provider folder: Zoho's Inbox, Notification, Newsletter and Archive get their own. */
function folderIcon(f: MailFolderLink) {
  if (f.kind === "archive") return Archive;
  if (/newsletter/i.test(f.name)) return Newspaper;
  if (/notification/i.test(f.name)) return Bell;
  if (f.kind === "inbox" && /^inbox$/i.test(f.name)) return InboxIcon;
  return Folder;
}

/** An inbox's own folders (Zoho), under it in the sidebar. Wide sidebar only; the list header has them as chips too. */
function FolderLinks({ a, activeFolder }: { a: Account; activeFolder: string | null }) {
  return (
    <div className="mb-1 ml-5 hidden flex-col gap-px border-l border-side-line pl-2 wide:flex">
      {a.folders!.map((f) => {
        const Icon = folderIcon(f);
        const active = activeFolder === f.id;
        return (
          <Link
            key={f.id}
            href={`/?view=all&account=${a.id}&folder=${encodeURIComponent(f.id)}`}
            aria-current={active ? "page" : undefined}
            className={`flex h-7 items-center gap-2 rounded-lg px-2 text-[0.7812rem] transition ${active ? "bg-side-select font-semibold text-side-fg" : "text-side-fg hover:bg-side-hover"}`}
          >
            <Icon className="size-3.5 shrink-0 text-accent" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            {f.unread > 0 && <span className="text-[0.6875rem] text-side-muted tabular-nums">{f.unread}</span>}
          </Link>
        );
      })}
    </div>
  );
}

/** One inbox under Inbox. Owner can rename it in place (pencil on hover, Enter to save, Esc to cancel). */
function AccountLink({ a, active, canRename }: { a: Account; active: boolean; canRename: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(a.nickname ?? "");
  const { bg, fg } = avatarColors(a.email);
  const shown = a.nickname || a.email;

  if (editing) {
    return (
      <form
        className="flex h-8 items-center gap-2 rounded-lg bg-side-hover px-2"
        onSubmit={async (e) => {
          e.preventDefault();
          await renameAccount(a.id, name);
          setEditing(false);
          router.refresh();
        }}
      >
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[0.625rem] font-bold" style={{ background: bg, color: fg }}>
          {(name || a.email)[0]?.toUpperCase()}
        </span>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && (setName(a.nickname ?? ""), setEditing(false))}
          onBlur={(e) => e.currentTarget.form?.requestSubmit()}
          placeholder={a.email}
          maxLength={40}
          aria-label={`Name for ${a.email}`}
          className="min-w-0 flex-1 bg-transparent text-[0.8125rem] text-side-fg outline-none placeholder:text-side-muted"
        />
      </form>
    );
  }

  return (
    <div className="group/acc relative">
      <Link
        href={`/?view=all&account=${a.id}`}
        title={a.email}
        aria-current={active ? "page" : undefined}
        className={`flex h-8 items-center gap-2.5 rounded-lg px-2 text-[0.8125rem] transition md:h-10 md:justify-center wide:h-8 wide:justify-start ${active ? "bg-side-select font-semibold text-side-fg" : "text-side-fg hover:bg-side-hover"}`}
      >
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[0.625rem] font-bold" style={{ background: bg, color: fg }}>
          {shown[0]?.toUpperCase()}
        </span>
        <span className="truncate md:sr-only wide:not-sr-only wide:flex-1">{shown}</span>
        {a.status !== "ok" && <span className="size-2 rounded-full bg-danger md:hidden wide:inline" title="Reconnect needed" />}
        {a.unread > 0 && <span className="text-xs text-side-muted tabular-nums md:hidden wide:inline wide:group-hover/acc:invisible">{a.unread}</span>}
      </Link>
      {canRename && (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="absolute top-1/2 right-1 hidden size-7 -translate-y-1/2 items-center justify-center rounded-lg text-side-muted opacity-0 hover:bg-side-hover hover:text-side-fg focus:opacity-100 group-hover/acc:opacity-100 wide:inline-flex"
          aria-label={`Rename ${shown}`}
          title="Rename"
        >
          <Pencil className="size-3.5" />
        </button>
      )}
    </div>
  );
}

export function Sidebar({ data }: { data: NavData }) {
  const p = usePathname();
  const sp = useSearchParams();
  const view = sp.get("view") ?? "important";
  const account = sp.get("account");
  const company = sp.get("company");
  const label = sp.get("label");
  const plainView = (v: string) => onMail(p) && view === v && !account && !company && !label;
  const [accountsOpen, setAccountsOpen] = useState(true);

  return (
    <aside className="sticky top-0 hidden h-dvh shrink-0 flex-col overflow-y-auto bg-side-bg px-3 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-3 text-side-fg md:flex md:w-[72px] wide:w-60 [&::-webkit-scrollbar]:hidden [&>*]:shrink-0">
      <div className="mb-4 flex flex-col items-center gap-2 wide:flex-row wide:justify-between">
        <Link href="/" className="flex items-center gap-2.5 px-1.5">
          <LogoMark size={30} variant="open" />
          <Wordmark className="md:hidden wide:inline" />
        </Link>
        <SidebarToggle />
      </div>

      <Link
        href="/compose"
        title="Compose (c)"
        aria-current={p === "/compose" ? "page" : undefined}
        className="mb-3 flex h-10 items-center justify-center gap-2 rounded-full bg-accent-fill text-[0.875rem] font-semibold text-accent-fg transition hover:brightness-110 active:scale-[0.98] md:mx-auto md:w-10 wide:mx-0 wide:h-9 wide:w-auto"
      >
        <PenLine className="size-[17px]" />
        <span className="md:sr-only wide:not-sr-only">Compose</span>
      </Link>

      {/* opens the ⌘K palette */}
      <button
        type="button"
        onClick={() => window.dispatchEvent(new Event("palette:open"))}
        title="Search and jump (⌘K)"
        className="mb-4 flex h-10 items-center gap-2 rounded-lg bg-side-hover px-2.5 text-[0.8125rem] text-side-muted transition hover:text-side-fg md:mx-auto md:w-10 md:justify-center md:px-0 wide:mx-0 wide:h-8 wide:w-auto wide:justify-start wide:px-2.5"
      >
        <Search className="size-4 shrink-0" />
        <span className="flex-1 text-left md:sr-only wide:not-sr-only">Search…</span>
        <kbd className="hidden rounded-md px-1 font-sans text-[0.6875rem] text-side-muted wide:inline">⌘K</kbd>
      </button>

      <nav className="flex flex-col gap-px [&>*]:shrink-0" aria-label="Mailboxes">
        <SideHeading>Mailboxes</SideHeading>
        <div className="flex items-center">
          <div className="flex-1">
            <SideLink href="/" icon={Inbox} label="Inbox" count={data.importantCount} active={plainView("important")} />
          </div>
          {data.accounts.length > 0 && (
            <button onClick={() => setAccountsOpen((v) => !v)} className="hidden size-8 items-center justify-center rounded-lg text-side-muted hover:bg-side-hover hover:text-side-fg wide:inline-flex" aria-expanded={accountsOpen} aria-label={accountsOpen ? "Hide inboxes" : "Show inboxes"}>
              <ChevronDown className={`size-4 transition ${accountsOpen ? "" : "-rotate-90"}`} />
            </button>
          )}
        </div>
        {accountsOpen && data.accounts.length > 0 && <AccountList accounts={data.accounts} activeId={onMail(p) ? account : null} activeFolder={onMail(p) ? sp.get("folder") : null} owner={data.role === "owner"} />}
        <SideLink href="/?view=all" icon={CheckCheck} label="All mail" active={plainView("all")} />
        <SideLink href="/?view=pinned" icon={Pin} label="Pinned" active={plainView("pinned")} />
        <SideLink href="/?view=snoozed" icon={AlarmClock} label="Snoozed" active={plainView("snoozed")} />
        <SideLink href="/scheduled" icon={Clock3} label="Scheduled" count={data.scheduledCount} countLabel="scheduled" active={p === "/scheduled"} />
        <SideLink href="/sent" icon={Send} label="Sent" active={p === "/sent"} />
        <SideLink href="/?view=hidden" icon={Tag} label="Promotions" active={plainView("hidden")} />
        <SideLink href="/cleanup" icon={Trash2} label="Clean up" active={p === "/cleanup"} />

        <SideHeading>Workspace</SideHeading>
        <SideLink href="/tasks" icon={ListTodo} label="Tasks" count={data.taskCount} countLabel="to do" active={p === "/tasks"} />
        {data.role === "owner" && !data.hide?.includes("/billing") && <SideLink href="/billing" icon={ReceiptText} label="Billing" count={data.billingCount} countLabel="to review" active={p.startsWith("/billing")} />}
        {!data.hide?.includes("/followups") && <SideLink href="/followups" icon={BellRing} label="Follow-ups" count={data.followUpCount} countLabel="due" active={p === "/followups"} />}
        {!data.hide?.includes("/contacts") && <SideLink href="/contacts" icon={Users} label="Contacts" active={p === "/contacts" || p === "/contact"} />}

        <SideHeading>Assistant</SideHeading>
        <SideLink href="/search" icon={Search} label="Smart search" active={p === "/search"} />
        <SideLink href="/agent" icon={Sparkles} label="Ask AI" active={p === "/agent" || p === "/learned"} />
      </nav>

      <SideHeading>Labels</SideHeading>
      <div className="flex flex-col gap-px">
        {data.labels.map((l) => (
          <SideLink key={l.id} href={`/?view=all&label=${l.id}`} label={l.name} dot={labelDot(l.color)} active={onMail(p) && label === l.id} small />
        ))}
        <NewLabel />
      </div>

      {data.companies.length > 0 && (
        <>
          <SideHeading>Companies</SideHeading>
              <div className="flex flex-col gap-px">
            {data.companies.map((c) => (
              <SideLink key={c.id} href={`/?view=all&company=${c.id}`} label={c.name} dot={avatarColors(c.name).fg} count={c.unread} active={onMail(p) && company === c.id} small />
            ))}
          </div>
        </>
      )}

      <div className="mt-auto" />
    </aside>
  );
}

type Tab = { href: string; label: string; icon: LucideIcon; match: (p: string, sp: URLSearchParams) => boolean; count?: number };

/** Phone (<768px) tab bar, floating above content. Hidden while reading or writing a mail, which have their own bars. */
export function BottomBar({ data }: { data: NavData }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  if (pathname.startsWith("/m/") || pathname === "/compose") return null;
  const tabs: Tab[] = [
    { href: "/", label: "Inbox", icon: Inbox, count: data.importantCount, match: (p, s) => p === "/" && (s.get("view") ?? "important") === "important" && !s.get("account") && !s.get("company") && !s.get("label") },
    { href: "/?view=all", label: "All mail", icon: CheckCheck, match: (p, s) => p === "/" && s.get("view") === "all" },
    { href: "/?view=pinned", label: "Pinned", icon: Pin, match: (p, s) => p === "/" && s.get("view") === "pinned" },
    { href: "/agent", label: "Ask AI", icon: Sparkles, match: (p) => p === "/agent" || p === "/learned" },
    { href: "/more", label: "More", icon: Menu, match: (p, s) => ["/more", "/accounts", "/agents", "/scheduled", "/followups", "/settings", "/sent", "/search", "/learned", "/contacts", "/contact", "/tasks", "/cleanup"].includes(p) || p.startsWith("/companies") || p.startsWith("/billing") || (p === "/" && ["hidden", "snoozed", "done"].includes(s.get("view") ?? "")) },
  ];

  return (
    <>
      <div aria-hidden className="h-[calc(84px+env(safe-area-inset-bottom,0px))] md:hidden" />
      {/* floating tab bar in the functional layer (Liquid Glass approximation, solid with Reduce Transparency) */}
      <nav aria-label="Main" className="glass fixed inset-x-3 bottom-[max(env(safe-area-inset-bottom,0px),12px)] z-30 mx-auto max-w-md rounded-[28px] p-1 md:hidden">
        <ul className="flex">
          {tabs.map((it) => {
            const active = it.match(pathname, sp);
            const Icon = it.icon;
            return (
              <li key={it.href} className="flex-1">
                <Link
                  href={it.href}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex h-[54px] flex-col items-center justify-center gap-0.5 rounded-[24px] text-[0.6875rem] font-medium transition active:scale-95 ${active ? "bg-fill text-accent" : "text-fg"}`}
                >
                  <Icon className="size-[22px]" strokeWidth={active ? 2.2 : 1.8} />
                  {it.label}
                  {!!it.count && (
                    <span className="absolute top-1 left-1/2 ml-2 min-w-[18px] rounded-full bg-badge px-1 text-center text-[0.6875rem] leading-[18px] font-semibold text-white">
                      {it.count > 99 ? "99+" : it.count}
                      <span className="sr-only"> unread</span>
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
