import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ArrowRightIcon, BellRingingIcon, CalendarCheckIcon, CaretDownIcon, CheckCircleIcon, CircleIcon, ClockCounterClockwiseIcon, CopyIcon, GiftIcon, HeartIcon, LightningIcon, ListChecksIcon, MedalIcon, PauseIcon, PlayIcon, RepeatIcon, ShareNetworkIcon, SparkleIcon, StarIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { SERVICES, SERVICE_IDS, WEEKDAYS } from "../config";
import { addTodo, bookAgainHref, deleteTodo, finishedAt, savePro, setReminder, updateTodo, useMyHome, type TrustedPro } from "../data/home";
import type { Cadence, Job, ServiceId } from "../data/types";
import { AUTO_ROUTE_AFTER_MINS, backupCandidates, findCustomer, findWorker, logRecurringVisit, MAX_AUTO_ROUTES, renewRecurringCycle, skipRecurringVisit, switchJobToBackupWorker, toggleRecurringPause, useDb } from "../data/store";
import { date, firstName, money } from "../lib/format";
import { customerReferralCode, FREQUENCY_META } from "../lib/loyaltyPolicy";
import { NEXT_JOB, tierFor } from "../lib/tiers";
import { cn } from "../lib/cn";
import { useAction, useToast } from "./Toast";
import { Avatar, Button, LinkButton, Tile, VerifiedBadge } from "./ui";

const CADENCE_LABEL: Record<Cadence, string> = { "2w": "Every 2 weeks", "1m": "Every month", "3m": "Every 3 months" };
const RECURRING: ServiceId[] = ["cleaning", "air_conditioning", "gardening", "pest_control", "laundry"];
const first = (name: string) => name.trim().split(/\s+/)[0];
const dueDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

/** Guesses the service from what someone wrote ("fix the guest bathroom tap" → plumbing). */
const GUESS: [RegExp, ServiceId][] = [
  [/\b(tap|pipe|leak\w*|drain|toilet|shower|sink|water heater|plumb\w*)\b/i, "plumbing"],
  [/\b(socket|switch|wiring|light|bulb|electric\w*|fuse|power)\b/i, "electrical"],
  [/\b(a\/?c|air ?con\w*|aircon)\b/i, "air_conditioning"],
  [/\b(paint\w*|repaint\w*|wall colou?r)\b/i, "painting"],
  [/\b(tile\w*|grout\w*)\b/i, "tiling"],
  [/\b(clean\w*|dust\w*|wash\w* (the )?(sofa|carpet|rug))\b/i, "cleaning"],
  [/\b(garden\w*|lawn|grass|hedge|weed\w*)\b/i, "gardening"],
  [/\b(pest|termite\w*|cockroach\w*|mosquito\w*|rat\w*|bed ?bug\w*)\b/i, "pest_control"],
  [/\b(fridge|freezer|washing machine|cooker|microwave|appliance\w*)\b/i, "appliance_repair"],
  [/\b(door|lock|hinge|cabinet|wardrobe|shelf|shelves|wood\w*)\b/i, "carpentry"],
  [/\b(roof\w*|gutter\w*|ceiling)\b/i, "roofing"],
  [/\b(laundry|iron\w*)\b/i, "laundry"],
  [/\b(assembl\w*|mount\w*|tv bracket|bed frame)\b/i, "handyman"],
  [/\b(cctv|camera\w*|alarm|security)\b/i, "security"],
  [/\b(gate|weld\w*|burglar ?proof\w*|metal)\b/i, "welding"],
];
export const guessService = (text: string) => GUESS.find(([re]) => re.test(text))?.[1];

export function FavoriteButton({ id, name, className, size = "md" }: { id: string; name: string; className?: string; size?: "sm" | "md" | "lg" }) {
  const role = useDb((d) => d.session?.role);
  const saved = useDb((d) => d.session?.role === "customer" && !!d.savedPros?.some((s) => s.workerId === id && (!s.customerId || s.customerId === d.session!.userId)));
  const run = useAction();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  if (role && role !== "customer") return null;
  const label = saved ? `Remove ${first(name)} from My Trusted Pros` : `Save ${first(name)} to My Trusted Pros`;
  const dims = { sm: "size-9", md: "size-10", lg: "size-11" }[size];
  const iconDims = { sm: "size-4", md: "size-4.5", lg: "size-5" }[size];
  return (
    <button type="button" aria-pressed={saved} aria-label={label} title={label}
      onClick={(e) => {
        e.preventDefault(); e.stopPropagation();
        if (!role) { navigate(`/login?as=customer&next=${encodeURIComponent(pathname + search)}`); return; }
        void run(() => savePro(id, !saved), saved ? `${first(name)} removed from My Trusted Pros.` : `${first(name)} saved to My Trusted Pros.`);
      }}
      className={cn("press tap-target grid place-items-center rounded-full backdrop-blur-md active:scale-90",
        saved ? "bg-tile text-kiln shadow-[var(--shadow-card)]" : "bg-tile/85 text-ink-faint hover:bg-tile hover:text-kiln shadow-[var(--shadow-flush)]", dims, className)}>
      <HeartIcon weight={saved ? "fill" : "regular"} className={cn(iconDims, "transition-transform duration-200", saved && "scale-110 text-kiln")} aria-hidden />
    </button>
  );
}

function TrustedProCard({ p }: { p: TrustedPro }) {
  const last = p.lastJob;
  return (
    <li className="trusted-card">
      <div className="trusted-card-top">
        <Avatar name={p.worker.name} id={p.worker.id} src={p.worker.avatar} size="lg" />
        <FavoriteButton id={p.worker.id} name={p.worker.name} size="sm" />
      </div>
      <p className="trusted-name"><Link to={`/workers/${p.worker.id}`}>{p.worker.name}</Link><VerifiedBadge status={p.worker.verification} compact /></p>
      <p className="trusted-meta">{last ? `${SERVICES[last.service].label} · ${date(finishedAt(last))}` : SERVICES[p.worker.services[0]]?.label}</p>
      <p className="trusted-meta">
        {p.lastRating ? <span className="inline-flex items-center gap-1"><StarIcon size={14} weight="fill" className="text-star" aria-hidden />You gave {p.lastRating}</span> : p.saved ? "Saved by you" : `${p.jobs} job${p.jobs === 1 ? "" : "s"}`}
      </p>
      <LinkButton to={bookAgainHref(p)} size="sm" className="mt-auto w-full">Book again</LinkButton>
    </li>
  );
}

/** "Book again": the customer's pros as a strip on Explore and Bookings. */
export function TrustedProsStrip({ service }: { service?: ServiceId | null }) {
  const { pros } = useMyHome();
  const shown = pros.filter((p) => !service || p.worker.services.includes(service)).slice(0, 10);
  if (!shown.length) return null;
  return (
    <section className="trusted-strip" aria-labelledby="trusted-strip-title">
      <div className="trusted-strip-head">
        <h2 id="trusted-strip-title">Book again</h2>
        <Link to="/account#trusted-pros" className="trusted-strip-all">My Trusted Pros<ArrowRightIcon size={14} aria-hidden /></Link>
      </div>
      <ul className="trusted-strip-list">{shown.map((p) => <TrustedProCard key={p.worker.id} p={p} />)}</ul>
    </section>
  );
}

/** Compact Loyalty & Tier Card. */
export function TierCard() {
  const { completed } = useMyHome();
  const { tier, label } = tierFor(completed);
  return (
    <Tile as="section" aria-labelledby="tier-title" className={cn("tier-card", `is-${tier}`)}>
      <span className="tier-medal" aria-hidden><MedalIcon size={24} weight="duotone" /></span>
      <div className="min-w-0 flex-1">
        <h2 id="tier-title" className="tier-title">{label} customer</h2>
        <p className="tier-copy">
          {completed} finished booking{completed === 1 ? "" : "s"} · Get GH₵ 25 off when you refer a friend or book again.
        </p>
      </div>
    </Tile>
  );
}

/**
 * A collapsible list section that starts minimized by default so Account stays clean and scannable.
 * Clicking the row (or linking to #id) opens it.
 */
export function FoldingSection({ id, titleId, icon, title, summary, children }: {
  id: string; titleId: string; icon: ReactNode; title: string; summary: string; hasItems?: boolean; children: ReactNode;
}) {
  const { hash } = useLocation();
  const [open, setOpen] = useState(() => hash === `#${id}`);
  useEffect(() => { if (hash === `#${id}`) setOpen(true); }, [hash, id]);
  return (
    <Tile as="section" id={id} aria-labelledby={titleId} className="home-section scroll-mt-24">
      <h2 id={titleId} className="home-section-title">
        <button type="button" className="home-fold" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen((o) => !o)}>
          {icon}<span className="home-fold-name">{title}</span>
          {!open && <span className="home-fold-summary">{summary}</span>}
          <CaretDownIcon size={18} className="home-fold-caret" aria-hidden />
        </button>
      </h2>
      <div id={`${id}-body`} hidden={!open} className="mt-4">{children}</div>
    </Tile>
  );
}

export function TrustedProsSection() {
  const { pros } = useMyHome();
  return (
    <FoldingSection
      id="trusted-pros"
      titleId="trusted-title"
      icon={<HeartIcon size={22} className="text-icon" aria-hidden />}
      title="My Trusted Pros"
      summary={pros.length ? `${pros.length} saved` : "None"}
    >
      {pros.length ? (
        <ul className="trusted-strip-list is-wrapped">{pros.map((p) => <TrustedProCard key={p.worker.id} p={p} />)}</ul>
      ) : (
        <p className="home-empty">Save a pro with the heart on their profile.</p>
      )}
    </FoldingSection>
  );
}

/** Small jobs noted down before they're forgotten, each one tap from a pro. */
export function HomeTodoSection() {
  const { todos } = useMyHome();
  const run = useAction();
  const [title, setTitle] = useState("");
  const [service, setService] = useState<ServiceId | "">("");
  const [touched, setTouched] = useState(false);
  const guessed = !touched && title ? guessService(title) : undefined;
  const chosen = (touched ? service : guessed ?? service) || undefined;
  const open = todos.filter((t) => t.status === "open");
  const done = todos.filter((t) => t.status === "done").slice(0, 5);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (title.trim().length < 2) return;
    if (await run(() => addTodo(title, chosen))) { setTitle(""); setService(""); setTouched(false); }
  };
  return (
    <FoldingSection id="home-todo" titleId="todo-title" icon={<ListChecksIcon size={22} className="text-icon" aria-hidden />} title="Home to-do"
      summary={open.length ? `${open.length} to do` : done.length ? "All done" : "Empty"}>
      <form className="todo-add" onSubmit={add}>
        <label htmlFor="todo-title-input" className="sr-only">What needs doing?</label>
        <input id="todo-title-input" className="field" maxLength={120} placeholder="Fix the guest bathroom tap" value={title} onChange={(e) => setTitle(e.target.value)} />
        {title.trim() && <>
          <label htmlFor="todo-service" className="sr-only">Service</label>
          <select id="todo-service" className="field" value={chosen ?? ""} onChange={(e) => { setService(e.target.value as ServiceId | ""); setTouched(true); }}>
            <option value="">Service (optional)</option>
            {SERVICE_IDS.map((s) => <option key={s} value={s}>{SERVICES[s].label}</option>)}
          </select>
        </>}
        <Button type="submit" disabled={title.trim().length < 2}>Add</Button>
      </form>
      {open.length > 0 && (
        <ul className="todo-list" aria-label="To do">
          {open.map((t) => (
            <li key={t.id} className="todo-item">
              <button type="button" className="todo-check" aria-label={`Mark “${t.title}” done`} onClick={() => void run(() => updateTodo(t.id, { status: "done" }))}><CircleIcon size={22} aria-hidden /></button>
              <span className="todo-text"><span className="todo-name">{t.title}</span>{t.service && <span className="todo-service">{SERVICES[t.service].label}</span>}</span>
              <LinkButton to={t.service ? `/search?service=${t.service}` : `/search?q=${encodeURIComponent(t.title)}`} size="sm" variant="secondary">Book</LinkButton>
              <button type="button" className="todo-delete" aria-label={`Remove “${t.title}”`} onClick={() => void run(() => deleteTodo(t.id))}><TrashIcon size={18} aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
      {done.length > 0 && (
        <ul className="todo-list is-done" aria-label="Done">
          {done.map((t) => (
            <li key={t.id} className="todo-item">
              <button type="button" className="todo-check is-done" aria-label={`Move “${t.title}” back to the list`} onClick={() => void run(() => updateTodo(t.id, { status: "open" }))}><CheckCircleIcon size={22} weight="fill" aria-hidden /></button>
              <span className="todo-text"><span className="todo-name">{t.title}</span></span>
              <button type="button" className="todo-delete" aria-label={`Remove “${t.title}”`} onClick={() => void run(() => deleteTodo(t.id))}><TrashIcon size={18} aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
    </FoldingSection>
  );
}

/** Reminders to book regular services again. */
export function CareScheduleSection() {
  const { reminders, pros } = useMyHome();
  const workers = useDb((d) => d.workers);
  const run = useAction();
  const [service, setService] = useState<ServiceId>("cleaning");
  const [cadence, setCadence] = useState<Cadence>("1m");
  const free = RECURRING.filter((s) => !reminders.some((r) => r.service === s));
  const pick = free.includes(service) ? service : free[0];
  const soonest = [...reminders].sort((a, b) => a.nextDue.localeCompare(b.nextDue))[0];
  const summary = soonest ? `${SERVICES[soonest.service].label} · ${dueDate(soonest.nextDue)}` : "None";
  return (
    <FoldingSection id="home-care" titleId="care-title" icon={<BellRingingIcon size={22} className="text-icon" aria-hidden />} title="Reminders" summary={summary}>
      {reminders.length > 0 && (
        <ul className="care-list">
          {reminders.map((r) => {
            const w = r.workerId ? workers.find((x) => x.id === r.workerId) : undefined;
            const pro = w ? pros.find((p) => p.worker.id === w.id) : undefined;
            return (
              <li key={r.id} className="care-item">
                <div className="care-head">
                  <div className="care-text">
                    <span className="care-name">{SERVICES[r.service].label}</span>
                    <span className="care-meta">Next {dueDate(r.nextDue)}{w ? ` · ${first(w.name)}` : ""}</span>
                  </div>
                  <button type="button" className="todo-delete" aria-label={`Stop reminders for ${SERVICES[r.service].label}`} onClick={() => void run(() => setReminder(r.service, null), "Reminder stopped.")}><XIcon size={18} aria-hidden /></button>
                </div>
                <div className="care-controls">
                  <label className="sr-only" htmlFor={`cadence-${r.id}`}>How often for {SERVICES[r.service].label}</label>
                  <select id={`cadence-${r.id}`} className="field care-cadence" value={r.cadence} onChange={(e) => void run(() => setReminder(r.service, e.target.value as Cadence, r.workerId, r.jobId), "Reminder updated.")}>
                    {(Object.keys(CADENCE_LABEL) as Cadence[]).map((c) => <option key={c} value={c}>{CADENCE_LABEL[c]}</option>)}
                  </select>
                  {pro && <LinkButton to={bookAgainHref(pro)} size="sm" variant="secondary">Book now</LinkButton>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {pick && (
        <form className="care-add" onSubmit={(e) => { e.preventDefault(); void run(() => setReminder(pick, cadence), "Reminder added."); }}>
          <label htmlFor="care-service" className="sr-only">Service</label>
          <select id="care-service" className="field" value={pick} onChange={(e) => setService(e.target.value as ServiceId)}>
            {free.map((s) => <option key={s} value={s}>{SERVICES[s].label}</option>)}
          </select>
          <label htmlFor="care-cadence" className="sr-only">How often</label>
          <select id="care-cadence" className="field" value={cadence} onChange={(e) => setCadence(e.target.value as Cadence)}>
            {(Object.keys(CADENCE_LABEL) as Cadence[]).map((c) => <option key={c} value={c}>{CADENCE_LABEL[c]}</option>)}
          </select>
          <Button type="submit" variant="secondary">Add</Button>
        </form>
      )}
    </FoldingSection>
  );
}

/**
 * One quiet suggestion after a finished job: the work that often follows it.
 */
export function NextJobCard() {
  const { lastFinished } = useMyHome();
  const bookedSince = useDb((d) => {
    const next = lastFinished && NEXT_JOB[lastFinished.service];
    return !!next && d.jobs.some((j) => j.customerId === lastFinished.customerId && j.service === next.service && j.createdAt > finishedAt(lastFinished));
  });
  const key = lastFinished ? `siesie.next-job.${lastFinished.id}` : "";
  const [hidden, setHidden] = useState(() => { try { return !!key && localStorage.getItem(key) === "1"; } catch { return false; } });
  const next = lastFinished && NEXT_JOB[lastFinished.service];
  const fresh = lastFinished && Date.now() - Date.parse(finishedAt(lastFinished)) < 45 * 86_400_000;
  if (!next || !fresh || bookedSince || hidden) return null;
  return (
    <aside className="next-job" aria-labelledby="next-job-title">
      <span className="next-job-icon" aria-hidden><SparkleIcon size={20} weight="duotone" /></span>
      <div className="next-job-text">
        <p className="next-job-eyebrow">Suggested next</p>
        <h2 id="next-job-title">{next.title}</h2>
        <p>{next.why}</p>
        <LinkButton to={`/search?service=${next.service}`} size="sm" variant="secondary" className="mt-3">Find a {SERVICES[next.service].worker.toLowerCase()}</LinkButton>
      </div>
      <button type="button" className="next-job-close" aria-label="Hide this suggestion" onClick={() => { setHidden(true); try { localStorage.setItem(key, "1"); } catch { /* storage may be unavailable */ } }}><XIcon size={18} aria-hidden /></button>
    </aside>
  );
}

export function CustomerTierTag({ customerId, className }: { customerId: string; className?: string }) {
  const completed = useDb((d) => d.customers.find((c) => c.id === customerId)?.completedBookings ?? d.jobs.filter((j) => j.customerId === customerId && (j.status === "confirmed" || j.status === "closed")).length);
  const { tier, label } = tierFor(completed);
  if (tier === "member") return null;
  return <span className={cn("tier-tag", `is-${tier}`, className)} title={`${completed} finished bookings on Siesie`}><MedalIcon size={14} weight="fill" aria-hidden />{label} customer · {completed} finished</span>;
}

/**
 * Recurring Maintenance Schedule Card (Visit Tracker).
 */
export function RecurringScheduleCard({
  job,
  perspective,
}: {
  job: Job;
  perspective: "customer" | "worker";
}) {
  const run = useAction();
  const navigate = useNavigate();
  const worker = useDb((d) => findWorker(d, job.workerId));
  const [visitNote, setVisitNote] = useState("");
  const schedule = job.schedule;
  if (!schedule || schedule.frequency === "once") return null;

  const meta = FREQUENCY_META[schedule.frequency];
  const visitsDone = schedule.completedVisits.length;
  const totalVisits = schedule.visitsPerCycle;
  const wFirst = worker ? firstName(worker.name) : "your pro";
  const tomorrowIso = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  const tomorrowSkipped = schedule.skippedDates.includes(tomorrowIso);

  return (
    <Tile as="section" aria-labelledby="recurring-plan-title" className="border-brand-edge bg-brand-wash/45 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="recurring-plan-title" className="display-narrow text-lg text-ink">
            {meta.short} · {visitsDone} of {totalVisits} visits done
          </h2>
          {schedule.daysOfWeek.length > 0 && (
            <p className="text-xs text-ink-mid">
              {schedule.daysOfWeek.map((d) => WEEKDAYS[d]).join(" · ")}
              {schedule.paused ? " · Paused" : ""}
            </p>
          )}
        </div>
        <span className="rounded-full bg-tile px-2.5 py-0.5 text-xs font-bold text-brand">
          Week #{schedule.cycleNumber}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Visit progress">
        {Array.from({ length: totalVisits }).map((_, idx) => {
          const stamped = schedule.completedVisits[idx];
          return (
            <span
              key={idx}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-bold",
                stamped ? "border-celadon bg-celadon-wash text-celadon-deep" : "border-line bg-tile text-ink-soft",
              )}
            >
              {stamped ? <CheckCircleIcon size={14} weight="fill" aria-hidden /> : <CircleIcon size={14} aria-hidden />}
              Day {idx + 1}
            </span>
          );
        })}
      </div>

      {perspective === "worker" && job.status === "in_progress" && (
        <form
          className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run(
              () => logRecurringVisit(job.id, visitNote || `Completed visit ${visitsDone + 1}`),
              `Visit ${visitsDone + 1} logged.`,
            );
            if (ok) setVisitNote("");
          }}
        >
          <input
            type="text"
            className="field flex-1 text-sm"
            maxLength={140}
            placeholder="Quick note (optional)"
            value={visitNote}
            onChange={(e) => setVisitNote(e.target.value)}
            aria-label="Daily visit note"
          />
          <Button type="submit" size="sm">
            <CalendarCheckIcon size={16} aria-hidden />
            Log day {Math.min(totalVisits, visitsDone + 1)}
          </Button>
        </form>
      )}

      {perspective === "customer" && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          {(job.status === "in_progress" || job.status === "quoted") && (
            <>
              <Button
                size="sm"
                variant="secondary"
                disabled={tomorrowSkipped}
                onClick={() =>
                  void run(
                    () => skipRecurringVisit(job.id, tomorrowIso),
                    "Tomorrow skipped.",
                  )
                }
              >
                {tomorrowSkipped ? "Tomorrow skipped" : "Skip tomorrow"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void run(
                    () => toggleRecurringPause(job.id),
                    schedule.paused ? "Schedule resumed." : "Schedule paused.",
                  )
                }
              >
                {schedule.paused ? <PlayIcon size={15} aria-hidden /> : <PauseIcon size={15} aria-hidden />}
                {schedule.paused ? "Resume" : "Pause"}
              </Button>
            </>
          )}
          {(job.status === "confirmed" || job.status === "closed") && (
            <Button
              size="sm"
              onClick={async () => {
                let nextId = "";
                const ok = await run(async () => {
                  nextId = await renewRecurringCycle(job.id);
                }, `Next week ready with ${wFirst}.`);
                if (ok && nextId) navigate(`/jobs/${nextId}`);
              }}
            >
              <RepeatIcon size={16} aria-hidden />
              Renew next week
            </Button>
          )}
        </div>
      )}
    </Tile>
  );
}

/**
 * Fast-Quote Backup Matcher when waiting on a reply.
 */
export function FastQuoteBackupPanel({ job }: { job: Job }) {
  const run = useAction();
  // Same rule as automatic routing: verified, covers the area, available now, not tried before.
  const backups = useDb((d) => backupCandidates(d, job).slice(0, 2));
  const autoAt = job.autoBackupMatch && !job.routingDone && (job.autoRoutes ?? 0) < MAX_AUTO_ROUTES
    ? new Date(Date.parse(job.assignedAt ?? job.createdAt) + AUTO_ROUTE_AFTER_MINS * 60_000)
    : null;
  if (job.status !== "requested" || backups.length === 0) return null;

  return (
    <Tile as="section" aria-labelledby="fast-quote-title" className="border-line bg-tile-dim p-4">
      <div className="flex items-start gap-2.5">
        <LightningIcon size={18} weight="fill" className="mt-0.5 shrink-0 text-brand" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 id="fast-quote-title" className="text-sm font-bold text-ink">
            Need a faster reply? Switch to an available pro nearby
          </h3>
          {autoAt && autoAt.getTime() > Date.now() && (
            <p className="mt-1 text-xs text-ink-soft">
              No reply by {autoAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}? We'll send it to the next available pro for you.
            </p>
          )}
          <ul className="mt-2.5 grid gap-2 sm:grid-cols-2">
            {backups.map((b) => (
              <li
                key={b.id}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-tile)] border border-line bg-tile p-2.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Avatar name={b.name} id={b.id} src={b.avatar} size="sm" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-ink">{b.name}</p>
                    <p className="truncate text-xs text-ink-soft">
                      From {money(b.pricing.from, { whole: true })}
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    void run(
                      () => switchJobToBackupWorker(job.id, b.id),
                      `Switched to ${firstName(b.name)}.`,
                    )
                  }
                >
                  Switch
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Tile>
  );
}

/**
 * Compact Shareable Pro & Referral Card ("Give GH₵ 25, get GH₵ 25").
 */
export function ShareProAndReferralCard({
  workerId,
  workerName,
  serviceLabel,
}: {
  workerId?: string;
  workerName?: string;
  serviceLabel?: string;
}) {
  const toast = useToast();
  const customer = useDb((d) => (d.session?.role === "customer" ? findCustomer(d, d.session.userId) : undefined));
  const code = customer ? customerReferralCode(customer) : "SIESIE25";
  const sharePath = workerId ? `/workers/${workerId}?ref=${encodeURIComponent(code)}` : `/?ref=${encodeURIComponent(code)}`;
  const shareUrl = `${typeof window !== "undefined" ? window.location.origin : "https://siesie.app"}${sharePath}`;
  const wFirst = workerName ? firstName(workerName) : null;
  const message = wFirst
    ? `I booked ${workerName} (${serviceLabel ?? "verified pro"}) on Siesie! Use my link for GH₵ 25 off your first booking: ${shareUrl}`
    : `Use my Siesie link for GH₵ 25 off your first home service booking: ${shareUrl}`;
  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(message)}`;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast("Link copied! Share it to give GH₵ 25 and get GH₵ 25.");
    } catch {
      toast(`Referral code: ${code}`);
    }
  };

  return (
    <Tile as="section" aria-labelledby="referral-card-title" className="border-brand-edge bg-brand-wash/50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <GiftIcon size={22} weight="duotone" className="shrink-0 text-brand" aria-hidden />
          <div className="min-w-0">
            <h3 id="referral-card-title" className="font-display text-base font-bold text-ink">
              {wFirst ? `Share ${wFirst} · Give GH₵ 25, get GH₵ 25` : "Refer a friend · Give GH₵ 25, get GH₵ 25"}
            </h3>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={whatsappHref}
            target="_blank"
            rel="noopener noreferrer"
            className="press inline-flex min-h-9 items-center gap-1.5 rounded-full bg-brand-fill px-3.5 text-xs font-bold text-on-brand hover:bg-brand-hover"
          >
            <ShareNetworkIcon size={14} weight="bold" aria-hidden />
            Share
          </a>
          <Button size="sm" variant="secondary" onClick={() => void copyLink()}>
            <CopyIcon size={14} aria-hidden />
            Copy link
          </Button>
        </div>
      </div>
    </Tile>
  );
}

/**
 * Post-Job 1-Tap Reminder & Share Prompt.
 */
export function PostJobRetentionCard({ job }: { job: Job }) {
  const run = useAction();
  const worker = useDb((d) => findWorker(d, job.workerId));
  if (!worker || (job.status !== "confirmed" && job.status !== "closed")) return null;
  const wFirst = firstName(worker.name);
  const serviceLabel = SERVICES[job.service].label;

  return (
    <div className="flex flex-col gap-3">
      <Tile as="section" aria-labelledby="post-job-rebook-title" className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="post-job-rebook-title" className="font-display text-base font-bold text-ink">
            Book {wFirst} again?
          </h3>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void run(
                  () => setReminder(job.service, "1m", worker.id, job.id),
                  `Monthly reminder set with ${wFirst}.`,
                )
              }
            >
              <BellRingingIcon size={15} aria-hidden />
              Remind me in 1 month
            </Button>
            <LinkButton
              to={`/book/${worker.id}?again=${encodeURIComponent(job.id)}&frequency=daily`}
              size="sm"
            >
              <RepeatIcon size={15} aria-hidden />
              Book again
            </LinkButton>
          </div>
        </div>
      </Tile>

      <ShareProAndReferralCard
        workerId={worker.id}
        workerName={worker.name}
        serviceLabel={serviceLabel}
      />
    </div>
  );
}

/**
 * Completed bookings history list, minimized by default and titled simply "History".
 */
export function PropertyMaintenancePassport() {
  const me = useDb((d) => (d.session?.role === "customer" ? d.session.userId : undefined));
  const finishedJobs = useDb((d) =>
    d.jobs
      .filter((j) => j.customerId === me && (j.status === "confirmed" || j.status === "closed"))
      .sort((a, b) => finishedAt(b).localeCompare(finishedAt(a))),
  );
  const workers = useDb((d) => d.workers);

  return (
    <FoldingSection
      id="history"
      titleId="history-title"
      icon={<ClockCounterClockwiseIcon size={22} className="text-icon" aria-hidden />}
      title="History"
      summary={finishedJobs.length ? `${finishedJobs.length} job${finishedJobs.length === 1 ? "" : "s"}` : "Empty"}
    >
      {finishedJobs.length === 0 ? (
        <p className="home-empty">Completed bookings appear here.</p>
      ) : (
        <ul className="divide-y divide-line">
          {finishedJobs.map((j) => {
            const w = workers.find((x) => x.id === j.workerId);
            const amt = j.payment?.amount ?? j.quote?.amount ?? 0;
            return (
              <li key={j.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <Link to={`/jobs/${j.id}`} className="block truncate font-bold text-ink hover:text-brand hover:underline">
                    {j.title}
                  </Link>
                  <p className="truncate text-xs text-ink-soft">
                    {w ? w.name : SERVICES[j.service].label} · {date(finishedAt(j), true)}
                  </p>
                </div>
                <span className="figure shrink-0 font-bold text-ink">{money(amt)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </FoldingSection>
  );
}
