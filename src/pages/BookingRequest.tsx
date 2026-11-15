import { useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ArrowLeftIcon, ArrowsClockwiseIcon, CrosshairIcon, LockIcon, MapPinIcon, SealCheckIcon, WarningCircleIcon } from "@phosphor-icons/react";
import type { Photo, ServiceId } from "../data/types";
import { BRAND, SERVICES } from "../config";
import { findCustomer, findWorker, requestBooking, useDb, workerStats } from "../data/store";
import { Avatar, Button, ChoiceChip, Field, Stars } from "../components/ui";
import { MoneyGlyph } from "../components/MoneyTrack";
import { PhotoPicker } from "../components/PhotoPicker";
import { useAction } from "../components/Toast";
import { firstName } from "../lib/format";
import { areaCoords, detectLocation, formatDistance, setManualLocation, useGeoState, workerBookableAreas, workerCoversLocation, workerDistanceKm } from "../lib/geo";
import { priceText } from "../lib/pricing";
import { useTitle } from "../lib/hooks";
import { cn } from "../lib/cn";
import { NotFound } from "./NotFound";

function todayISO() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

/** Time of day the customer prefers. Stored as the booking's start hour and noted in the details for the pro. */
const WINDOWS = [
  { id: "morning", label: "Morning", detail: "8am – 12pm", hour: "09:00" },
  { id: "afternoon", label: "Afternoon", detail: "12pm – 4pm", hour: "13:00" },
  { id: "evening", label: "Evening", detail: "4pm – 7pm", hour: "16:00" },
] as const;
type WindowId = (typeof WINDOWS)[number]["id"];

const STEPS = ["The job", "Photos", "When", "Where"];

/** Numbered section heading, so one form reads as a few short steps. */
function Step({ n, title, lead, id }: { n: number; title: string; lead?: string; id: string }) {
  return (
    <div className="book-step-head">
      <span aria-hidden>{n}</span>
      <div className="min-w-0">
        <h2 id={id}>{title}</h2>
        {lead && <p>{lead}</p>}
      </div>
    </div>
  );
}

export function BookingRequest() {
  const { workerId = "" } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const run = useAction();
  const worker = useDb((d) => findWorker(d, workerId));
  const stats = useDb((d) => workerStats(d, workerId));
  const customer = useDb((d) => (d.session ? findCustomer(d, d.session.userId) : undefined));
  const { location: geoLocation, status: geoStatus, error: geoError } = useGeoState();
  useTitle(`Request a quote from ${worker?.name ?? ""} · ${BRAND.name}`);

  // "Book again": the form starts from the customer's last booking with this pro, so only the date is new.
  const again = useDb((d) => {
    const id = params.get("again");
    return id ? d.jobs.find((j) => j.id === id && j.customerId === d.session?.userId && j.workerId === workerId) : undefined;
  });
  const initialService = again?.service ?? (params.get("service") as ServiceId | null) ?? worker?.services[0] ?? "tiling";
  const [service, setService] = useState<ServiceId>(worker?.services.includes(initialService) ? initialService : (worker?.services[0] ?? "tiling"));
  const [title, setTitle] = useState(again?.title ?? (params.get("title") ? decodeURIComponent(params.get("title")!) : ""));
  const [scope, setScope] = useState(again?.scope ?? (params.get("tier") ? `Selected package: ${params.get("tier")?.toUpperCase()}. Please confirm availability for the service.` : ""));
  const [photos, setPhotos] = useState<Photo[]>([]);
  const bookableAreas = worker ? workerBookableAreas(worker) : [];
  const requestedArea = params.get("area") ?? again?.area ?? "";
  const defaultArea =
    requestedArea && bookableAreas.includes(requestedArea)
      ? requestedArea
      : geoLocation && worker && workerCoversLocation(worker, geoLocation.area, geoLocation)
        ? geoLocation.area
        : customer && worker && workerCoversLocation(worker, customer.area)
          ? customer.area
          : "";
  const [area, setArea] = useState(defaultArea);
  const [pinnedCoords, setPinnedCoords] = useState<{ lat: number; lng: number; area?: string } | null>(
    again?.location ?? (geoLocation?.source === "gps" ? { lat: geoLocation.lat, lng: geoLocation.lng, area: geoLocation.area } : null),
  );
  const [address, setAddress] = useState(again?.address ?? "");
  const [when, setWhen] = useState("");
  const [timeWindow, setTimeWindow] = useState<WindowId>("morning");
  const [submitted, setSubmitted] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);

  if (!worker || worker.verification !== "verified") return <NotFound />;
  const fn = firstName(worker.name);
  const activePoint = pinnedCoords ?? (area ? areaCoords(area) : geoLocation);
  const workerDist = activePoint ? formatDistance(workerDistanceKm(worker, activePoint)) : "";
  const slot = WINDOWS.find((w) => w.id === timeWindow)!;

  const handleUseCurrentLocation = async () => {
    const loc = await detectLocation();
    if (loc) {
      setPinnedCoords({ lat: loc.lat, lng: loc.lng, area: loc.area });
      if (bookableAreas.includes(loc.area)) setArea(loc.area);
    }
  };

  const errors = {
    title: title.trim().length < 4 ? "Give the job a short name, like “Retile bathroom floor”." : null,
    scope: scope.trim().length < 20 ? `Describe the job in a sentence or two so ${fn} can price it.` : null,
    when: !when ? "Pick a date." : when < todayISO() ? "Pick today or a later date." : null,
    area: !area ? "Choose the area where the job is." : null,
    address: address.trim().length < 4 ? "Add a house number, street or landmark." : null,
  };
  const show = (k: keyof typeof errors) => (submitted ? errors[k] : null);
  const openErrors = submitted ? (Object.entries(errors) as Array<[keyof typeof errors, string | null]>).filter(([, v]) => v) : [];
  // Progress through the four steps, for the bar at the top. Photos are optional, so they count once the job is described.
  const done = [!errors.title && !errors.scope, !errors.title && !errors.scope, !errors.when, !errors.area && !errors.address];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (Object.values(errors).some(Boolean) || !customer) {
      // Focus the summary, not the first bad field: the whole list is read out at once.
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    let id = "";
    const resolvedCoords = pinnedCoords ?? (areaCoords(area) ? { ...areaCoords(area)!, area } : undefined);
    const ok = await run(async () => {
      id = await requestBooking({
        customerId: customer.id,
        workerId: worker!.id,
        service,
        title: title.trim(),
        scope: `${scope.trim()}\n\nPreferred time: ${slot.label.toLowerCase()} (${slot.detail}).`,
        photos,
        area,
        location: resolvedCoords,
        address: `${area}, ${address.trim()}`,
        preferredDate: new Date(`${when}T${slot.hour}:00`).toISOString(),
      });
    }, `Request sent. ${fn} will review it and send you a quote.`);
    if (ok) navigate(`/jobs/${id}`);
  }

  const examples = SERVICES[service].examples;

  return (
    // Bottom padding clears the sticky submit bar on phones; the tab bar is hidden on /book.
    <div className="book-page">
      <Link to={`/workers/${worker.id}`} className="press -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-[0.9375rem] font-semibold text-ink-soft hover:bg-grout hover:text-ink">
        <ArrowLeftIcon className="size-4" aria-hidden />
        Back to {fn}'s profile
      </Link>

      <header className="mt-2">
        <p className="sf-eyebrow">Request a quote</p>
        <h1 className="mt-2 font-display text-[clamp(30px,4.6vw,44px)] font-bold leading-[1.05] tracking-[-0.035em]">Tell {fn} what you need.</h1>
        <p className="mt-2 max-w-xl text-[1.0625rem] text-ink-soft">{fn} replies with a price and a date. Nothing is charged until you accept the quote.</p>
        {again && <p className="book-again-note" role="status"><ArrowsClockwiseIcon size={18} aria-hidden />Filled in from your last booking with {fn}, “{again.title}”. Change anything that's different this time, then pick a date.</p>}
      </header>

      <ol className="book-progress" aria-label="Your progress">
        {STEPS.map((label, i) => (
          <li key={label} className={cn(done[i] && "is-done")}>
            <span className="sr-only">{done[i] ? "Done: " : "To do: "}</span>
            {label}
          </li>
        ))}
      </ol>

      <div className="book-layout">
        <form id="booking-form" noValidate onSubmit={submit} className="book-form">
          {openErrors.length > 0 && (
            <div ref={summaryRef} tabIndex={-1} role="alert" className="animate-rise rounded-[var(--radius-card)] border border-kiln/35 bg-kiln-wash p-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kiln">
              <p className="flex items-center gap-2 font-bold text-kiln-deep">
                <WarningCircleIcon className="size-5 shrink-0" aria-hidden />
                {openErrors.length === 1 ? "One thing to fix" : `${openErrors.length} things to fix`}
              </p>
              <ul className="mt-2 flex flex-col gap-1 text-[0.9375rem]">
                {openErrors.map(([key, msg]) => (
                  <li key={key}><a href={`#book-${key}`} className="font-semibold text-kiln-deep underline underline-offset-4 hover:text-ink">{msg}</a></li>
                ))}
              </ul>
            </div>
          )}

          <section className="book-step" aria-labelledby="step-job">
            <Step n={1} id="step-job" title="The job" lead={`What would you like ${fn} to do?`} />
            {worker.services.length > 1 && (
              <fieldset>
                <legend className="mb-2 text-sm font-bold text-ink">Service</legend>
                <div className="flex flex-wrap gap-2">
                  {worker.services.map((s) => <ChoiceChip key={s} type="radio" name="service" checked={service === s} onChange={() => setService(s)}>{SERVICES[s].label}</ChoiceChip>)}
                </div>
              </fieldset>
            )}
            <Field id="book-title" label="What needs doing?" error={show("title")}>
              {(p) => <input {...p} className="field" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder={examples[0]} />}
            </Field>
            <div className="-mt-2 flex flex-wrap gap-2" aria-label="Common jobs">
              {examples.map((ex) => (
                <button key={ex} type="button" onClick={() => setTitle(ex)} className={cn("book-suggest", title === ex && "is-picked")} aria-pressed={title === ex}>{ex}</button>
              ))}
            </div>
            <Field id="book-scope" label="Details" error={show("scope")} hint="Size of the area, materials you already have, and anything to know before quoting.">
              {(p) => <textarea {...p} className="field" value={scope} onChange={(e) => setScope(e.target.value)} maxLength={1200} />}
            </Field>
          </section>

          <section className="book-step" aria-labelledby="step-photos">
            <Step n={2} id="step-photos" title="Photos" lead={`Optional. Photos help ${fn} price accurately, and keep a record of the starting point.`} />
            <PhotoPicker value={photos} onChange={setPhotos} />
          </section>

          <section className="book-step" aria-labelledby="step-when">
            <Step n={3} id="step-when" title="When" lead={`${fn} can suggest another time if this doesn't work.`} />
            <Field id="book-when" label="Preferred date" error={show("when")}>
              {(p) => <input {...p} type="date" className="field sm:max-w-xs" min={todayISO()} value={when} onChange={(e) => setWhen(e.target.value)} />}
            </Field>
            <fieldset>
              <legend className="mb-2 text-sm font-bold text-ink">Time of day</legend>
              <div className="book-windows">
                {WINDOWS.map((w) => (
                  <label key={w.id} className={cn("book-window", timeWindow === w.id && "is-picked")}>
                    <input type="radio" name="window" className="sr-only" checked={timeWindow === w.id} onChange={() => setTimeWindow(w.id)} />
                    <strong>{w.label}</strong>
                    <small>{w.detail}</small>
                  </label>
                ))}
              </div>
            </fieldset>
          </section>

          <section className="book-step" aria-labelledby="step-where">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <Step n={4} id="step-where" title="Where" lead="Your exact address is shared with your pro only after you pay." />
              <button type="button" onClick={handleUseCurrentLocation} disabled={geoStatus === "locating"} className="press inline-flex min-h-11 items-center gap-2 rounded-full bg-brand-wash px-4 text-sm font-bold text-brand hover:bg-brand-edge">
                <CrosshairIcon className="size-4" aria-hidden />
                {geoStatus === "locating" ? "Finding you…" : pinnedCoords ? `Pinned near ${pinnedCoords.area ?? area}` : "Use my location"}
              </button>
            </div>
            {geoError && <p role="status" className="rounded-xl bg-kiln-wash px-4 py-3 text-sm font-semibold text-kiln-deep">{geoError}</p>}
            <Field id="book-area" label="Area" error={show("area")} hint={`Areas ${fn} covers.`}>
              {(p) => (
                <select {...p} className="field" value={area} onChange={(e) => { const nextArea = e.target.value; setArea(nextArea); if (nextArea) setManualLocation(nextArea); }}>
                  <option value="">Choose an area</option>
                  {bookableAreas.map((a) => <option key={a}>{a}</option>)}
                </select>
              )}
            </Field>
            <Field id="book-address" label="Address or landmark" error={show("address")} hint="House number and street, or a landmark your pro can find.">
              {(p) => <input {...p} className="field" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="House 14, Lagos Avenue, near the Shell station" autoComplete="street-address" />}
            </Field>
          </section>

          {/* Desktop submit. On phones the sticky bar below owns this action. */}
          <div className="hidden items-center gap-4 border-t border-line pt-6 lg:flex">
            <Button type="submit" size="lg">Send request to {fn}</Button>
            <p className="inline-flex items-center gap-2 text-[0.9375rem] text-ink-soft"><LockIcon className="size-4 shrink-0" aria-hidden />Nothing is charged now.</p>
          </div>
        </form>

        <aside className="book-aside">
          <div className="book-card">
            <div className="flex gap-3">
              <Avatar name={worker.name} id={worker.id} size="lg" />
              <div className="min-w-0">
                <p className="font-display text-lg font-semibold leading-tight text-ink">{worker.name}</p>
                <p className="mt-1 inline-flex items-center gap-1.5 text-sm font-bold text-celadon-deep"><SealCheckIcon className="size-4" aria-hidden />Ghana Card verified</p>
                <div className="mt-1"><Stars value={stats.rating} count={stats.reviews} /></div>
              </div>
            </div>
            <dl className="book-facts">
              <div><dt>Based in</dt><dd><MapPinIcon className="size-4 text-brand" aria-hidden />{worker.baseArea}{workerDist ? ` · ${workerDist}` : ""}</dd></div>
              <div><dt>Prices</dt><dd className="figure">{priceText(worker)}</dd></div>
              {title.trim() && <div><dt>Your job</dt><dd>{title.trim()}</dd></div>}
              {when && <div><dt>Preferred</dt><dd>{new Date(`${when}T12:00:00`).toLocaleDateString("en-GH", { weekday: "short", day: "numeric", month: "short" })} · {slot.label.toLowerCase()}</dd></div>}
            </dl>
          </div>

          <div className="book-card">
            <h2 className="font-display text-lg font-semibold">What happens next</h2>
            <ol className="mt-4 flex flex-col gap-3.5">
              {([
                ["unpaid", `${fn} reviews your request and sends a quote, or suggests another date.`],
                ["held", `You accept and pay to confirm. ${BRAND.name} holds the payment.`],
                ["held", `${fn} does the job and marks it complete. You check it.`],
                ["released", `You confirm and ${fn} is paid. If something's wrong, report it and the money stays put.`],
              ] as const).map(([state, text], i) => (
                <li key={i} className="flex gap-3 text-[0.9375rem] leading-relaxed text-ink-mid">
                  <MoneyGlyph state={state} className="mt-1.5 shrink-0" />
                  <span>{text}</span>
                </li>
              ))}
            </ol>
          </div>
        </aside>
      </div>

      {/* At the page root on purpose: a fixed element inside an animated container anchors to that container. */}
      <div className="book-bar pb-safe lg:hidden">
        <p><LockIcon className="size-4 shrink-0" aria-hidden />Nothing charged now</p>
        <Button type="submit" form="booking-form" size="md" className="min-w-44">Send request</Button>
      </div>
    </div>
  );
}

