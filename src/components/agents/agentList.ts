export type AgentDef = { key: string; name: string; mark: string; color: string; where: string; snippet: (url: string, token: string) => { lang: string; code: string }[]; note?: string };

const jsonHeaders = (url: string, token: string, urlKey = "url") =>
  JSON.stringify({ mcpServers: { "mailroom": { [urlKey]: url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);

export const AGENTS: AgentDef[] = [
  {
    key: "claude-code",
    name: "Claude Code",
    mark: "C",
    color: "#d97757",
    where: "Run once in a terminal on this computer.",
    snippet: (url, t) => [{ lang: "bash", code: `claude mcp add --scope user --transport http mailroom ${url} --header "Authorization: Bearer ${t}"` }],
  },
  {
    key: "claude-desktop",
    name: "Claude Desktop",
    mark: "C",
    color: "#d97757",
    where: "Settings → Developer → Edit config (claude_desktop_config.json), then restart Claude.",
    snippet: (url, t) => [
      {
        lang: "json",
        code: JSON.stringify({ mcpServers: { "mailroom": { command: "npx", args: ["-y", "mcp-remote", url, "--header", `Authorization: Bearer ${t}`] } } }, null, 2),
      },
    ],
    note: "Uses the small mcp-remote helper (needs Node.js) because the desktop config file only starts local servers.",
  },
  {
    key: "cursor",
    name: "Cursor",
    mark: "◆",
    color: "#111111",
    where: "Settings → MCP → Add new server, or paste into ~/.cursor/mcp.json.",
    snippet: (url, t) => [{ lang: "json", code: jsonHeaders(url, t) }],
  },
  {
    key: "codex",
    name: "Codex",
    mark: "◎",
    color: "#10a37f",
    where: "Add to ~/.codex/config.toml and set the token in your shell.",
    snippet: (url, t) => [
      { lang: "toml", code: `[mcp_servers.mailroom]\nurl = "${url}"\nbearer_token_env_var = "EMAIL_MCP_TOKEN"` },
      { lang: "bash", code: `export EMAIL_MCP_TOKEN=${t}` },
    ],
    note: "Remote (HTTP) MCP servers need a recent Codex version.",
  },
  {
    key: "antigravity",
    name: "Antigravity",
    mark: "A",
    color: "#2b2d6e",
    where: "Agent panel → MCP servers → Manage → View raw config, then add this server.",
    snippet: (url, t) => [{ lang: "json", code: jsonHeaders(url, t, "serverUrl") }],
    note: "If your version expects “url” instead of “serverUrl”, rename that key.",
  },
  {
    key: "openclaw",
    name: "OpenClaw",
    mark: "O",
    color: "#e5484d",
    where: "Add as a remote MCP server in its config.",
    snippet: (url, t) => [{ lang: "json", code: jsonHeaders(url, t) }],
    note: "Generic MCP config — check OpenClaw's docs for where it reads MCP servers.",
  },
  {
    key: "other",
    name: "Any other MCP client",
    mark: "+",
    color: "#6b7080",
    where: "Streamable HTTP MCP server with a Bearer token.",
    snippet: (url, t) => [{ lang: "text", code: `URL:    ${url}\nHeader: Authorization: Bearer ${t}` }],
  },
];
