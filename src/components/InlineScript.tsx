"use client";

/**
 * Must be a Client Component: as a Server Component `typeof window` is always "undefined", so the client
 * would get type="text/javascript" from the RSC payload and React warns again.
 *
 * A <script> that runs during HTML parsing (before first paint) without React's dev warning
 * "Encountered a script tag while rendering React component".
 * Server HTML gets type="text/javascript" so the browser runs it; on the client React renders
 * type="text/plain" (scripts never run there anyway) and suppressHydrationWarning keeps the DOM as is.
 * Pattern from node_modules/next/dist/docs/01-app/02-guides/preventing-flash-before-hydration.md
 */
export function InlineScript({ html }: { html: string }) {
  return (
    <script
      type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
