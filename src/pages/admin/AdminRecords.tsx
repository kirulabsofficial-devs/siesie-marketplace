import { useMemo, useState } from "react";
import { Link } from "react-router";
import { ClockIcon, MagnifyingGlassIcon, SealCheckIcon, ShieldSlashIcon, WarningIcon } from "@phosphor-icons/react";
import type { Job, JobStatus, VerificationStatus } from "../../data/types";
import { BRAND, SERVICES } from "../../config";
import { findCustomer, findWorker, useDb, workerStats } from "../../data/store";
import { EmptyState, PageHeader, StatusPill } from "../../components/ui";
import { date, money, phone } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { cn } from "../../lib/cn";
import { findDuplicateMatches } from "./shared";

/*
 * Read-only records for the operations team: every booking, professional and
 * customer, searchable. Nothing here changes data; the queues (verifications,
 * payouts, disputes) are where admins act.
 */

function SearchBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <label className="admin-search">
      <MagnifyingGlassIcon className="size-4 shrink-0" aria-hidden />
      <span className="sr-only">{label}</span>
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} />
    </label>
  );
}

const BOOKING_GROUPS: { id: string; label: string; statuses: JobStatus[] | null }[] = [
  { id: "all", label: "All", statuses: null },
  { id: "open", label: "Open", statuses: ["requested", "quoted"] },
  { id: "held", label: "Money held", statuses: ["in_progress", "completed"] },
  { id: "disputed", label: "Disputed", statuses: ["disputed"] },
  { id: "done", label: "Done", statuses: ["confirmed", "closed"] },
  { id: "ended", label: "Cancelled", statuses: ["cancelled", "declined"] },
];

export function AdminBookings() {
  useTitle(`Bookings · ${BRAND.name} admin`);
  const db = useDb((d) => d);
  const [group, setGroup] = useState("all");
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const words = q.toLowerCase().trim();
    const statuses = BOOKING_GROUPS.find((g) => g.id === group)!.statuses;
    return [...db.jobs]
      .filter((j) => !statuses || statuses.includes(j.status))
      .filter((j) => !words || [j.title, j.id, j.area, findCustomer(db, j.customerId)?.name, findWorker(db, j.workerId)?.name].join(" ").toLowerCase().includes(words))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [db, group, q]);
  const count = (g: (typeof BOOKING_GROUPS)[number]) => (g.statuses ? db.jobs.filter((j) => g.statuses!.includes(j.status)).length : db.jobs.length);

  return (
    <div>
      <PageHeader title="Bookings" lead="Every booking on the platform, newest first." />
      <div className="admin-toolbar">
        <div role="tablist" aria-label="Filter bookings" className="app-tabs">
          {BOOKING_GROUPS.map((g) => (
            <button key={g.id} type="button" role="tab" aria-selected={group === g.id} onClick={() => setGroup(g.id)} className={cn("app-tab", group === g.id && "is-active")}>
              {g.label}<span className="app-tab-count">{count(g)}</span>
            </button>
          ))}
        </div>
        <SearchBox value={q} onChange={setQ} label="Search title, reference or name" />
      </div>
      {rows.length ? (
        <div className="admin-table" role="table" aria-label="Bookings">
          <div role="row" className="admin-table-head admin-cols-bookings">
            <span role="columnheader">Booking</span><span role="columnheader">Customer → Pro</span><span role="columnheader">Area</span><span role="columnheader">Amount</span><span role="columnheader">Status</span>
          </div>
          {rows.map((j) => <BookingRow key={j.id} job={j} />)}
        </div>
      ) : <EmptyState title="No bookings match." body="Try another filter or clear the search." />}
    </div>
  );
}

function BookingRow({ job }: { job: Job }) {
  const names = useDb((d) => ({ customer: findCustomer(d, job.customerId)?.name ?? "Customer", worker: findWorker(d, job.workerId)?.name ?? "Pro" }));
  const href = job.dispute && job.status === "disputed" ? `/admin/disputes/${job.id}` : undefined;
  return (
    <div role="row" className="admin-table-row admin-cols-bookings">
      <span role="cell" className="min-w-0">
        {href ? <Link to={href} className="font-bold text-brand hover:underline">{job.title}</Link> : <span className="font-bold">{job.title}</span>}
        <span className="reference block text-xs text-ink-faint">{job.id} · {date(job.createdAt)}</span>
      </span>
      <span role="cell" className="text-ink-mid">{names.customer} → {names.worker}</span>
      <span role="cell" className="text-ink-soft">{job.area}</span>
      <span role="cell" className="figure font-bold">{job.payment?.amount ?? job.quote?.amount ? money(job.payment?.amount ?? job.quote!.amount) : "—"}</span>
      <span role="cell"><StatusPill status={job.status} /></span>
    </div>
  );
}

const VERIFY: Record<VerificationStatus, { label: string; cls: string; icon: typeof SealCheckIcon }> = {
  verified: { label: "Verified", cls: "bg-celadon-wash text-celadon-deep border-celadon/40", icon: SealCheckIcon },
  pending: { label: "Pending review", cls: "bg-grout text-ink-mid border-line-strong", icon: ClockIcon },
  rejected: { label: "Action needed", cls: "bg-kiln-wash text-kiln-deep border-kiln/35", icon: ShieldSlashIcon },
  not_submitted: { label: "Not submitted", cls: "bg-grout text-ink-soft border-line-strong", icon: ClockIcon },
};

export function VerificationPill({ status }: { status: VerificationStatus }) {
  const v = VERIFY[status] ?? VERIFY.pending;
  return <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-bold", v.cls)}><v.icon className="size-3.5" aria-hidden />{v.label}</span>;
}

export function AdminProfessionals() {
  useTitle(`Professionals · ${BRAND.name} admin`);
  const db = useDb((d) => d);
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const words = q.toLowerCase().trim();
    return [...db.workers]
      .filter((w) => !words || [w.name, w.baseArea, w.phone, w.email, w.ghanaCard?.number, ...w.services.map((s) => SERVICES[s]?.label ?? s)].filter(Boolean).join(" ").toLowerCase().includes(words))
      .sort((a, b) => (b.joinedAt ?? "").localeCompare(a.joinedAt ?? "") || a.name.localeCompare(b.name));
  }, [db, q]);
  return (
    <div>
      <PageHeader title="Professionals" lead="Everyone who has joined as a pro, newest first, with their verification status." actions={<Link to="/admin/verifications" className="message-link">Open verification queue</Link>} />
      <div className="admin-toolbar"><SearchBox value={q} onChange={setQ} label="Search name, service, area or phone" /></div>
      {rows.length ? (
        <div className="admin-table" role="table" aria-label="Professionals">
          <div role="row" className="admin-table-head admin-cols-pros">
            <span role="columnheader">Professional</span><span role="columnheader">Services</span><span role="columnheader">Base area</span><span role="columnheader">Jobs · rating</span><span role="columnheader">Verification</span>
          </div>
          {rows.map((w) => {
            const stats = workerStats(db, w.id);
            const jobs = db.jobs.filter((j) => j.workerId === w.id).length;
            const warnings = findDuplicateMatches(db, w.id);
            return (
              <div key={w.id} role="row" className="admin-table-row admin-cols-pros">
                <span role="cell" className="min-w-0">
                  {w.verification === "verified" ? <Link to={`/workers/${w.id}`} className="font-bold text-brand hover:underline">{w.name}</Link> : <Link to={`/admin/verifications?worker=${w.id}`} className="font-bold text-ink hover:text-brand hover:underline">{w.name}</Link>}
                  <span className="figure block text-sm text-ink-soft">{w.phone ? phone(w.phone) : "No phone yet"}</span>
                  {w.email && <span className="block truncate text-xs text-ink-faint">{w.email}</span>}
                  {warnings.length > 0 && (
                    <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-kiln-wash px-2 py-0.5 text-[11px] font-bold text-kiln-deep" title={warnings.join("; ")}>
                      <WarningIcon className="size-3" aria-hidden />
                      Duplicate detail
                    </span>
                  )}
                </span>
                <span role="cell" className="text-ink-mid">{w.services.length ? w.services.map((s) => SERVICES[s]?.label ?? s).join(", ") : "Profile incomplete"}</span>
                <span role="cell" className="text-ink-soft">{w.baseArea || "Not added yet"}</span>
                <span role="cell" className="figure">{jobs} · {stats.rating === null ? "New" : `${stats.rating.toFixed(1)} ★`}</span>
                <span role="cell"><VerificationPill status={w.verification} /></span>
              </div>
            );
          })}
        </div>
      ) : <EmptyState title="No professionals match." body="Try a different name, service or area." />}
    </div>
  );
}

export function AdminCustomers() {
  useTitle(`Customers · ${BRAND.name} admin`);
  const db = useDb((d) => d);
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const words = q.toLowerCase().trim();
    return [...db.customers]
      .filter((c) => !words || [c.name, c.area, c.phone, c.email].filter(Boolean).join(" ").toLowerCase().includes(words))
      .sort((a, b) => (b.joinedAt ?? "").localeCompare(a.joinedAt ?? ""));
  }, [db, q]);
  return (
    <div>
      <PageHeader title="Customers" lead="People booking work through Siesie, newest first." />
      <div className="admin-toolbar"><SearchBox value={q} onChange={setQ} label="Search name, area or phone" /></div>
      {rows.length ? (
        <div className="admin-table" role="table" aria-label="Customers">
          <div role="row" className="admin-table-head admin-cols-customers">
            <span role="columnheader">Customer</span><span role="columnheader">Area</span><span role="columnheader">Joined</span><span role="columnheader">Bookings</span><span role="columnheader">Total paid</span>
          </div>
          {rows.map((c) => {
            const jobs = db.jobs.filter((j) => j.customerId === c.id);
            const paid = jobs.reduce((sum, j) => sum + (j.payment?.amount ?? 0), 0);
            const warnings = findDuplicateMatches(db, c.id);
            return (
              <div key={c.id} role="row" className="admin-table-row admin-cols-customers">
                <span role="cell" className="min-w-0">
                  <span className="font-bold">{c.name}</span>
                  <span className="figure block text-sm text-ink-soft">{c.phone ? phone(c.phone) : "No phone yet"}</span>
                  {c.email && <span className="block truncate text-xs text-ink-faint">{c.email}</span>}
                  {warnings.length > 0 && (
                    <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-kiln-wash px-2 py-0.5 text-[11px] font-bold text-kiln-deep" title={warnings.join("; ")}>
                      <WarningIcon className="size-3" aria-hidden />
                      Duplicate detail
                    </span>
                  )}
                </span>
                <span role="cell" className="text-ink-soft">{c.area || "Not added yet"}</span>
                <span role="cell" className="text-ink-soft">{c.joinedAt ? date(c.joinedAt, true) : "—"}</span>
                <span role="cell" className="figure">{jobs.length}</span>
                <span role="cell" className="figure font-bold">{money(paid)}</span>
              </div>
            );
          })}
        </div>
      ) : <EmptyState title="No customers match." body="Try a different name, area or phone number." />}
    </div>
  );
}
