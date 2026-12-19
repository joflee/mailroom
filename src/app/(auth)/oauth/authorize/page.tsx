import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth/session";
import { knownHost, readClient, redirectAllowed, redirectHost } from "@/lib/mcp/oauth";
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
    : !redirectAllowed(p("redirect_uri")) ? "This server does not allow connections from this app."
    : p("response_type") !== "code" ? "Unsupported response_type."
    : !p("code_challenge") || (p("code_challenge_method") || "plain") !== "S256" ? "PKCE (S256) is required."
    : null;
  if (problem || !client) return <p className="text-sm text-danger">{problem}</p>;

  // the app may ask for more, but send / manage are never pre-selected: the owner has to pick them on purpose
  const asked = p("scope").split(" ").find((s) => ["read", "draft", "send", "manage"].includes(s)) ?? "draft";
  const requested = asked === "read" ? "read" : "draft";
  const host = redirectHost(p("redirect_uri"));
  const known = knownHost(host);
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
        An app calling itself <b>{client.name}</b> wants to use your inbox as <b>{user.email}</b>. You can revoke it any time on the Agents page.
      </p>
      <div className={`rounded-lg border p-3 text-sm ${known ? "border-line" : "border-warn-fg/40 bg-warn-bg text-warn-fg"}`}>
        Access will be handed to <b className="break-all">{host}</b>.
        {!known && (
          <span className="mt-1 block">
            This is not a known AI app. The name above is chosen by the app itself: only allow this if you started this connection yourself and recognise <b>{host}</b>.
          </span>
        )}
      </div>
      {asked !== requested && (
        <p className="text-sm text-muted">
          The app asked for <b>{asked}</b> access. Choose it below only if it needs that.
        </p>
      )}
      {["client_id", "redirect_uri", "state", "code_challenge"].map((k) => (
        <input key={k} type="hidden" name={k} value={p(k)} />
      ))}
      <fieldset className="space-y-2">
        {scopes.map((s) => (
          <label key={s.v} className="flex items-center gap-2 text-sm">
            <input type="radio" name="scope" value={s.v} defaultChecked={s.v === requested} />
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
