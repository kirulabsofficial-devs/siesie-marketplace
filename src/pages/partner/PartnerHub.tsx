import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { CheckIcon, CopyIcon, HandshakeIcon, InfoIcon, ShareNetworkIcon } from "@phosphor-icons/react";
import { BRAND, MOMO_NETWORKS, SERVICES } from "../../config";
import { Button, EmptyState, Field, LinkButton, PageHeader, StatCard, Tile } from "../../components/ui";
import { useAction, useToast } from "../../components/Toast";
import { myPartner, savePartnerPayout, useRemote, type PartnerHub as Hub, type PartnerPayout } from "../../data/partners";
import { signOut, useDb, useSessionState } from "../../data/store";
import type { MomoNetwork, VerificationStatus } from "../../data/types";
import { LIVE_BACKEND } from "../../data/runtime";
import { cn } from "../../lib/cn";
import { ago, date, money, moneyShort, plural } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { verifyMeUrl } from "../../lib/partnerApplication";
import { generateQrSvg } from "../../lib/qr";
import { normalizePhone } from "../../lib/validation";
import { partnerInviteUrl, partnerInviteWhatsAppUrl } from "../../lib/workerReferrals";
import "../../styles/partner.css";

const LOGIN = "/login?as=customer&next=/partner/hub";

/** A Partner Manager's own page. Any signed-in account can open it: the server decides whose partner page it is. */
export function PartnerHub() {
  useTitle("Your partner page · Siesie");
  const session = useDb((d) => d.session);
  const { ready } = useSessionState();
  if (!ready) return <p className="session-loading" role="status">Opening your partner page…</p>;
  if (!session) return <Navigate to={LOGIN} replace />;
  return <HubData key={session.userId} />;
}

function HubData() {
  const { data, error, reload, setData } = useRemote(myPartner);
  if (!data) {
    return error
      ? <div className="session-loading" role="alert">{error}<button className="message-link" onClick={() => void reload()}>Try again</button></div>
      : <p className="session-loading" role="status">Opening your partner page…</p>;
  }
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
      {data.partner ? <HubPage hub={data.partner} onSaved={setData} /> : <NotAPartner application={data.application} />}
    </div>
  );
}

function NotAPartner({ application }: { application: { status: "new" | "approved" | "declined"; at: string } | null }) {
  const waiting = application?.status === "new";
  return (
    <EmptyState
      icon={<HandshakeIcon size={32} weight="duotone" />}
      title={waiting ? "We have your application" : application?.status === "declined" ? "Your application wasn't approved" : "This account isn't a partner account"}
      body={waiting
        ? `You applied on ${date(application.at)}. We verify you by phone or on WhatsApp. If you are approved, this page opens with your link.`
        : application?.status === "declined"
          ? "The reason is in the email we sent you. You're welcome to apply again if things have changed."
          : "If you were approved as a Partner Manager, log in with the email address you applied with."}
      action={waiting ? <LinkButton to={verifyMeUrl()} target="_blank" rel="noopener noreferrer">Verify on WhatsApp</LinkButton> : (
        <div className="flex flex-wrap justify-center gap-2">
          <LinkButton to="/partner/apply">Apply to be a partner</LinkButton>
          {!application && <Button variant="secondary" onClick={() => void signOut()}>Use another account</Button>}
        </div>
      )}
    />
  );
}

function HubPage({ hub, onSaved }: { hub: Hub; onSaved: (next: { partner: Hub | null; application: null }) => void }) {
  const verified = hub.workers.filter((w) => w.verification === "verified").length;
  return (
    <>
      <PageHeader title={hub.businessName} lead={`Siesie Partner Manager · ${hub.area}`} />

      {hub.status === "paused" && (
        <p role="status" className="mb-5 flex items-start gap-2.5 rounded-[var(--radius-tile)] border border-kiln/30 bg-kiln-wash p-4 text-sm font-bold text-kiln-deep">
          <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>Your partnership is paused, so new sign-ups and jobs don't count at the moment. Anything already due is still yours. <a className="underline" href={`mailto:${BRAND.supportEmail}`}>Talk to us</a>.</span>
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Due to you" value={money(hub.due)} note={hub.payout || hub.due === 0 ? "Sent every month" : "Add your MoMo details below"} />
        <StatCard label="Paid so far" value={money(hub.paid)} note={hub.payments[0] ? `Last sent ${date(hub.payments[0].at)}` : "Nothing sent yet"} />
        <StatCard label="Workers you brought" value={String(hub.workers.length)} note={hub.waitlisted ? `${hub.waitlisted} more on the waitlist` : undefined} />
        <StatCard label="Verified and taking jobs" value={String(verified)} note={`${hub.sharePct}% of our commission is yours`} />
      </div>

      <InviteCard hub={hub} />

      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:items-start">
        <Workers hub={hub} />
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
          <Earnings hub={hub} />
          <PayoutForm hub={hub} onSaved={onSaved} />
        </div>
      </div>
    </>
  );
}

function InviteCard({ hub }: { hub: Hub }) {
  const url = partnerInviteUrl(hub.code);
  const toast = useToast();
  const [qr, setQr] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let active = true;
    generateQrSvg(url).then((svg) => { if (active) setQr(svg); }, () => undefined);
    return () => { active = false; };
  }, [url]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { toast("Copy didn't work. Press and hold the link to copy it.", "error"); }
  }
  return (
    <Tile flat id="invite" className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-6 p-5 sm:grid-cols-[208px_minmax(0,1fr)] sm:items-center sm:p-7">
      <div className="pm-qr mx-auto sm:mx-0" role="img" aria-label={`QR code for your partner link, code ${hub.code}`} dangerouslySetInnerHTML={{ __html: qr }} />
      <div className="min-w-0">
        <h2 className="display-narrow text-2xl">Sign up a worker</h2>
        <p className="mt-2 max-w-prose text-ink-soft">Let them scan this with their own phone, or send them your link. Everyone who joins with it counts as yours.</p>
        <p className="mt-4 break-all rounded-[var(--radius-tile)] border border-line bg-tile-dim px-4 py-3 text-[0.9375rem] font-bold text-ink select-all">{url.replace(/^https?:\/\//, "")}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => void copy()}>{copied ? <CheckIcon size={18} aria-hidden /> : <CopyIcon size={18} aria-hidden />}{copied ? "Copied" : "Copy link"}</Button>
          <a href={partnerInviteWhatsAppUrl(hub.code, hub.businessName)} target="_blank" rel="noopener noreferrer" className="press inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-line-strong bg-tile px-5 text-sm font-bold text-ink hover:bg-tile-dim">
            <ShareNetworkIcon size={18} aria-hidden />Share on WhatsApp
          </a>
        </div>
        <p className="mt-4 text-sm text-ink-soft">Your code is <strong className="figure text-ink">{hub.code}</strong>. Joining is free: never charge a worker to register, be verified or get jobs.</p>
      </div>
    </Tile>
  );
}

/** Where each worker stands, and what the partner can help with next. */
const NEXT: Record<VerificationStatus, { label: string; tone: string }> = {
  not_submitted: { label: "Needs to finish the ID check", tone: "text-ochre-deep" },
  pending: { label: "ID check in progress", tone: "text-ink-soft" },
  rejected: { label: "ID check needs another try", tone: "text-kiln-deep" },
  verified: { label: "Verified", tone: "text-celadon-deep" },
};

function Workers({ hub }: { hub: Hub }) {
  const [all, setAll] = useState(false);
  const shown = all ? hub.workers : hub.workers.slice(0, 8);
  return (
    <Tile flat className="p-5 sm:p-6">
      <h2 className="display-narrow text-xl">Your workers</h2>
      {hub.bonusAmount > 0 && <p className="mt-1 text-ink-soft">You get a {moneyShort(hub.bonusAmount)} bonus for each worker, once, when they have finished {moneyShort(hub.bonusAfter)} of jobs.</p>}
      {!hub.workers.length ? <p className="mt-2 text-ink-soft">No one yet. The first worker who signs up with your link appears here.</p> : (
        <ul className="mt-3">
          {shown.map((w) => (
            <li key={w.id} className="pm-row">
              <div className="min-w-0">
                <p className="truncate font-bold text-ink">{w.name}</p>
                <p className="truncate text-sm text-ink-soft">{w.services.length ? w.services.map((s) => SERVICES[s]?.label ?? s).join(", ") : `Joined ${ago(w.joinedAt)}`}</p>
                <p className={cn("text-sm font-bold", NEXT[w.verification].tone)}>{NEXT[w.verification].label}</p>
                {w.finished > 0 && !w.bonus && hub.bonusAmount > 0 && <p className="text-sm text-ink-soft">{w.finished < hub.bonusAfter ? `${moneyShort(w.finished)} of ${moneyShort(hub.bonusAfter)} towards your bonus` : "Your bonus comes with their next job"}</p>}
              </div>
              <div className="shrink-0 text-right">
                <p className="figure font-bold">{money(w.earned)}</p>
                <p className="text-sm text-ink-soft">{w.jobs ? `${plural(w.jobs, "job")}${w.bonus ? " and bonus" : ""}` : "No jobs yet"}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {hub.workers.length > 8 && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${hub.workers.length}`}</Button>}
    </Tile>
  );
}

function Earnings({ hub }: { hub: Hub }) {
  const [view, setView] = useState<"jobs" | "payments">("jobs");
  const earned = [
    ...hub.earnings.map((e) => ({ ...e, what: `${e.sharePct}% of ${money(e.commission)}` })),
    ...hub.bonuses.map((b) => ({ ...b, what: `Bonus for ${moneyShort(b.after)} of finished jobs` })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <Tile flat className="p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="display-narrow text-xl">Your earnings</h2>
        {hub.payments.length > 0 && <Button variant="ghost" size="sm" onClick={() => setView(view === "jobs" ? "payments" : "jobs")}>{view === "jobs" ? "See payments" : "See jobs"}</Button>}
      </div>
      {view === "payments" ? (
        <ul className="mt-2">
          {hub.payments.map((p) => (
            <li key={p.reference} className="pm-row">
              <div className="min-w-0"><p className="font-bold text-ink">{date(p.at, true)}</p><p className="text-sm text-ink-soft break-words">{[p.jobs && plural(p.jobs, "job"), p.bonuses && plural(p.bonuses, "bonus", "bonuses")].filter(Boolean).join(" and ")} · {p.destination}</p><p className="text-sm text-ink-soft break-all">ID {p.reference}</p></div>
              <p className="figure shrink-0 font-bold">{money(p.amount)}</p>
            </li>
          ))}
        </ul>
      ) : !earned.length ? <p className="mt-2 text-ink-soft">When one of your workers finishes a job and is paid, your share appears here.</p> : (
        <ul className="mt-2">
          {earned.slice(0, 8).map((e, i) => (
            <li key={`${e.at}-${i}`} className="pm-row">
              <div className="min-w-0"><p className="truncate font-bold text-ink">{e.worker}</p><p className="text-sm text-ink-soft">{date(e.at)} · {e.what}</p></div>
              <div className="shrink-0 text-right"><p className="figure font-bold">{money(e.amount)}</p><p className="text-sm text-ink-soft">{e.paidAt ? "Paid" : "Due"}</p></div>
            </li>
          ))}
        </ul>
      )}
    </Tile>
  );
}

function PayoutForm({ hub, onSaved }: { hub: Hub; onSaved: (next: { partner: Hub | null; application: null }) => void }) {
  const run = useAction();
  const [editing, setEditing] = useState(!hub.payout);
  const [form, setForm] = useState<PartnerPayout>(hub.payout ?? { network: "mtn", number: "", name: hub.name });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!/^0[25]\d{8}$/.test(normalizePhone(form.number))) { setError("Enter a Ghana mobile money number, like 024 123 4567."); return; }
    setBusy(true);
    if (await run(async () => { const next = await savePartnerPayout(form); onSaved({ partner: next.partner, application: null }); }, "Mobile money details saved.")) setEditing(false);
    setBusy(false);
  }
  return (
    <Tile flat className="p-5 sm:p-6">
      <h2 className="display-narrow text-xl">Where we pay you</h2>
      {!editing && hub.payout ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <div><p className="font-bold text-ink">{MOMO_NETWORKS[hub.payout.network].label} · <span className="figure">{hub.payout.number}</span></p><p className="text-sm text-ink-soft">{hub.payout.name}</p></div>
          <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>Change</Button>
        </div>
      ) : (
        <form onSubmit={save} className="mt-4 grid gap-4" noValidate>
          <Field label="Network">
            {(p) => <select {...p} className="field" value={form.network} onChange={(e) => setForm({ ...form, network: e.target.value as MomoNetwork })}>{Object.entries(MOMO_NETWORKS).map(([id, n]) => <option key={id} value={id}>{n.label}</option>)}</select>}
          </Field>
          <Field label="Mobile money number" error={error}>
            {(p) => <input {...p} className="field figure" type="tel" inputMode="tel" placeholder="024 123 4567" maxLength={20} value={form.number} onChange={(e) => { setForm({ ...form, number: e.target.value }); setError(""); }} />}
          </Field>
          <Field label="Name on the account">
            {(p) => <input {...p} className="field" maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" busy={busy} disabled={form.name.trim().length < 2}>Save details</Button>
            {hub.payout && <Button type="button" variant="ghost" onClick={() => { setForm(hub.payout!); setError(""); setEditing(false); }}>Cancel</Button>}
          </div>
        </form>
      )}
      <p className="mt-4 text-sm text-ink-soft">{LIVE_BACKEND ? "We check the name on the account before we send anything." : "Prototype: no real money is sent."} <Link to="/partner" className="font-bold text-brand underline underline-offset-2">How you earn</Link></p>
    </Tile>
  );
}
