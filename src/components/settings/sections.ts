import { AtSign, Ban, FolderTree, Bell, BookOpenCheck, Building2, Eye, Plug, Power, Signature, SlidersHorizontal, Sparkles } from "lucide-react";

/** Tabs inside /settings (?tab=…). */
export const SETTINGS_TABS = [
  { key: "general", label: "General", icon: SlidersHorizontal, hint: "Look, sending" },
  { key: "notifications", label: "Notifications", icon: Bell, hint: "Alerts on this device" },
  { key: "ai", label: "AI", icon: Sparkles, hint: "Key and models" },
  { key: "privacy", label: "Read status", icon: Eye, hint: "Open tracking" },
  { key: "features", label: "Background features", icon: Power, hint: "Turn off what you don't use" },
  { key: "blocked", label: "Blocked senders", icon: Ban, hint: "Mail you never want to see" },
] as const;

/** Settings that are pages of their own; they open in the same frame, next to the same list. */
export const SETTINGS_PAGES = [
  { href: "/accounts", label: "Inboxes", icon: AtSign },
  { href: "/folders", label: "Folders", icon: FolderTree },
  { href: "/companies", label: "Companies & branding", icon: Building2 },
  { href: "/signatures", label: "Signatures", icon: Signature },
  { href: "/agents", label: "AI agents connection", icon: Plug },
  { href: "/learned", label: "What AI learned", icon: BookOpenCheck },
] as const;
