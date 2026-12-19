// fixed rules for app-store and server / ops mail (IT services company). Runs before the AI sorter:
// no AI cost, instant, predictable. Returns null for anything it does not recognise (the AI then sorts it).

export type DevAlert = {
  category: "support" | "promotion" | "order";
  priority: "urgent" | "today" | "later";
  summary: string;
  /** a to-do to open (deduplicated against open tasks) */
  task?: { title: string; due: string | null };
  /** open tasks whose title starts with one of these prefixes AND contains `subject` get ticked done */
  resolve?: { prefixes: string[]; subject: string; note: string };
};

type Mail = { fromEmail: string | null; subject: string | null; body: string; receivedAt: Date };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** "by December 7th", "December 14, 2022", "on 3/13/24", "2026-12-14" → YYYY-MM-DD (null when none) */
export function findDate(text: string, now: Date): string | null {
  let m = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?/i);
  if (m) {
    const month = MONTHS.indexOf(m[1].toLowerCase());
    let year = m[3] ? Number(m[3]) : now.getUTCFullYear();
    let d = new Date(Date.UTC(year, month, Number(m[2])));
    if (!m[3] && d.getTime() < now.getTime() - 180 * 86400e3) d = new Date(Date.UTC(++year, month, Number(m[2])));
    return iso(d);
  }
  m = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{2}|20\d{2})\b/); // cPanel: M/D/YY
  if (m) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return iso(new Date(Date.UTC(year, Number(m[1]) - 1, Number(m[2]))));
  }
  return null;
}

const clean = (s: string) => s.replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 80);

/** app name: "(MyApp: Expense Tracker)", "app, MyApp: Expense Tracker,", "your MyApp (iOS) submission", "App Name: X" */
function appName(subject: string, body: string) {
  const s =
    subject.match(/\(([^()]{2,80})\)\s*$/)?.[1] ??
    subject.match(/\bapp,\s*(.+?),\s*is\b/i)?.[1] ??
    subject.match(/\byour\s+(.+?)\s+\((?:iOS|macOS|tvOS|visionOS|watchOS)\)/i)?.[1] ??
    body.match(/Your update to (.+?), created on/i)?.[1] ??
    body.match(/App Name:\s*(.+?)(?:\s{2,}|\n|Best regards|$)/i)?.[1] ??
    body.match(/\bApp(?: name)?:\s*([^\n]{2,60})/i)?.[1];
  return s ? clean(s.replace(/^["“]|["”]$/g, "")) : null;
}

const STORE_FIX = ["Fix Google Play issue", "Fix App Store issue"];

export function detectDevAlert(mail: Mail): DevAlert | null {
  const from = (mail.fromEmail ?? "").toLowerCase();
  const subject = mail.subject ?? "";
  const body = mail.body.slice(0, 6000);
  const text = `${subject}\n${body}`;
  const due = () => findDate(subject, mail.receivedAt) ?? findDate(body.slice(0, 1500), mail.receivedAt);

  // ---------- Google Play Console ----------
  if (/@google\.com$/.test(from) && /play/.test(from)) {
    if (/\[important notice\]|policy update|annual reminder|tax|pricing changes|ptc selections|invited you/i.test(subject)) {
      return { category: "promotion", priority: "later", summary: `Google Play notice: ${clean(subject)}` };
    }
    if (/action (required|needed)|not compliant|rejected|removed|suspended|issue with your|target api level|resolve the issue|required actions|policy violation|declaration/i.test(subject)) {
      const app = appName(subject, body) ?? "your app";
      return {
        category: "support",
        priority: "urgent",
        summary: `Google Play: ${clean(subject)}`,
        task: { title: `${STORE_FIX[0]}: ${app}${/target api/i.test(subject) ? " (target API level)" : ""}`, due: due() },
      };
    }
    if (/is (now )?live|has been (approved|published)|update (is )?(live|approved|published)|now available on google play/i.test(text)) {
      const app = appName(subject, body);
      return {
        category: "order",
        priority: "later",
        summary: `Google Play: ${app ?? "app"} update approved / live`,
        ...(app ? { resolve: { prefixes: [STORE_FIX[0]], subject: app, note: clean(subject) } } : {}),
      };
    }
  }

  // ---------- App Store Connect / App Review ----------
  if (/@([a-z0-9-]+\.)*apple\.com$/.test(from)) {
    const app = appName(subject, body);
    const rejected = /rejected|not (been )?approved|we noticed (an|one or more) issue|guideline \d|issues? (with|in) your submission|removed from (sale|the app store)|will be removed|metadata rejected|binary rejected/i;
    if (rejected.test(text) && /review|app store|submission|guideline/i.test(text)) {
      return {
        category: "support",
        priority: "urgent",
        summary: `App Store review issue: ${app ?? clean(subject)}`,
        task: { title: `${STORE_FIX[1]}: ${app ?? "app"} (review rejected)`, due: null },
      };
    }
    if (/ready for (distribution|sale)|eligible for distribution|has been approved/i.test(text) && /app|submission/i.test(text)) {
      return {
        category: "order",
        priority: "later",
        summary: `App Store: ${app ?? "app"} approved, ready for distribution`,
        ...(app ? { resolve: { prefixes: [STORE_FIX[1]], subject: app, note: clean(subject) } } : {}),
      };
    }
    if (/is now "?(in review|waiting for review|ready for review|processing)|completed processing|is ready to test|app analytics weekly summary|financial reports are now available/i.test(subject)) {
      return { category: "promotion", priority: "later", summary: `App Store Connect: ${clean(subject)}` };
    }
  }

  // ---------- Firebase (Crashlytics, App Distribution, security) ----------
  if (/^firebase.*@google\.com$/.test(from)) {
    if (/is ready to test/i.test(subject)) return { category: "promotion", priority: "later", summary: `Firebase build: ${clean(subject)}` };
    if (/trending stability|velocity alert|new fatal issue|regressed issue|crash/i.test(subject)) {
      const app = subject.match(/-\s*(?:android|ios)\s+(\S+)\s*$/i)?.[1] ?? subject.match(/for\s+(.+)$/i)?.[1] ?? "app";
      return {
        category: "support",
        priority: "today",
        summary: `Crashlytics: ${clean(subject)}`,
        task: { title: `Look into crashes in ${clean(app)} (Crashlytics)`, due: null },
      };
    }
    if (/security patch|\[act now\]|urgent/i.test(subject)) {
      return { category: "support", priority: "today", summary: `Firebase: ${clean(subject)}`, task: { title: `Firebase: ${clean(subject)}`, due: due() } };
    }
  }

  // ---------- Uptime monitors ----------
  if (/uptimerobot|betteruptime|betterstack|pingdom|statuscake|hetrixtools|freshping|cronitor|healthchecks\.io|uptime\.com|updown\.io|instatus|statuspage/.test(from)) {
    const name = clean(subject.replace(/^(\[[^\]]*\]\s*)+/, "").replace(/\b(monitor|is|currently|now|down|up|alert)\b/gi, " ")).replace(/^[\s:|–-]+|[\s:|–-]+$/g, "") || "site";
    if (/\b(down|outage|unreachable|failed|incident (started|opened|created))\b/i.test(subject)) {
      return { category: "support", priority: "urgent", summary: `DOWN: ${clean(subject)}`, task: { title: `Check outage: ${name}`, due: iso(mail.receivedAt) } };
    }
    if (/\b(up|back up|recovered|resolved|operational)\b/i.test(subject)) {
      return { category: "promotion", priority: "later", summary: `Back up: ${clean(subject)}`, resolve: { prefixes: ["Check outage"], subject: name, note: clean(subject) } };
    }
  }

  // ---------- SSL certificates ----------
  const certSender = /cpanel|letsencrypt|zerossl|sectigo|digicert|cloudflare|godaddy|namecheap|hostinger|certbot|whm|plesk/.test(from);
  if (/autossl|\bssl\b|\btls\b|https/i.test(subject) || (certSender && /certificate/i.test(subject))) {
    const host = subject.match(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})(?=:|\s|$)/i)?.[1]?.toLowerCase() ?? subject.match(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})/i)?.[1]?.toLowerCase();
    if (/expir|reduced (ssl )?coverage|renewal failed|failed to renew|could not renew/i.test(subject)) {
      return {
        category: "support",
        priority: "today",
        summary: `SSL: ${clean(subject)}`,
        task: { title: `Renew SSL certificate for ${host ?? "site"}`, due: due() },
      };
    }
    if (host && /installed|renewed|issued/i.test(subject)) {
      return { category: "promotion", priority: "later", summary: `SSL: ${clean(subject)}`, resolve: { prefixes: ["Renew SSL certificate"], subject: host, note: clean(subject) } };
    }
  }

  // ---------- Domains ----------
  if (/domain/i.test(subject) && /expir|renewals? failed|auto-renew(al)?s? failed|renew (your|now)|grace period|redemption|final renewal/i.test(subject)) {
    const failed = /failed|expired|grace|redemption|final/i.test(subject) || /past expiration/i.test(body);
    const own = from.split("@")[1]?.split(".").slice(-2).join(".") ?? "";
    const skip = new Set([own, "cloudflare.com", "godaddy.com", "namecheap.com", "hostinger.com", "google.com", "gmail.com", "bigrock.in", "porkbun.com"]);
    const dom = [...text.matchAll(/\b((?:[a-z0-9-]+\.)+(?:com|in|co\.in|net|org|io|app|dev|ai|co|biz|info|xyz|tech|store|online|site))\b/gi)]
      .map((x) => x[1].toLowerCase())
      .find((d) => !skip.has(d.split(".").slice(-2).join(".")) && !/^(www|dash|mail|email|support)\./.test(d));
    return {
      category: "support",
      priority: failed ? "urgent" : "today",
      summary: `Domain: ${clean(subject)}`,
      task: { title: `Renew domain ${dom ?? "(see mail)"}${failed ? " (renewal failed / expired)" : ""}`, due: due() },
    };
  }

  // ---------- CI / deploys / scheduled scripts ----------
  const ciSender = /gitlab|github|vercel|netlify|codemagic|bitrise|expo\.dev|circleci|travis|bitbucket|render\.com|railway|apps-scripts|jenkins|buildkite/.test(from);
  if (ciSender) {
    if (/pipeline (failed|has failed)|failed pipeline|build failed|run failed|workflow.*failed|deploy(ment)? (failed|error)|summary of failures|failed to (build|deploy)|build (errored|error)/i.test(subject)) {
      const what = clean(subject.replace(/^(re:\s*)?/i, "").replace(/^summary of failures for\s+/i, "")).slice(0, 70);
      return { category: "support", priority: "today", summary: `CI failure: ${what}`, task: { title: /apps script/i.test(what) ? `Fix failing ${what}` : `Fix CI failure: ${what}`, due: null } };
    }
    if (/pipeline (fixed|succeeded|passed)|deploy(ment)? (succeeded|ready|live)|build (succeeded|passed|fixed)/i.test(subject)) {
      return { category: "promotion", priority: "later", summary: `CI ok: ${clean(subject)}` };
    }
  }
  return null;
}
