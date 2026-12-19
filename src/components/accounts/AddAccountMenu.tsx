"use client";

import Link from "next/link";
import { Mail, PlugZap, Plus, Server } from "lucide-react";
import { Popover } from "../actions/Popover";

export function AddAccountMenu() {
  return (
    <Popover label="Add inbox" align="end" triggerClass="btn" trigger={<><Plus className="size-4" /> Add inbox</>}>
      {(close) => (
        <div className="w-72">
          <a href="/api/google/connect" className="menu-item items-start py-2.5" onClick={close}>
            <Mail className="mt-0.5 size-4 text-accent" />
            <span>
              <span className="block font-medium">Gmail or Google Workspace</span>
              <span className="block text-xs text-muted">Sign in with Google · instant new mail</span>
            </span>
          </a>
          <Link href="/accounts/imap" className="menu-item items-start py-2.5" onClick={close}>
            <Server className="mt-0.5 size-4 text-accent" />
            <span>
              <span className="block font-medium">Other e-mail (IMAP)</span>
              <span className="block text-xs text-muted">Hostinger, Zoho, GoDaddy, Titan, cPanel…</span>
            </span>
          </Link>
          <Link href="/accounts/zoho" className="menu-item items-start py-2.5" onClick={close}>
            <PlugZap className="mt-0.5 size-4 text-accent" />
            <span>
              <span className="block font-medium">Zoho Mail (free plan)</span>
              <span className="block text-xs text-muted">No IMAP needed · through Zoho&apos;s MCP server</span>
            </span>
          </Link>
        </div>
      )}
    </Popover>
  );
}
