import { Navigation } from "lucide-react";
import type { Job } from "../../data/types";
import { AREAS, BRAND } from "../../config";
import { findCustomer, findWorker, updateCustomerLocation, useDb } from "../../data/store";
import { JobGroup, JobRow } from "../../components/JobRow";
import { Button, EmptyState, LinkButton, PageHeader } from "../../components/ui";
import { firstName, money, timeLeft } from "../../lib/format";
import { detectLocation, setManualLocation, useGeoState } from "../../lib/geo";
import { useNow, useTitle } from "../../lib/hooks";
import { useReveal } from "../../lib/motion";

export function CustomerJobs() {
  useTitle(`My jobs · ${BRAND.name}`);
  useNow();
  const ref = useReveal<HTMLDivElement>();
  const userId = useDb((d) => d.session!.userId);
  const customer = useDb((d) => findCustomer(d, userId));
  const geo = useGeoState();
  const currentArea = customer?.area || geo.location?.area || AREAS[0];
  const jobs = useDb((d) => d.jobs.filter((j) => j.customerId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  const workerName = useDb((d) => (id: string) => findWorker(d, id)?.name ?? "Worker");

  const needsYou = jobs.filter((j) => j.status === "quoted" || j.status === "completed" || (j.status === "confirmed" && !j.customerReview) || (j.status === "closed" && !j.customerReview && j.dispute?.resolution?.outcome !== "refund"));
  const active = jobs.filter((j) => !needsYou.includes(j) && ["requested", "in_progress", "confirmed", "disputed"].includes(j.status));
  const past = jobs.filter((j) => !needsYou.includes(j) && !active.includes(j));

  const hint = (j: Job) => {
    const w = firstName(workerName(j.workerId));
    switch (j.status) {
      case "quoted":
        return `${w} accepted at ${money(j.quote!.amount)}. Pay to confirm.`;
      case "completed": {
        const left = j.confirmBy ? timeLeft(j.confirmBy) : null;
        return `${w} says it's done. Check the work${left ? ` (${left})` : ""}.`;
      }
      case "confirmed":
      case "closed":
        return j.customerReview ? undefined : `Rate ${w}`;
      case "requested":
        return `Waiting for ${w} to reply`;
      case "in_progress":
        return `${w} is on the job`;
      case "disputed":
        return "Our team is reviewing the dispute";
      default:
        return undefined;
    }
  };

  const row = (j: Job, urgent = false, i = 0) => (
    <li key={j.id} data-reveal style={{ ["--i" as string]: Math.min(i, 6) }}>
      <JobRow job={j} href={`/jobs/${j.id}`} counterpart={workerName(j.workerId)} hint={hint(j)} urgent={urgent} />
    </li>
  );

  return (
    <div ref={ref} className="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-12">
      <PageHeader title="My jobs" lead="Everything you have booked, with the money state on each one." actions={<LinkButton to={`/search?area=${encodeURIComponent(currentArea)}`}>Book a worker</LinkButton>} />
      <div className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-grout bg-surface p-3.5 sm:px-5">
        <div className="flex flex-wrap items-center gap-2.5 text-sm">
          <span className="font-semibold text-ink-soft">Service location:</span>
          <select
            aria-label="Service location"
            value={currentArea}
            onChange={(e) => {
              const next = e.target.value;
              setManualLocation(next);
              updateCustomerLocation(userId, { area: next });
            }}
            className="field !w-auto !py-1.5 !pr-8 !pl-3 text-sm"
          >
            {AREAS.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={geo.status === "locating"}
            onClick={async () => {
              const res = await detectLocation();
              if (res) updateCustomerLocation(userId, { area: res.area, lat: res.lat, lng: res.lng });
            }}
          >
            <Navigation className="size-3.5" aria-hidden />
            {geo.status === "locating" ? "Locating…" : "Use my location"}
          </Button>
        </div>
        {geo.error && (
          <p role="status" className="text-xs font-semibold text-kiln-deep">
            {geo.error}
          </p>
        )}
      </div>
      {jobs.length === 0 ? (
        <EmptyState title="No bookings yet." body="Find a tiler, cleaner or handyman and send a request. You don't pay until they accept." action={<LinkButton to="/search">Find a worker</LinkButton>} />
      ) : (
        <>
          <JobGroup title="Needs you" count={needsYou.length}>
            {needsYou.map((j, i) => row(j, j.status === "quoted" || j.status === "completed", i))}
          </JobGroup>
          <JobGroup title="In progress" count={active.length}>
            {active.map((j, i) => row(j, false, i))}
          </JobGroup>
          <JobGroup title="Past" count={past.length}>
            {past.map((j, i) => row(j, false, i))}
          </JobGroup>
        </>
      )}
    </div>
  );
}
