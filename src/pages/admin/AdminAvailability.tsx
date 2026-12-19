import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { DownloadSimpleIcon, EnvelopeSimpleIcon, LockKeyIcon, ShieldCheckIcon, UserPlusIcon, UsersThreeIcon, XIcon } from "@phosphor-icons/react";
import { BRAND, SERVICES } from "../../config";
import { useDb } from "../../data/store";
import { LIVE_BACKEND } from "../../data/runtime";
import {
  inviteTeamMember, platformOverview, removeTeamInvite, setAppMode, setEarlyAccess, waitlistRows, type AppMode, type PlatformOverview,
} from "../../data/platform";
import { Button, Dialog, EmptyState, PageHeader, StatCard } from "../../components/ui";
import { useAction } from "../../components/Toast";
import { ago } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { cn } from "../../lib/cn";

const ROLE: Record<string, string> = { admin: "Admin", customer: "Customer", worker: "Pro" };
const csvCell = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;

/**
 * Application availability: whether siesie.app is open to everyone (live) or showing the
 * waitlist, who can use the app while it's in waitlist mode, and who has joined the list.
 * Every action here is checked again by siesie_platform on the server.
 */
export function AdminAvailability() {
  useTitle(`Application availability · ${BRAND.name} admin`);
  const [data, setData] = useState<PlatformOverview | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState<AppMode | null>(null);
  const run = useAction();
  const load = useCallback(async () => {
    try { setData(await platformOverview()); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't load availability. Try again."); }
  }, []);
  useEffect(() => { if (LIVE_BACKEND) void load(); }, [load]);

  if (!LIVE_BACKEND) {
    return (
      <div>
        <PageHeader title="Application availability" lead="On siesie.app this switches the site between waitlist mode and live mode." />
        <EmptyState icon={<LockKeyIcon size={32} weight="duotone" />} title="The prototype is always live." body="Waitlist mode, early access and the waitlist itself are kept by the live database, so they're managed from the admin area on siesie.app." />
      </div>
    );
  }
  if (!data) {
    return (
      <div>
        <PageHeader title="Application availability" />
        {error ? <p role="alert" className="text-kiln-deep">{error} <button className="font-bold text-brand underline" onClick={() => void load()}>Try again</button></p>
          : <p className="session-loading" role="status">Loading…</p>}
      </div>
    );
  }

  const live = data.mode === "live";
  return (
    <div>
      <PageHeader title="Application availability" lead="Choose whether siesie.app is open to everyone, or showing the waitlist while the team uses the app." />

      <section className="availability-status surface-flat" aria-labelledby="availability-mode">
        <div>
          <p className="availability-label">siesie.app is in</p>
          <h2 id="availability-mode" className={cn("availability-mode", live ? "is-live" : "is-waitlist")}><span aria-hidden />{live ? "Live mode" : "Waitlist mode"}</h2>
          <p className="availability-explain">{live
            ? "The marketplace is open to everyone: customers can sign up, browse and book, and pros can join."
            : "The public sees the waitlist and can join it. Only admins and the accounts below can sign in and use the app. New accounts need an invitation."}</p>
          <p className="availability-meta">Changed {ago(data.updatedAt)}{data.updatedBy ? ` by ${data.updatedBy}` : ""}. <Link to="/waitlist" className="font-bold text-brand hover:underline">Preview the waitlist page</Link></p>
        </div>
        <Button variant={live ? "secondary" : "primary"} onClick={() => setConfirming(live ? "waitlist" : "live")}>{live ? "Switch to waitlist mode" : "Switch to live mode"}</Button>
      </section>

      <TeamAccess data={data} reload={load} />
      <WaitlistSummary data={data} />

      <section className="mt-8" aria-labelledby="audit-h">
        <h2 id="audit-h" className="display-narrow mb-3 text-xl">Recent changes</h2>
        {data.audit.length === 0 ? <p className="text-sm text-ink-soft">Nothing changed yet.</p> : (
          <ul className="availability-audit">
            {data.audit.map((a, i) => (
              <li key={i}>
                <span className="font-bold text-ink">{describe(a)}</span>
                <span className="text-ink-soft">{a.actor ?? "An admin"} · {ago(a.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog open={!!confirming} onClose={() => setConfirming(null)} title={confirming === "live" ? "Open Siesie to the public?" : "Switch to waitlist mode?"}>
        <div className="flex flex-col gap-4">
          <p className="text-[1.0625rem] leading-relaxed">{confirming === "live"
            ? "Switching to live mode will open Siesie to the general public on siesie.app. Anyone can sign up, browse pros and book straight away."
            : "Switching to waitlist mode will restrict public access to the waitlist page. Customers and pros without early access will be signed out and can't book, message or call until Siesie is live again."}</p>
          <p className="rounded-[var(--radius-tile)] bg-grout p-3 text-sm text-ink-mid">It takes effect within a minute in every open browser, without a new release. You can switch back at any time.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant={confirming === "live" ? "primary" : "danger"} onClick={async () => {
              const target = confirming!;
              if (await run(() => setAppMode(target), target === "live" ? "Siesie is live." : "Siesie is in waitlist mode.")) { setConfirming(null); await load(); }
            }}>{confirming === "live" ? "Yes, go live" : "Yes, switch to waitlist"}</Button>
            <Button variant="ghost" onClick={() => setConfirming(null)}>Cancel</Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function describe(a: PlatformOverview["audit"][number]) {
  const d = a.details as Record<string, string | boolean>;
  if (a.action === "application_mode") return `Switched from ${d.from} mode to ${d.to} mode`;
  if (a.action === "early_access") return `${d.access ? "Gave" : "Removed"} early access ${d.access ? "to" : "from"} ${d.name}`;
  if (a.action === "team_invite") return `Invited ${d.email} to the team`;
  if (a.action === "team_uninvite") return `Withdrew the invitation to ${d.email}`;
  if (a.action === "partner_approve") return `Approved ${d.business} as a Partner Manager`;
  if (a.action === "partner_decline") return `Declined the Partner Manager application from ${d.business}`;
  if (a.action === "partner_update") return `Changed partner ${d.business}: ${d.sharePct}% share, ${d.status}`;
  if (a.action === "partner_pay") return `Recorded a payment of GH₵ ${d.amount} to partner ${d.business}`;
  if (a.action === "partner_settings") return `Set the Partner Manager share to ${d.sharePct}%, applications ${d.open ? "open" : "closed"}`;
  return a.action;
}

/** Who can use the app during the waitlist: admins always, accounts given early access, and invited emails. */
function TeamAccess({ data, reload }: { data: PlatformOverview; reload: () => Promise<void> }) {
  const run = useAction();
  const accounts = useDb((d) => [
    ...d.customers.map((c) => ({ id: c.id, name: c.name, role: "customer" })),
    ...d.workers.map((w) => ({ id: w.id, name: w.name, role: "worker" })),
  ]);
  const team = new Set(data.team.map((m) => m.id));
  const candidates = accounts.filter((a) => !team.has(a.id)).sort((a, b) => a.name.localeCompare(b.name));
  const [pick, setPick] = useState("");
  const [email, setEmail] = useState("");
  const invite = async (e: FormEvent) => {
    e.preventDefault();
    const targetEmail = email.trim().toLowerCase();
    if (await run(() => inviteTeamMember(targetEmail), `Invited ${targetEmail}. An invitation email has been queued and they can now create an account.`)) {
      setEmail("");
      await reload();
    }
  };
  const copyInviteLink = async (invitedEmail: string) => {
    const link = `${window.location.origin}/login?invite=1&email=${encodeURIComponent(invitedEmail)}`;
    await run(async () => {
      await navigator.clipboard.writeText(link);
    }, `Copied invite link for ${invitedEmail}.`);
  };
  return (
    <section className="mt-8" aria-labelledby="team-h">
      <h2 id="team-h" className="display-narrow mb-1 text-xl">Who can use Siesie during the waitlist</h2>
      <p className="mb-3 text-sm text-ink-soft">Admins always can. Give early access to team members and testers who already have an account, or invite someone new by email.</p>
      <ul className="availability-team">
        {data.team.map((m) => (
          <li key={m.id}>
            {m.role === "admin" ? <ShieldCheckIcon size={20} weight="duotone" className="text-brand" aria-hidden /> : <UsersThreeIcon size={20} weight="duotone" className="text-ink-soft" aria-hidden />}
            <span className="flex-1"><span className="font-bold text-ink">{m.name}</span> <span className="text-sm text-ink-soft">· {ROLE[m.role]}</span></span>
            {m.role === "admin" ? <span className="text-sm text-ink-faint">Always</span>
              : <Button size="sm" variant="ghost" onClick={() => void run(async () => { await setEarlyAccess(m.id, false); await reload(); }, `${m.name} no longer has early access.`)}>Remove</Button>}
          </li>
        ))}
      </ul>
      <div className="availability-forms">
        <form className="availability-row" onSubmit={async (e) => { e.preventDefault(); const who = candidates.find((c) => c.id === pick); if (who && await run(async () => { await setEarlyAccess(who.id, true); await reload(); }, `${who.name} can now use Siesie during the waitlist.`)) setPick(""); }}>
          <label htmlFor="early-access" className="sr-only">An existing account</label>
          <select id="early-access" className="field" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Choose an existing account</option>
            {candidates.map((c) => <option key={c.id} value={c.id}>{c.name} · {ROLE[c.role]}</option>)}
          </select>
          <Button type="submit" variant="secondary" disabled={!pick}><UserPlusIcon size={18} aria-hidden />Give early access</Button>
        </form>
        <form className="availability-row" onSubmit={invite}>
          <label htmlFor="team-invite" className="sr-only">Email to invite</label>
          <input id="team-invite" className="field" type="email" inputMode="email" placeholder="new.teammate@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" variant="secondary" disabled={!email.trim()}><EnvelopeSimpleIcon size={18} aria-hidden />Invite</Button>
        </form>
      </div>
      {data.invites.length > 0 && (
        <ul className="availability-invites" aria-label="Invitations">
          {data.invites.map((i) => (
            <li key={i.email}>
              <span className="flex-1 font-bold text-ink">{i.email}</span>
              <span className="text-sm text-ink-soft">{i.usedAt ? `Account created ${ago(i.usedAt)}` : `Invited ${ago(i.createdAt)}`}</span>
              {!i.usedAt && (
                <>
                  <button
                    type="button"
                    className="text-xs font-bold text-brand hover:underline"
                    onClick={() => void copyInviteLink(i.email)}
                  >
                    Copy link
                  </button>
                  <button type="button" className="availability-icon" aria-label={`Withdraw the invitation to ${i.email}`} onClick={() => void run(async () => { await removeTeamInvite(i.email); await reload(); })}><XIcon size={16} aria-hidden /></button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Who has joined: totals, what they want, where they are, and a CSV of everyone. */
function WaitlistSummary({ data }: { data: PlatformOverview }) {
  const run = useAction();
  const w = data.waitlist;
  const maxService = Math.max(1, ...w.services.map((s) => s.count));
  const maxPlace = Math.max(1, ...w.places.map((p) => p.count));
  const [rows, setRows] = useState<Awaited<ReturnType<typeof waitlistRows>> | null>(null);
  useEffect(() => { void waitlistRows(50).then(setRows).catch(() => setRows([])); }, [w.total]);
  const download = () => run(async () => {
    const all = await waitlistRows();
    const header = ["Joined", "Name", "Email", "Phone", "City", "Neighbourhood", "Joining as", "Services", "Years of experience", "Answer"];
    const lines = all.map((r) => [r.createdAt, r.name, r.email, r.phone, r.city, r.area ?? "", r.role === "customer" ? "Customer" : "Service provider", r.services.map((s) => SERVICES[s]?.label ?? s).join("; "), r.experienceYears ?? "", r.answer ?? ""].map(csvCell).join(","));
    const url = URL.createObjectURL(new Blob([[header.map(csvCell).join(","), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `siesie-waitlist-${new Date().toISOString().slice(0, 10)}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  });
  const top = useMemo(() => w.services.slice(0, 8), [w.services]);
  return (
    <section className="mt-8" aria-labelledby="waitlist-h">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="waitlist-h" className="display-narrow text-xl">The waitlist</h2>
          <p className="text-sm text-ink-soft">Everyone who has joined from the waitlist page. Each sign-up is also emailed to {BRAND.supportEmail}.</p>
        </div>
        <Button size="sm" variant="secondary" disabled={!w.total} onClick={() => void download()}><DownloadSimpleIcon size={18} aria-hidden />Download CSV</Button>
      </div>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <StatCard label="Joined" value={String(w.total)} tone="brand" />
        <StatCard label="Customers" value={String(w.customers)} tone="neutral" />
        <StatCard label="Service providers" value={String(w.providers)} tone="neutral" />
        <StatCard label="In the last 7 days" value={String(w.lastWeek)} tone="released" />
      </div>
      {w.total > 0 && (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div className="surface-flat p-4 sm:p-5">
            <h3 className="font-bold text-ink">Services people want</h3>
            <ul className="insight-bars" aria-label="Services chosen on the waitlist">
              {top.map((s) => <li key={s.service} title={`${SERVICES[s.service]?.label}: ${s.count}`}><span className="insight-bar-name">{SERVICES[s.service]?.label ?? s.service}</span><span className="insight-bar-track" aria-hidden><span className="insight-bar" style={{ width: `${Math.max(2, (s.count / maxService) * 100)}%` }} /></span><span className="insight-bar-value figure">{s.count}</span></li>)}
            </ul>
          </div>
          <div className="surface-flat p-4 sm:p-5">
            <h3 className="font-bold text-ink">Where they are</h3>
            <ul className="insight-bars" aria-label="Where waitlist sign-ups are">
              {w.places.map((p) => <li key={p.place} title={`${p.place}: ${p.count}`}><span className="insight-bar-name">{p.place}</span><span className="insight-bar-track" aria-hidden><span className="insight-bar" style={{ width: `${Math.max(2, (p.count / maxPlace) * 100)}%` }} /></span><span className="insight-bar-value figure">{p.count}</span></li>)}
            </ul>
          </div>
        </div>
      )}
      {rows && rows.length > 0 && (
        <div className="admin-table mt-4" role="table" aria-label="Latest waitlist sign-ups">
          <div role="row" className="admin-table-head admin-cols-waitlist">{["Name", "Joining as", "Where", "Services", "Joined"].map((h) => <span key={h} role="columnheader">{h}</span>)}</div>
          {rows.map((r) => (
            <div key={r.id} role="row" className="admin-table-row admin-cols-waitlist">
              <span role="cell" className="font-bold text-ink">{r.name}<span className="block text-xs font-normal text-ink-faint">{r.email} · {r.phone}</span></span>
              <span role="cell"><span className="admin-cell-label">Joining as </span>{r.role === "customer" ? "Customer" : `Service provider${r.experienceYears !== undefined ? ` · ${r.experienceYears} yrs` : ""}`}</span>
              <span role="cell"><span className="admin-cell-label">Where </span>{[r.area, r.city].filter(Boolean).join(", ")}</span>
              <span role="cell" className="text-sm text-ink-soft"><span className="admin-cell-label">Services </span>{r.services.map((s) => SERVICES[s]?.label ?? s).join(", ") || "—"}</span>
              <span role="cell"><span className="admin-cell-label">Joined </span>{ago(r.createdAt)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
