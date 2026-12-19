import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth/session";
import { readClient } from "@/lib/mcp/oauth";
import { decide } from "./actions";

export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const p = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");

  const user = await getUser();
  if (!user) {
    const here = `/oauth/authorize?${new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === "string"))}`;
    redirect(`/login?next=${encodeURIComponent(here)}`);
  }
  if (!user.totpEnabled) redirect("/setup/totp");

  const client = await readClient(p("client_id"));
  const problem =
    !client ? "Unknown app. Remove the connector and add it again."
    : !client.redirectUris.includes(p("redirect_uri")) ? "Redirect URI does not match this app."
    : p("response_type") !== "code" ? "Unsupported response_type."
    : !p("code_challenge") || (p("code_challenge_method") || "plain") !== "S256" ? "PKCE (S256) is required."
    : null;
  if (problem || !client) return <p className="text-sm text-danger">{problem}</p>;

  const requested = p("scope").split(" ").find((s) => ["read", "draft", "send", "manage"].includes(s)) ?? "draft";
  const scopes = [
    { v: "read", label: "Read mail, tasks and contacts only" },
    { v: "draft", label: "Read, and write drafts, tasks and follow-ups" },
    ...(user.role === "owner"
      ? [
          { v: "send", label: "Read, draft and send replies" },
          { v: "manage", label: "Full control: also billing, new mail, delete and clean up, settings" },
        ]
      : []),
  ];

  return (
    <form action={decide} className="space-y-4">
      <h1 className="text-xl font-bold tracking-tight">Connect {client.name}</h1>
      <p className="text-sm text-muted">
        <b>{client.name}</b> wants to use your inbox as <b>{user.email}</b>. You can revoke it any time on the Agents page.
      </p>
      {["client_id", "redirect_uri", "state", "code_challenge"].map((k) => (
        <input key={k} type="hidden" name={k} value={p(k)} />
      ))}
      <fieldset className="space-y-2">
        {scopes.map((s) => (
          <label key={s.v} className="flex items-center gap-2 text-sm">
            <input type="radio" name="scope" value={s.v} defaultChecked={s.v === requested || (["send", "manage"].includes(requested) && user.role !== "owner" && s.v === "draft")} />
            {s.label}
          </label>
        ))}
      </fieldset>
      <div className="flex gap-2">
        <button className="btn flex-1" name="decision" value="allow">Allow</button>
        <button className="btn flex-1" name="decision" value="deny" formNoValidate>Deny</button>
      </div>
    </form>
  );
}
