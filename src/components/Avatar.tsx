import { avatarColors, initials } from "./labels";

/** Round initials avatar on a stable pastel; optional small company badge in the corner. */
export function Avatar({
  name,
  email,
  size = 40,
  badge,
}: {
  name: string | null | undefined;
  email?: string | null;
  size?: number;
  badge?: string | null;
}) {
  const key = email || name || "?";
  const { bg, fg } = avatarColors(key);
  const b = badge ? avatarColors(badge) : null;
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }} aria-hidden>
      <span
        className="inline-flex size-full items-center justify-center rounded-full font-semibold"
        style={{ background: bg, color: fg, fontSize: Math.round(size * 0.36) }}
      >
        {initials(name, email)}
      </span>
      {badge && b && (
        <span
          className="absolute -right-0.5 -bottom-0.5 inline-flex items-center justify-center rounded-full font-bold ring-2 ring-surface"
          style={{ width: Math.round(size * 0.42), height: Math.round(size * 0.42), background: b.fg, color: "#fff", fontSize: Math.round(size * 0.22) }}
          title={badge}
        >
          {badge[0]?.toUpperCase()}
        </span>
      )}
    </span>
  );
}
