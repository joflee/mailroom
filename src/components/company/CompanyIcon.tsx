import { User } from "lucide-react";
import { Avatar } from "../Avatar";

/** Company's square logo when it has one; else the coloured initials (Personal: a person icon). */
export function CompanyIcon({ id, name, hasIcon, personal = false, size = 44, version = "" }: { id: string; name: string; hasIcon: boolean; personal?: boolean; size?: number; version?: string }) {
  if (hasIcon)
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={`/api/companies/${id}/logo?kind=icon&v=${encodeURIComponent(version)}`} alt="" width={size} height={size} className="shrink-0 rounded-xl border border-line bg-white object-contain" style={{ width: size, height: size }} />
    );
  if (personal)
    return (
      <span className="inline-flex shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent" style={{ width: size, height: size }}>
        <User className="size-5" />
      </span>
    );
  return <Avatar name={name} email={name} size={size} />;
}
