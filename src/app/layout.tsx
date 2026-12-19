import type { Metadata, Viewport } from "next";
import "./globals.css";
import { InlineScript } from "@/components/InlineScript";


export const metadata: Metadata = {
  title: { default: "Mailroom", template: "%s · Mailroom" },
  description: "All your business mail, sorted. Private inbox with an AI assistant.",
  applicationName: "Mailroom",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "Mailroom", statusBarStyle: "default" },
};

// Matches --bg in globals.css (light / dark)
export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f2f7" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0b0c" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning className="h-full antialiased">
      <head>
        {/* apply the saved Light / Dark choice before the first paint (no flash) */}
        <InlineScript
          html={`try{if(localStorage.getItem("sidebar")==="collapsed")document.documentElement.dataset.sidebar="collapsed";var t=localStorage.getItem("theme");if(t==="light"||t==="dark"){document.documentElement.dataset.theme=t;document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.setAttribute("content",t==="dark"?"#0b0b0c":"#f2f2f7")})}}catch(e){}`}
        />
      </head>
      <body className="min-h-full font-sans">{children}</body>
    </html>
  );
}
