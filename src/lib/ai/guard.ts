/**
 * Deterministic checks for a company's hard rules, run on every draft and again before sending.
 * The model is told the rules too; this is the safety net.
 */
export type RuleWarning = { rule: string; match: string };

// catch credentials pasted into a mail (API keys, private keys, passwords) before it is sent.
// Always on: e-mailing a live secret is never intended; the sender can still override.
const SECRETS: [string, RegExp][] = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["AWS access key", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["API key / token", /\b(sk-(ant-|proj-)?[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|glpat-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35})\b/],
  ["password in a URL", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{3,}@[^\s]+/i],
  ["password", /\b(password|passwd|pwd|passcode)\s*[:=]\s*(?=\S*[\d!@#$%^&*])\S{6,}/i],
  ["secret in .env style", /\b[A-Z0-9_]*(SECRET|TOKEN|API_KEY|PASSWORD)[A-Z0-9_]*\s*=\s*\S{8,}/],
];

/** shows enough to find it in the text, not the whole secret */
const mask = (s: string) => (s.length <= 12 ? s.slice(0, 4) + "…" : s.slice(0, 8) + "…" + s.slice(-2));

export function checkHardRules(hardRules: string, text: string): RuleWarning[] {
  const out: RuleWarning[] = [];
  void hardRules; // free-text rules are enforced by the model prompt; secrets are checked regardless
  for (const [what, re] of SECRETS) {
    const m = text.match(re);
    if (m) out.push({ rule: `Never e-mail credentials (${what})`, match: mask(m[0]) });
  }
  return out;
}
