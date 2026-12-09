import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { BroadcastIcon, CalendarBlankIcon, ClockIcon, CrosshairIcon, IdentificationCardIcon, MapPinIcon, ShieldCheckIcon, ShieldWarningIcon, StarIcon, WalletIcon } from "@phosphor-icons/react";
import type { Job, Worker } from "../../data/types";
import { BRAND, SERVICES } from "../../config";
import { checkDiditVerification, findCustomer, findWorker, jobCommissionPct, startDiditVerification, updateWorkerLiveStatus, useDb, workerStats } from "../../data/store";
import { Button, EmptyState, Gallery, StatCard, Stars, Tile } from "../../components/ui";
import { JobGroup, JobRow } from "../../components/JobRow";
import { useAction, useToast } from "../../components/Toast";
import { ago, commissionOn, firstName, money, weekday } from "../../lib/format";
import { detectLocation, formatDistance, formatWorkingHours, isWithinWorkingHours, isWorkerLocationShared, isWorkerSwitchedOn, useGeoState, workerDistanceKm } from "../../lib/geo";
import { useTitle } from "../../lib/hooks";
import { useReveal } from "../../lib/motion";
import { AcceptDialog, DeclineDialog } from "./dialogs";
import { CustomerTierTag } from "../../components/HomeCare";

export function WorkerRequests() {
  useTitle(`Requests · ${BRAND.name}`);
  const userId = useDb((d) => d.session!.userId);
  const worker = useDb((d) => findWorker(d, userId))!;
  const stats = useDb((d) => workerStats(d, userId));
  const db = useDb((d) => d);
  const jobs = useDb((d) => d.jobs.filter((j) => j.workerId === userId));
  const customerName = useDb((d) => (id: string) => findCustomer(d, id)?.name ?? "Customer");

  const requests = jobs.filter((j) => j.status === "requested").sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const awaitingPay = jobs.filter((j) => j.status === "quoted");
  const toDo = jobs.filter((j) => j.status === "in_progress");

  const net = (j: Job) => commissionOn(j.payment!.amount, jobCommissionPct(db, j)).net;
  const held = jobs.filter((j) => j.status === "in_progress" || j.status === "completed").reduce((s, j) => s + net(j), 0);
  const queued = jobs.filter((j) => j.status === "confirmed").reduce((s, j) => s + (j.payout?.net ?? 0), 0);
  const monthAgo = Date.now() - 30 * 86400_000;
  const paidOut = jobs.filter((j) => j.payout?.sentAt && new Date(j.payout.sentAt).getTime() > monthAgo).reduce((s, j) => s + j.payout!.net, 0);

  const ref = useReveal<HTMLDivElement>([requests.length, toDo.length, awaitingPay.length]);

  return (
    <div ref={ref}>
      <VerificationBanner worker={worker} />

      <header data-reveal="fade">
        <p className="text-sm font-semibold text-ink-soft">Hi {firstName(worker.name)}</p>
        <h1 className="display mt-1 text-[1.875rem] sm:text-[2.5rem]">Your requests</h1>
      </header>

      <LiveMapRadarControl worker={worker} />

      <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
        <div data-reveal="pop" style={{ ["--i" as string]: 0 }} className="h-full">
          <StatCard label="Held for jobs in progress" value={money(held)} tone="held" icon={<ClockIcon size={16} />} />
        </div>
        <div data-reveal="pop" style={{ ["--i" as string]: 1 }} className="h-full">
          <StatCard label="Confirmed, being sent" value={money(queued)} tone="held" icon={<WalletIcon size={16} />} />
        </div>
        <div data-reveal="pop" style={{ ["--i" as string]: 2 }} className="h-full">
          <StatCard label="Paid to you, last 30 days" value={money(paidOut)} tone="released" icon={<ShieldCheckIcon size={16} />} />
        </div>
        <div data-reveal="pop" style={{ ["--i" as string]: 3 }} className="h-full">
          <StatCard label="Your rating" value={<Stars value={stats.rating} count={stats.reviews} size="md" />} tone="brand" icon={<StarIcon size={16} />} />
        </div>
      </div>

      <section className="mt-10" aria-labelledby="req-h">
        <h2 id="req-h" className="display-narrow mb-3 flex items-baseline gap-2 text-xl">
          New requests <span className="figure text-base font-normal text-ink-soft">{requests.length}</span>
        </h2>
        {requests.length === 0 ? (
          <EmptyState title="No new requests." body="Requests from customers show up here. Keep your areas and availability up to date so the right jobs find you." />
        ) : (
          <ul className="grid gap-3">
            {requests.map((j, i) => (
              <li key={j.id} data-reveal style={{ ["--i" as string]: Math.min(i, 6) }}>
                <RequestCard job={j} worker={worker} customerName={customerName(j.customerId)} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="mt-10">
        <JobGroup title="Paid, ready to start" count={toDo.length}>
          {toDo.map((j) => (
            <li key={j.id}>
              <JobRow job={j} href={`/work/jobs/${j.id}`} counterpart={customerName(j.customerId)} hint="Payment held. Mark complete when you're done." urgent flat />
            </li>
          ))}
        </JobGroup>
        <JobGroup title="Waiting for the customer to pay" count={awaitingPay.length}>
          {awaitingPay.map((j) => (
            <li key={j.id}>
              <JobRow job={j} href={`/work/jobs/${j.id}`} counterpart={customerName(j.customerId)} hint="Don't start until the payment shows as held" flat />
            </li>
          ))}
        </JobGroup>
      </div>
    </div>
  );
}

function RequestCard({ job, worker, customerName }: { job: Job; worker: Worker; customerName: string }) {
  const [accepting, setAccepting] = useState(false);
  const [declining, setDeclining] = useState(false);
  const pending = worker.verification !== "verified";
  return (
    <Tile as="article" flat className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="display-narrow text-lg">
            <Link to={`/work/jobs/${job.id}`} className="hover:text-brand">
              {job.title}
            </Link>
          </h3>
          <p className="mt-0.5 text-sm text-ink-soft">
            {SERVICES[job.service].label} · from {firstName(customerName)} · {ago(job.createdAt)}
          </p>
          <CustomerTierTag customerId={job.customerId} className="mt-1.5" />
        </div>
        <span className="tag tag-brand tag-upper shrink-0">New</span>
      </div>

      <p className="mt-3 line-clamp-3 text-[1.0625rem] text-ink-mid">{job.scope}</p>
      {job.photos.length > 0 && <Gallery photos={job.photos} className="mt-3 max-w-md" />}

      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[0.9375rem] text-ink-mid">
        <span className="inline-flex items-center gap-1.5">
          <MapPinIcon className="size-4 text-ink-faint" aria-hidden />
          {job.area}
          {(() => {
            const dist = formatDistance(workerDistanceKm(worker, job.area));
            return dist ? ` · ${dist}` : "";
          })()}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <CalendarBlankIcon className="size-4 text-ink-faint" aria-hidden />
          Wants {weekday(job.preferredDate)}
        </span>
      </div>

      <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
        <Button onClick={() => setAccepting(true)} disabled={pending}>
          Accept and set price
        </Button>
        <Button variant="secondary" onClick={() => setDeclining(true)} disabled={pending}>
          Decline
        </Button>
      </div>

      <AcceptDialog job={job} worker={worker} customerName={customerName} open={accepting} onClose={() => setAccepting(false)} />
      <DeclineDialog job={job} open={declining} onClose={() => setDeclining(false)} />
    </Tile>
  );
}

function LiveMapRadarControl({ worker }: { worker: Worker }) {
  const run = useAction();
  const { status: geoStatus } = useGeoState();
  // The switch is the pro's own choice; "available now" also needs a working day and hours.
  const switchedOn = isWorkerSwitchedOn(worker);
  const inHours = isWithinWorkingHours(worker.availability);
  const online = switchedOn && inHours;
  const sharing = isWorkerLocationShared(worker);
  const hoursLabel = formatWorkingHours(worker.availability.hours);

  if (worker.verification !== "verified") return null;

  const handleToggleOnline = () => {
    void run(
      () => updateWorkerLiveStatus(worker.id, { availableNow: !switchedOn }),
      switchedOn ? "You are now offline. New requests won't come to you." : inHours ? "You are now available for new requests." : "Switched on. You'll show as available during your working hours.",
    );
  };

  const handleToggleSharing = () => {
    void run(
      () => updateWorkerLiveStatus(worker.id, { locationSharing: !sharing }),
      !sharing ? "Live location sharing enabled." : "Live location sharing paused.",
    );
  };

  const handleRefreshGps = async () => {
    const loc = await detectLocation();
    if (loc) {
      void run(
        () =>
          updateWorkerLiveStatus(worker.id, {
            availableNow: true,
            locationSharing: true,
            baseArea: loc.area,
            serviceCenter: { lat: loc.lat, lng: loc.lng },
          }),
        `Map location updated to ${loc.area}.`,
      );
    }
  };

  return (
    <Tile flat className="mt-5 flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
      <div className="flex min-w-0 items-start gap-3">
        <BroadcastIcon size={20} className={`mt-0.5 shrink-0 ${online && sharing ? "text-celadon-deep" : "text-ink-faint"}`} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="display-narrow text-base text-ink">Live discovery map</h2>
            <span className={`tag ${online && sharing ? "tag-released" : ""}`}>
              <span className="tag-dot" aria-hidden />
              {online && sharing ? "Visible on customer map" : "Hidden from customer map"}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-ink-soft">
            Base area: <strong className="text-ink-mid">{worker.baseArea}</strong>
            {hoursLabel ? <> · Hours <strong className="text-ink-mid">{hoursLabel}</strong></> : null}
            {switchedOn && !inHours ? " · Outside your working hours now, so requests wait until you're back." : " · Visible to nearby customers when available."}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={switchedOn}
          onClick={handleToggleOnline}
          className={`press inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-[10px] border px-3 text-xs font-bold ${
            online
              ? "border-celadon/40 bg-tile text-celadon-deep"
              : "border-line-strong bg-tile text-ink-mid hover:bg-tile-dim"
          }`}
        >
          <span className={`size-2 rounded-full ${online ? "bg-celadon-fill" : "bg-ink-faint"}`} />
          {online ? "Available now" : switchedOn ? "On · outside hours" : "Set available"}
        </button>

        <button
          type="button"
          aria-pressed={sharing}
          onClick={handleToggleSharing}
          className={`press inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-[10px] border px-3 text-xs font-bold ${
            sharing
              ? "border-brand-edge bg-tile text-brand"
              : "border-line-strong bg-tile text-ink-mid hover:bg-tile-dim"
          }`}
        >
          <MapPinIcon size={14} />
          {sharing ? "Location sharing on" : "Location sharing off"}
        </button>

        <button
          type="button"
          onClick={handleRefreshGps}
          disabled={geoStatus === "locating"}
          className="press inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-[10px] bg-brand-fill px-3 text-xs font-bold text-white hover:bg-brand-hover disabled:opacity-50"
        >
          <CrosshairIcon size={14} />
          {geoStatus === "locating" ? "Updating GPS…" : "Update GPS"}
        </button>
      </div>
    </Tile>
  );
}

function VerificationBanner({ worker }: { worker: Worker }) {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const checkedReturn = useRef(false);

  const diditReturn = params.get("didit") === "1" || Boolean(params.get("verificationSessionId")) || Boolean(params.get("session_id"));
  const returnSessionId = params.get("verificationSessionId") || params.get("session_id") || worker.ghanaCard?.diditSessionId;

  useEffect(() => {
    if (!diditReturn || checkedReturn.current) return;
    checkedReturn.current = true;
    void (async () => {
      setBusy(true);
      try {
        const res = await checkDiditVerification(returnSessionId);
        if (res.verification === "verified") {
          toast("Identity verified by Didit! Your profile is now live and visible to customers.");
        } else if (res.verification === "rejected") {
          toast("Didit could not verify your ID. Please start a new verification session.", "error");
        } else {
          toast(`Didit status: ${res.diditStatus}.`);
        }
      } catch (e) {
        toast((e as Error).message, "error");
      } finally {
        setBusy(false);
        const next = new URLSearchParams(params);
        next.delete("didit");
        next.delete("verificationSessionId");
        next.delete("session_id");
        next.delete("status");
        setParams(next, { replace: true });
      }
    })();
  }, [diditReturn, returnSessionId, params, setParams, toast]);

  if (worker.verification === "verified") return null;

  async function launchDidit() {
    setBusy(true);
    try {
      await startDiditVerification("/work?didit=1");
      toast("Identity verified by Didit! Your profile is now live.");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function refreshDiditStatus() {
    setBusy(true);
    try {
      const res = await checkDiditVerification(worker.ghanaCard?.diditSessionId);
      if (res.verification === "verified") {
        toast("Identity verified by Didit! Your profile is now live.");
      } else {
        toast(`Didit verification status: ${res.diditStatus}.`);
      }
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  if (worker.verification === "pending") {
    return (
      <div className="animate-rise mb-8 flex flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-ochre/40 bg-ochre-wash p-5 sm:flex-row sm:items-center">
        <div className="flex items-start gap-3">
          <IdentificationCardIcon className="mt-0.5 size-5 shrink-0 text-ochre-deep" aria-hidden />
          <div>
            <p className="font-bold text-ink">Verify your ID with Didit</p>
            <p className="mt-1 text-sm text-ink-mid">
              Complete your Didit ID check to activate your profile.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button onClick={launchDidit} busy={busy}>
            Verify ID with Didit
          </Button>
          {worker.ghanaCard?.diditSessionId && (
            <Button variant="secondary" onClick={refreshDiditStatus} busy={busy}>
              Check status
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="animate-rise mb-8 flex flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-kiln/35 bg-kiln-wash p-5 sm:flex-row sm:items-center">
      <div className="flex items-start gap-3">
        <ShieldWarningIcon className="mt-0.5 size-5 shrink-0 text-kiln-deep" aria-hidden />
        <div>
          <p className="font-bold text-ink">Didit identity verification required</p>
          <p className="mt-1 text-sm text-ink-mid">
            {worker.verificationNote || "Verify your government ID and live selfie with Didit to activate your professional profile."}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <Button onClick={launchDidit} busy={busy}>
          Start Didit ID verification
        </Button>
      </div>
    </div>
  );
}
