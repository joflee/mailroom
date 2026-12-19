import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // App is fully private and per-request (session + live inbox), so we use the
  // classic dynamic rendering model instead of Cache Components.
  cacheComponents: false,
  output: "standalone",
  // no "./docs/**" exclude here: Next would match it against node_modules/googleapis/build/src/apis/docs and break every page that loads googleapis
  // stored attachments/uploads live in FILES_DIR at runtime; never trace them into the build
  outputFileTracingExcludes: { "*": ["./files/**", "./backups/**", "./.next-ui/**"] },
  // local OCR (finder/ocr.ts) loads tesseract.js with webpackIgnore and finds its files by path, so the tracer can't see
  // them: ship the library (with its nested node-fetch@2), its wasm core, its runtime deps and the English model
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/tesseract.js/**/*",
      "./node_modules/tesseract.js-core/**/*",
      "./node_modules/@tesseract.js-data/eng/4.0.0_best_int/**/*",
      "./node_modules/bmp-js/**/*",
      "./node_modules/idb-keyval/**/*",
      "./node_modules/is-electron/**/*",
      "./node_modules/is-url/**/*",
      "./node_modules/regenerator-runtime/**/*",
      "./node_modules/wasm-feature-detect/**/*",
      "./node_modules/zlibjs/**/*",
    ],
  },
  // lets a second local dev server (UI test data) run beside the main one
  distDir: process.env.NEXT_DIST_DIR || ".next",
  serverExternalPackages: ["pg-boss", "@node-rs/argon2", "postgres", "isomorphic-dompurify", "jsdom", "web-push", "googleapis", "unpdf", "mammoth", "@modelcontextprotocol/sdk", "imapflow", "nodemailer", "mailparser", "exceljs"],
  poweredByHeader: false,
  // dev only: let other devices on the LAN load dev assets (hostname of APP_URL when it isn't localhost)
  allowedDevOrigins: (() => {
    try {
      const host = new URL(process.env.APP_URL ?? "").hostname;
      return host && host !== "localhost" ? [host] : [];
    } catch {
      return [];
    }
  })(),
  // going Back to the list is instant (client cache); any action calls router.refresh, which clears it
  experimental: { staleTimes: { dynamic: 30 } },
  turbopack: {
    root: process.cwd(),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
