"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, Eye, EyeOff, KeyRound, Loader2, Trash2 } from "lucide-react";
import { toast } from "../actions/optimistic";
import { avatarColors, initials } from "../labels";

/** Square-crop and shrink to 256px in the browser (small file, no camera location data). */
async function toSquareJpeg(file: File): Promise<Blob> {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height);
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
  img.close();
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't read that photo"))), "image/jpeg", 0.88));
}

export function PhotoPicker({ name, email, photo }: { name: string | null; email: string; photo: string | null }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const { bg, fg } = avatarColors(email);
  const shown = preview ?? photo;

  async function upload(f: File | undefined) {
    if (!f) return;
    if (!f.type.startsWith("image/")) return toast("Choose a photo (JPG, PNG or WebP).", { tone: "error" });
    setBusy(true);
    try {
      const blob = await toSquareJpeg(f);
      setPreview(URL.createObjectURL(blob));
      const fd = new FormData();
      fd.append("file", new File([blob], "avatar.jpg", { type: "image/jpeg" }));
      const r = await fetch("/api/me/photo", { method: "POST", body: fd });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Couldn't save the photo");
      toast("Photo updated");
      router.refresh();
    } catch (e) {
      setPreview(null);
      toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="flex items-center gap-4">
      <button type="button" onClick={() => input.current?.click()} className="group relative size-24 shrink-0 overflow-hidden rounded-full" aria-label="Change photo">
        {shown ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={shown} alt="" className="size-full object-cover" />
        ) : (
          <span className="flex size-full items-center justify-center text-2xl font-bold" style={{ background: bg, color: fg }}>
            {initials(name, email)}
          </span>
        )}
        <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">
          {busy ? <Loader2 className="size-6 animate-spin" /> : <Camera className="size-6" />}
        </span>
      </button>
      <div className="flex flex-wrap gap-2">
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/heic" hidden onChange={(e) => upload(e.target.files?.[0])} />
        <button type="button" className="btn-ghost min-h-9 border border-line text-[0.8125rem]" disabled={busy} onClick={() => input.current?.click()}>
          <Camera className="size-4" /> {shown ? "Change photo" : "Add photo"}
        </button>
        {shown && (
          <button
            type="button"
            className="btn-ghost min-h-9 border border-line text-[0.8125rem]"
            disabled={busy}
            onClick={async () => {
              await fetch("/api/me/photo", { method: "DELETE" });
              setPreview(null);
              toast("Photo removed");
              router.refresh();
            }}
          >
            <Trash2 className="size-4" /> Remove
          </button>
        )}
      </div>
    </div>
  );
}

export function ProfileFields({ name, phone, jobTitle }: { name: string; phone: string; jobTitle: string }) {
  const router = useRouter();
  const [saved, setSaved] = useState("");
  const save = async (k: "name" | "phone" | "jobTitle", v: string, before: string) => {
    if (v.trim() === before) return;
    const r = await fetch("/api/me", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ [k]: v }) });
    if (!r.ok) return toast((await r.json().catch(() => ({}))).error || "Couldn't save", { tone: "error" });
    setSaved("Saved");
    setTimeout(() => setSaved(""), 1500);
    router.refresh();
  };
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2 flex items-center justify-end text-xs text-ok" aria-live="polite">{saved}&nbsp;</div>
      <div>
        <label className="label" htmlFor="pf-name">Full name</label>
        <input id="pf-name" className="input" defaultValue={name} maxLength={80} autoComplete="name" required onBlur={(e) => save("name", e.target.value, name)} />
      </div>
      <div>
        <label className="label" htmlFor="pf-title">Job title</label>
        <input id="pf-title" className="input" defaultValue={jobTitle} maxLength={80} placeholder="e.g. Founder, Sales manager" autoComplete="organization-title" onBlur={(e) => save("jobTitle", e.target.value, jobTitle)} />
      </div>
      <div>
        <label className="label" htmlFor="pf-phone">Phone / WhatsApp</label>
        <input id="pf-phone" className="input" defaultValue={phone} maxLength={40} inputMode="tel" autoComplete="tel" placeholder="+91 98765 43210" onBlur={(e) => save("phone", e.target.value, phone)} />
      </div>
    </div>
  );
}

export function PasswordForm() {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const current = String(f.get("current") ?? "");
        const next = String(f.get("next") ?? "");
        if (next !== String(f.get("again") ?? "")) return setErr("The two new passwords don't match.");
        setErr(null);
        setBusy(true);
        const r = await fetch("/api/me/password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ current, next }) });
        setBusy(false);
        if (!r.ok) return setErr((await r.json().catch(() => ({}))).error || "Couldn't change it");
        (e.target as HTMLFormElement).reset();
        toast("Password changed");
      }}
    >
      <div className="sm:col-span-2">
        <label className="label" htmlFor="pw-current">Current password</label>
        <input id="pw-current" name="current" type={show ? "text" : "password"} className="input" autoComplete="current-password" required />
      </div>
      <div>
        <label className="label" htmlFor="pw-next">New password</label>
        <input id="pw-next" name="next" type={show ? "text" : "password"} className="input" autoComplete="new-password" minLength={12} required />
      </div>
      <div>
        <label className="label" htmlFor="pw-again">New password again</label>
        <input id="pw-again" name="again" type={show ? "text" : "password"} className="input" autoComplete="new-password" minLength={12} required />
      </div>
      {err && (
        <p className="sm:col-span-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">
          {err}
        </p>
      )}
      <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
        <button className="btn" disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />} Change password
        </button>
        <button type="button" className="btn-ghost text-[0.8125rem]" onClick={() => setShow((v) => !v)}>
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />} {show ? "Hide" : "Show"}
        </button>
        <span className="text-xs text-faint">At least 12 characters.</span>
      </div>
    </form>
  );
}
