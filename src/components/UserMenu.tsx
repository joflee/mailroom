"use client";

import Link from "next/link";
import { AtSign, Bot, Building2, LogOut, Settings, Signature, UserRound } from "lucide-react";
import { Popover } from "./actions/Popover";
import { avatarColors, initials } from "./labels";

/** Top-right profile menu: settings pages and log out (kept out of the sidebar). */
export function UserMenu({ name, email, isOwner, photo = null, jobTitle = null }: { name: string | null; email: string; isOwner: boolean; photo?: string | null; jobTitle?: string | null }) {
  const { bg, fg } = avatarColors(email);
  const item = "menu-item";
  return (
    <Popover
      label="Account and settings"
      align="end"
      triggerClass="inline-flex size-10 items-center justify-center rounded-full text-[0.8125rem] font-bold transition hover:bg-surface-2"
      trigger={
        photo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photo} alt="" className="size-9 rounded-full object-cover" />
        ) : (
          <span className="inline-flex size-9 items-center justify-center rounded-full" style={{ background: bg, color: fg }}>
            {initials(name, email)}
          </span>
        )
      }
    >
      {(close) => (
        <div className="w-60">
          <Link href="/profile" onClick={close} className="flex items-center gap-3 border-b border-line px-3 pt-1.5 pb-2.5 hover:bg-surface-2">
            {photo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={photo} alt="" className="size-10 shrink-0 rounded-full object-cover" />
            ) : (
              <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-[0.8125rem] font-bold" style={{ background: bg, color: fg }}>
                {initials(name, email)}
              </span>
            )}
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{name || "Owner"}</span>
              <span className="block truncate text-xs text-muted">{jobTitle || email}</span>
            </span>
          </Link>
          <div className="pt-1">
            <Link href="/profile" className={item} onClick={close}>
              <UserRound className="size-4 text-muted" /> Profile
            </Link>
            <Link href="/signatures" className={item} onClick={close}>
              <Signature className="size-4 text-muted" /> Signatures
            </Link>
            {isOwner && (
              <>
                <Link href="/accounts" className={item} onClick={close}>
                  <AtSign className="size-4 text-muted" /> Accounts
                </Link>
                <Link href="/companies" className={item} onClick={close}>
                  <Building2 className="size-4 text-muted" /> Companies & Personal
                </Link>
              </>
            )}
            <Link href="/agents" className={item} onClick={close}>
              <Bot className="size-4 text-muted" /> AI agents (MCP)
            </Link>
            {isOwner && (
              <Link href="/settings" className={item} onClick={close}>
                <Settings className="size-4 text-muted" /> Settings
              </Link>
            )}
          </div>
          <form action="/api/auth/logout" method="post" className="mt-1 border-t border-line pt-1">
            <button className={`${item} text-danger`}>
              <LogOut className="size-4" /> Log out
            </button>
          </form>
        </div>
      )}
    </Popover>
  );
}
