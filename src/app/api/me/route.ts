import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { PERSONAL_LINK_KEYS, type PersonalLinks } from "@/db/schema";
import { apiUser, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";

/** PATCH { name?, phone?, jobTitle?, socials? }: your own profile. */
export async function PATCH(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const b = (await req.json().catch(() => ({}))) as { name?: unknown; phone?: unknown; jobTitle?: unknown; socials?: unknown };
  const set: Partial<typeof schema.users.$inferInsert> = {};
  const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, "").trim().slice(0, max) : undefined);
  if (b.name !== undefined) {
    const n = clean(b.name, 80);
    if (!n) return jsonError("Your name can't be empty.");
    set.name = n;
  }
  if (b.phone !== undefined) {
    const p = clean(b.phone, 40) ?? "";
    if (p && !/^[+()\d\s-]{6,40}$/.test(p)) return jsonError("Use digits, spaces and + only, e.g. +91 98765 43210.");
    set.phone = p || null;
  }
  if (b.jobTitle !== undefined) set.jobTitle = clean(b.jobTitle, 80) || null;
  if (b.socials !== undefined) {
    // personal profile links: only real https URLs (a bare "linkedin.com/in/x" gets https://), empty = removed
    const raw = (b.socials && typeof b.socials === "object" ? b.socials : {}) as Record<string, unknown>;
    const links: PersonalLinks = {};
    for (const k of PERSONAL_LINK_KEYS) {
      const v = clean(raw[k], 200) ?? "";
      if (!v) continue;
      try {
        const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
        if (u.protocol === "https:" || u.protocol === "http:") links[k] = u.toString();
      } catch {
        return jsonError(`That ${k} link doesn't look right.`);
      }
    }
    set.socials = Object.keys(links).length ? links : null;
  }
  if (!Object.keys(set).length) return jsonError("Nothing to save");
  await db.update(schema.users).set(set).where(eq(schema.users.id, user.id));
  await audit("profile.updated", { userId: user.id, target: user.id, details: { fields: Object.keys(set) } });
  return NextResponse.json({ ok: true });
}
