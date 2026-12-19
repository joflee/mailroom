import { useId } from "react";

/**
 * Mailroom logo: "Stacked letters" — a blue letter behind, a white letter in front with its fold.
 * "tile" = the app icon (navy #13233D rounded square with a faint inner edge so it shows on dark
 * backgrounds), drawn in a 96 box.
 * "open" = no square, for the sidebar: the front letter takes the text colour (navy on light, white on
 * dark), the fold and the gap between the letters are cut out, so it reads on any background.
 * Master files and the PNG icons live in brand/ (node brand/make-icons.mjs).
 */
export function LogoMark({ size = 36, variant = "tile", className = "" }: { size?: number; variant?: "tile" | "open"; className?: string }) {
  const id = useId();
  if (variant === "open") {
    return (
      <svg width={size} height={size} viewBox="0 0 60 60" aria-hidden="true" className={className}>
        <defs>
          <mask id={`${id}b`}>
            <rect width="96" height="96" fill="#fff" />
            <rect x="14" y="32" width="62" height="50" rx="9" fill="#000" />
          </mask>
          <mask id={`${id}f`}>
            <rect width="96" height="96" fill="#fff" />
            <path d="M27 46 L45 59 L63 46" fill="none" stroke="#000" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          </mask>
        </defs>
        <g transform="translate(6 6) scale(0.8) translate(-18 -18)">
          <rect x="30" y="18" width="48" height="36" rx="6" fill="#4DA3FF" mask={`url(#${id}b)`} />
          <rect x="18" y="36" width="54" height="42" rx="6" fill="currentColor" mask={`url(#${id}f)`} />
        </g>
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" aria-hidden="true" className={className}>
      <rect width="96" height="96" rx="22" fill="#13233D" />
      <rect x="0.5" y="0.5" width="95" height="95" rx="21.5" fill="none" stroke="#FFFFFF" strokeOpacity="0.08" />
      <rect x="30" y="18" width="48" height="36" rx="6" fill="#4DA3FF" />
      <rect x="18" y="36" width="54" height="42" rx="6" fill="#FFFFFF" />
      <path d="M27 46 L45 59 L63 46" fill="none" stroke="#13233D" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Logo + name, set heavy and tight like the approved lockup. */
export function Wordmark({ className = "" }: { className?: string }) {
  return <span className={`text-[1.0625rem] font-extrabold tracking-[-0.03em] ${className}`}>Mailroom</span>;
}
