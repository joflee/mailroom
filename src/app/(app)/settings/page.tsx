import Link from "next/link";
import { SETTINGS_TABS as TABS } from "@/components/settings/sections";
import { Select } from "@/components/ui/Select";
import { requireOwner } from "@/lib/auth/session";
import {
  getAiConfig,
  getBillingReaderSetting,
  getMailPrefs,
  maskKey,
  UNDO_CHOICES,
} from "@/lib/settings";
import { PageHeader } from "@/components/PageHeader";
import { AiSettingsForm, InvoiceReaderForm } from "@/components/AiSettingsForm";
import { EnablePush } from "@/components/EnablePush";
import {
  removeKey,
  saveMailPrefs,
  setFeature,
  setTracking,
  sortUnsortedNow,
} from "./actions";
import { ThemeSwitch } from "@/components/ThemeSwitch";
import { UnblockButton } from "@/components/actions/SenderTools";
import { listRules } from "@/lib/blocking";
import { formatWhen, SORT_WINDOW_DAYS } from "@/components/labels";
import { publicAppUrl, trackingEnabled } from "@/lib/tracking";
import { db, schema } from "@/db";
import { eq, sql } from "drizzle-orm";
import { featureStates } from "@/lib/features";

export default async function SettingsPage({
  searchParams,
}: PageProps<"/settings">) {
  await requireOwner();
  const sp = await searchParams;
  const tab = TABS.some((t) => t.key === sp.tab)
    ? (sp.tab as string)
    : "general";
  const cfg = await getAiConfig(true);
  const billingReader = await getBillingReaderSetting();
  const prefs = await getMailPrefs();
  const inboxes = await db
    .select({
      id: schema.accounts.id,
      label: sql<string>`coalesce(${schema.accounts.nickname}, ${schema.accounts.email})`,
    })
    .from(schema.accounts)
    .where(eq(schema.accounts.status, "ok"))
    .orderBy(schema.accounts.sortOrder, schema.accounts.email);
  const [{ n: unsorted }] = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from messages m left join classifications c on c.message_id = m.id
    where c.message_id is null and m.is_outgoing = false and m.blocked = false and m.source is distinct from 'harvest' and m.received_at > now() - make_interval(days => ${SORT_WINDOW_DAYS})`);

  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader
        title="Settings"
        subtitle={TABS.find((t) => t.key === tab)?.hint}
      />

      <div>
        <div className="space-y-4">
          {tab === "general" && (
            <>
              <section className="card p-4 md:p-5">
                <h2 className="text-base font-semibold">Look</h2>
                <p className="mt-0.5 mb-3 text-sm text-muted">
                  Light, dark, or follow this device. Saved on this device.
                </p>
                <ThemeSwitch />
              </section>

              <section className="card p-4 md:p-5">
                <h2 className="text-base font-semibold">Sending</h2>
                <form
                  action={saveMailPrefs}
                  className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
                >
                  <div>
                    <label className="label" htmlFor="undoSeconds">
                      Undo Send
                    </label>
                    <Select
                      id="undoSeconds"
                      name="undoSeconds"
                      defaultValue={String(prefs.undoSeconds)}
                      options={UNDO_CHOICES.map((n) => ({
                        value: String(n),
                        label:
                          n === 0
                            ? "Off — send right away"
                            : `${n} seconds to undo`,
                      }))}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="defaultFrom">
                      New mail is sent from
                    </label>
                    <Select
                      id="defaultFrom"
                      name="defaultFrom"
                      defaultValue={prefs.defaultFrom ?? ""}
                      options={[
                        { value: "", label: "First business inbox" },
                        ...inboxes.map((i) => ({
                          value: i.id,
                          label: i.label,
                        })),
                      ]}
                    />
                  </div>
                  <button className="btn">Save</button>
                </form>
                <p className="mt-2 text-xs text-faint">
                  You can still pick another inbox on each new mail. Replies
                  always go from the inbox the mail came to.
                </p>
              </section>
            </>
          )}
          {tab === "notifications" && (
            <>
              <section className="card p-4 md:p-5">
                <h2 className="text-base font-semibold">Notifications</h2>
                <p className="mt-0.5 mb-4 text-sm text-muted">
                  Alerts on this device. Choose which mail notifies you for each
                  inbox on the Accounts page (important only, all new mail, or
                  off).
                </p>
                <EnablePush publicKey={process.env.VAPID_PUBLIC_KEY ?? ""} />
              </section>
              <p className="px-1 text-sm text-muted">
                Choose which inbox notifies you (important only, all new mail,
                or off) on the{" "}
                <Link
                  href="/accounts"
                  className="font-medium text-accent hover:underline"
                >
                  Inboxes
                </Link>{" "}
                page.
              </p>
            </>
          )}
          {tab === "ai" && (
            <>
              <section className="card p-4 md:p-5">
                <h2 className="text-base font-semibold">AI</h2>
                <p className="mt-0.5 mb-4 text-sm text-muted">
                  Used for sorting new mail, writing replies, smart search, and
                  the AI agents connection.
                </p>
                <AiSettingsForm
                  masked={maskKey(cfg.anthropicKey)}
                  source={cfg.source.anthropicKey}
                  classifyModel={cfg.classifyModel}
                  draftModel={cfg.draftModel}
                  voyageMasked={maskKey(cfg.voyageKey)}
                />
                {cfg.anthropicKey && unsorted > 0 && (
                  <form
                    action={sortUnsortedNow}
                    className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-surface-2 px-3 py-2.5"
                  >
                    <span className="flex-1 text-sm text-muted">
                      {unsorted} mails from the last 90 days are not sorted yet.
                      New mail is sorted on arrival; older ones are picked up
                      every 10 minutes.
                    </span>
                    <button className="btn-ghost text-[0.8125rem]">
                      Sort {unsorted} now
                    </button>
                  </form>
                )}
                {cfg.source.anthropicKey === "settings" && (
                  <form
                    action={removeKey}
                    className="mt-3 border-t border-line pt-3"
                  >
                    <input
                      type="hidden"
                      name="which"
                      value="anthropic_api_key"
                    />
                    <button className="text-sm font-medium text-danger hover:underline">
                      Remove saved Anthropic key
                    </button>
                  </form>
                )}
                <div className="mt-4 border-t border-line pt-4">
                  <InvoiceReaderForm
                    value={billingReader}
                    hasKey={!!cfg.anthropicKey}
                  />
                </div>
              </section>
            </>
          )}
          {tab === "blocked" && <BlockedList />}
          {tab === "features" && <FeatureList />}
          {tab === "privacy" && (
            <>
              <section className="card p-4 md:p-5">
                <h2 className="text-base font-semibold">Read status</h2>
                <p className="mt-0.5 mb-3 text-sm text-muted">
                  Know when a customer opens your mail (mail lists, the mail
                  itself, Sent page + notification). It adds an invisible 1×1
                  image to the customer&apos;s copy only, so opening your own
                  sent mail doesn&apos;t count (Gmail accounts: Gmail keeps the
                  image in your Sent copy too). Not 100% exact: Apple Mail loads
                  images by itself (shown as &quot;Maybe seen&quot;, no
                  notification), and people who block images never show as
                  seen. Mail that also goes to one of your own inboxes is not
                  tracked.
                  {!publicAppUrl() &&
                    " It starts working once the app runs on mail.example.com."}
                </p>
                <form action={setTracking} className="flex items-center gap-3">
                  <input
                    type="hidden"
                    name="on"
                    value={(await trackingEnabled()) ? "0" : "1"}
                  />
                  <span
                    className={`chip ${(await trackingEnabled()) ? "bg-ok-soft text-ok" : "bg-surface-2 text-muted"}`}
                  >
                    {(await trackingEnabled()) ? "On" : "Off"}
                  </span>
                  <button className="btn-ghost text-[0.8125rem]">
                    {(await trackingEnabled()) ? "Turn off" : "Turn on"}
                  </button>
                </form>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Blocked ("Never show") and muted (unsubscribed) senders and domains, newest first. */
async function BlockedList() {
  const rules = await listRules();
  const blocked = rules.filter((r) => r.mode === "block");
  const muted = rules.filter((r) => r.mode !== "block");
  const Row = ({ r }: { r: (typeof rules)[number] }) => (
    <li className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{r.scope === "domain" ? `Everyone at ${r.value}` : r.value}</p>
        <p className="text-xs text-faint">since {formatWhen(r.createdAt)}</p>
      </div>
      <UnblockButton ruleId={r.id} label={`${r.mode === "block" ? "Blocked" : "Muted"} ${r.value}`} />
    </li>
  );
  return (
    <>
      <section className="card p-4 md:p-5">
        <h2 className="text-base font-semibold">Blocked</h2>
        <p className="mt-0.5 mb-2 text-sm text-muted">
          Never shown anywhere. New mail from them is marked read and archived in Gmail, and AI skips it (no tasks, no alerts). Nothing is deleted:
          Smart search still finds it. To block someone, open one of their mails and tap <b>Never show</b>.
        </p>
        {blocked.length ? (
          <ul className="divide-y divide-line">
            {blocked.map((r) => (
              <Row key={r.id} r={r} />
            ))}
          </ul>
        ) : (
          <p className="py-2 text-sm text-faint">Nobody blocked yet.</p>
        )}
      </section>
      {muted.length > 0 && (
        <section className="card p-4 md:p-5">
          <h2 className="text-base font-semibold">Muted (unsubscribed)</h2>
          <p className="mt-0.5 mb-2 text-sm text-muted">Their mail goes quietly to Promotions, without notifications.</p>
          <ul className="divide-y divide-line">
            {muted.map((r) => (
              <Row key={r.id} r={r} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** on/off switch per background feature (src/lib/features.ts). Off = its automatic jobs stop. */
async function FeatureList() {
  const features = await featureStates();
  return (
    <section className="card p-4 md:p-5">
      <h2 className="text-base font-semibold">Background features</h2>
      <p className="mt-0.5 mb-3 text-sm text-muted">
        Turn off what you don&apos;t use, so the server does less work. Only the automatic work stops; anything you
        start yourself (for example on the Billing or Contacts page) still runs. Changes apply within a minute.
      </p>
      <ul className="divide-y divide-line">
        {features.map((f) => (
          <li key={f.key} className="flex items-start gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{f.label}</p>
              <p className="text-xs text-muted">{f.hint}</p>
            </div>
            <form action={setFeature} className="flex shrink-0 items-center gap-2">
              <input type="hidden" name="key" value={f.key} />
              <input type="hidden" name="on" value={f.on ? "0" : "1"} />
              <span className={`chip ${f.on ? "bg-ok-soft text-ok" : "bg-surface-2 text-muted"}`}>{f.on ? "On" : "Off"}</span>
              <button className="btn-ghost text-[0.8125rem]">{f.on ? "Turn off" : "Turn on"}</button>
            </form>
          </li>
        ))}
      </ul>
    </section>
  );
}
