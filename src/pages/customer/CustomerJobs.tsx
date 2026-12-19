import { useState } from "react";
import { MagnifyingGlassIcon, MapPinIcon, NavigationArrowIcon } from "@phosphor-icons/react";
import type { Job, JobStatus } from "../../data/types";
import { AREAS, BRAND } from "../../config";
import { findCustomer, findWorker, updateCustomerLocation, useDb } from "../../data/store";
import { JobRow } from "../../components/JobRow";
import { EmptyState, LinkButton, PageHeader } from "../../components/ui";
import { firstName, money, timeLeft } from "../../lib/format";
import { detectLocation, setManualLocation, useGeoState } from "../../lib/geo";
import { useNow, useTitle } from "../../lib/hooks";
import { cn } from "../../lib/cn";
import { NextJobCard, TrustedProsStrip } from "../../components/HomeCare";

/** Which tab each booking lives under. "Needs you" sits above the tabs and repeats anything waiting on the customer. */
const TABS: { id: string; label: string; statuses: JobStatus[]; empty: string }[] = [
  { id: "active", label: "Active", statuses: ["quoted", "in_progress", "completed", "disputed"], empty: "Nothing in progress right now." },
  { id: "awaiting", label: "Awaiting quote", statuses: ["requested"], empty: "No requests waiting for a quote." },
  { id: "completed", label: "Completed", statuses: ["confirmed", "closed"], empty: "Finished bookings will appear here." },
  { id: "cancelled", label: "Cancelled", statuses: ["cancelled", "declined"], empty: "No cancelled or declined requests." },
];

export function CustomerJobs() {
  useTitle(`My bookings · ${BRAND.name}`);
  useNow();
  const userId = useDb((d) => d.session!.userId);
  const customer = useDb((d) => findCustomer(d, userId));
  const geo = useGeoState();
  const currentArea = customer?.area || geo.location?.area || AREAS[0];
  const jobs = useDb((d) => d.jobs.filter((j) => j.customerId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  const workerName = useDb((d) => (id: string) => findWorker(d, id)?.name ?? "Your worker");

  const needsYou = jobs.filter((j) => j.status === "quoted" || j.status === "completed" || (j.status === "confirmed" && !j.customerReview) || (j.status === "closed" && !j.customerReview && j.dispute?.resolution?.outcome !== "refund"));
  const counts = Object.fromEntries(TABS.map((t) => [t.id, jobs.filter((j) => t.statuses.includes(j.status)).length]));
  const firstFull = TABS.find((t) => counts[t.id] > 0)?.id ?? "active";
  const [tab, setTab] = useState<string | null>(null);
  const current = TABS.find((t) => t.id === (tab ?? firstFull))!;
  const inTab = jobs.filter((j) => current.statuses.includes(j.status));

  const hint = (j: Job) => {
    const w = firstName(workerName(j.workerId));
    switch (j.status) {
      case "quoted": return `${w} quoted ${money(j.quote!.amount)}. Pay to confirm.`;
      case "completed": {
        const left = j.confirmBy ? timeLeft(j.confirmBy) : null;
        return `${w} says it's done. Check the work${left ? ` (${left})` : ""}.`;
      }
      case "confirmed":
      case "closed": return j.customerReview ? undefined : `Rate ${w}`;
      case "requested": return `Waiting for ${w} to send a quote`;
      case "in_progress": return `${w} is on the job`;
      case "disputed": return "Our team is reviewing the issue";
      default: return undefined;
    }
  };

  const row = (j: Job, urgent = false, i = 0) => (
    <li key={j.id} className="animate-rise" style={{ animationDelay: `${Math.min(i, 6) * 45}ms` }}>
      <JobRow job={j} href={`/jobs/${j.id}`} counterpart={workerName(j.workerId)} hint={hint(j)} urgent={urgent} />
    </li>
  );

  return (
    <div className="app-page max-w-4xl">
      <PageHeader title="My bookings" lead="Every request, quote and payment, with what happens next." actions={<LinkButton to={`/search?area=${encodeURIComponent(currentArea)}`}><MagnifyingGlassIcon className="size-4" aria-hidden />Find a worker</LinkButton>} />

      <div className="bookings-area">
        <MapPinIcon className="size-4 shrink-0 text-brand" aria-hidden />
        <label htmlFor="bookings-area" className="text-[0.9375rem] font-semibold text-ink-mid">Home area</label>
        <select
          id="bookings-area"
          aria-label="Service location"
          value={currentArea}
          onChange={(e) => {
            const next = e.target.value;
            setManualLocation(next);
            updateCustomerLocation(userId, { area: next });
          }}
        >
          {AREAS.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <button
          type="button"
          disabled={geo.status === "locating"}
          onClick={async () => {
            const res = await detectLocation();
            if (res) updateCustomerLocation(userId, { area: res.area, lat: res.lat, lng: res.lng });
          }}
        >
          <NavigationArrowIcon className="size-4" aria-hidden />
          {geo.status === "locating" ? "Finding you…" : "Use my location"}
        </button>
        {geo.error && <p role="status" className="basis-full text-sm font-semibold text-kiln-deep">{geo.error}</p>}
      </div>

      <NextJobCard />
      <TrustedProsStrip />

      {jobs.length === 0 ? (
        <EmptyState icon={<MagnifyingGlassIcon size={32} weight="duotone" />} title="No bookings yet." body="Find a cleaner, tiler, plumber or electrician and send a request. You don't pay anything until you accept their quote." action={<LinkButton to="/search">Find a worker</LinkButton>} />
      ) : (
        <>
          {needsYou.length > 0 && (
            <section className="mb-8" aria-labelledby="needs-you">
              <h2 id="needs-you" className="app-section-title">Needs you <span>{needsYou.length}</span></h2>
              <ul className="flex flex-col gap-3">{needsYou.map((j, i) => row(j, j.status === "quoted" || j.status === "completed", i))}</ul>
            </section>
          )}

          <div role="tablist" aria-label="Bookings by status" className="app-tabs">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={current.id === t.id}
                aria-controls="bookings-panel"
                onClick={() => setTab(t.id)}
                className={cn("app-tab", current.id === t.id && "is-active")}
              >
                {t.label}
                <span className="app-tab-count">{counts[t.id]}</span>
              </button>
            ))}
          </div>
          <div id="bookings-panel" role="tabpanel" aria-labelledby={`tab-${current.id}`} className="mt-4">
            {inTab.length ? <ul key={current.id} className="flex flex-col gap-3">{inTab.map((j, i) => row(j, false, i))}</ul> : <p className="app-tab-empty">{current.empty}</p>}
          </div>
        </>
      )}
    </div>
  );
}
