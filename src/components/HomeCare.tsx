import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ArrowRightIcon, BellRingingIcon, CalendarCheckIcon, CaretDownIcon, CheckCircleIcon, CircleIcon, CopyIcon, GiftIcon, HeartIcon, LightningIcon, ListChecksIcon, MedalIcon, PauseIcon, PlayIcon, RepeatIcon, ShareNetworkIcon, ShieldCheckIcon, SparkleIcon, StarIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { BRAND, SERVICES, SERVICE_IDS, WEEKDAYS } from "../config";
import { addTodo, bookAgainHref, deleteTodo, finishedAt, savePro, setReminder, updateTodo, useMyHome, type TrustedPro } from "../data/home";
import type { Cadence, Job, ServiceId } from "../data/types";
import { findCustomer, findWorker, logRecurringVisit, renewRecurringCycle, skipRecurringVisit, switchJobToBackupWorker, toggleRecurringPause, useDb } from "../data/store";
import { date, firstName, money } from "../lib/format";
import { customerReferralCode, FREQUENCY_META, jobWarrantyCertificateId } from "../lib/loyaltyPolicy";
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

/**
 * The heart on a pro: saves them to My Trusted Pros on the customer's account (every
 * device, and the Book again strip). Guests are asked to log in; pros and admins don't save pros.
 */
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
      // tap-target keeps the circle visually light on a small card while the touchable area still reaches 44px.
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
        {p.lastRating ? <span className="inline-flex items-center gap-1"><StarIcon size={14} weight="fill" className="text-star" aria-hidden />You gave {p.lastRating}</span> : p.saved ? "Saved by you" : `${p.jobs} job${p.jobs === 1 ? "" : "s"} together`}
      </p>
      <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-celadon-wash px-2 py-0.5 text-xs font-bold text-celadon-deep">
        <SparkleIcon size={12} weight="fill" aria-hidden />
        GH₵ 25 off repeat booking
      </p>
      <div className="mt-auto flex flex-col gap-1.5 pt-2">
        <LinkButton to={bookAgainHref(p)} size="sm" className="w-full">Book again</LinkButton>
        <Link to={`${bookAgainHref(p)}${bookAgainHref(p).includes("?") ? "&" : "?"}frequency=daily`} className="text-center text-xs font-bold text-brand hover:underline">
          Or start daily / weekly plan →
        </Link>
      </div>
    </li>
  );
}

/** "Book again": the customer's pros as a strip on Explore. Only for customers with a finished booking or a saved pro. */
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

/** Simple Recognition & Loyalty Card: Member, Regular, Trusted + GH₵ 25 Referral & Repeat Reward. */
export function TierCard() {
  const { completed } = useMyHome();
  const { tier, label, next, perk } = tierFor(completed);
  return (
    <Tile as="section" aria-labelledby="tier-title" className={cn("tier-card", `is-${tier}`)}>
      <span className="tier-medal" aria-hidden><MedalIcon size={26} weight="duotone" /></span>
      <div className="flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="tier-title" className="tier-title">{label} customer</h2>
          <span className="rounded-full bg-brand-wash px-2.5 py-0.5 text-xs font-bold text-brand">
            GH₵ 25 Reward Policy
          </span>
        </div>
        <p className="tier-copy">
          {completed} finished booking{completed === 1 ? "" : "s"}. {perk}
          {next && tier !== "member" ? ` ${next.remaining} more to ${next.label}.` : ""}
        </p>
      </div>
    </Tile>
  );
}

export function TrustedProsSection() {
  const { pros } = useMyHome();
  return (
    <Tile as="section" id="trusted-pros" aria-labelledby="trusted-title" className="home-section scroll-mt-24">
      <h2 id="trusted-title" className="home-section-title">My Trusted Pros</h2>
      <p className="home-section-lead">Pros you've booked or saved, ready to book again.</p>
      {pros.length ? <ul className="trusted-strip-list is-wrapped">{pros.map((p) => <TrustedProCard key={p.worker.id} p={p} />)}</ul>
        : <p className="home-empty">Save a pro with the bookmark on their profile.</p>}
    </Tile>
  );
}

/**
 * A home section that folds to its title line, with a one-line summary while folded. It starts
 * open when it has something in it and folded when it's empty; once the person opens or folds
 * it, that choice is kept on this device. A link to it (/account#home-care) always opens it.
 */
function FoldingSection({ id, titleId, icon, title, summary, hasItems, children }: {
  id: string; titleId: string; icon: ReactNode; title: string; summary: string; hasItems: boolean; children: ReactNode;
}) {
  const key = `siesie.fold.${id}`;
  const { hash } = useLocation();
  const [chosen, setChosen] = useState<boolean | null>(() => { try { const v = localStorage.getItem(key); return v === null ? null : v === "1"; } catch { return null; } });
  useEffect(() => { if (hash === `#${id}`) setChosen(true); }, [hash, id]);
  const open = chosen ?? hasItems;
  const toggle = () => {
    setChosen(!open);
    try { localStorage.setItem(key, open ? "0" : "1"); } catch { /* storage may be disabled */ }
  };
  return (
    <Tile as="section" id={id} aria-labelledby={titleId} className="home-section scroll-mt-24">
      <h2 id={titleId} className="home-section-title">
        <button type="button" className="home-fold" aria-expanded={open} aria-controls={`${id}-body`} onClick={toggle}>
          {icon}<span className="home-fold-name">{title}</span>
          {!open && <span className="home-fold-summary">{summary}</span>}
          <CaretDownIcon size={18} className="home-fold-caret" aria-hidden />
        </button>
      </h2>
      <div id={`${id}-body`} hidden={!open}>{children}</div>
    </Tile>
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
      summary={open.length ? `${open.length} to do` : done.length ? "All done" : "Nothing yet"} hasItems={open.length > 0}>
      <p className="home-section-lead">Jot it down now, book a pro later.</p>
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
              <LinkButton to={t.service ? `/search?service=${t.service}` : `/search?q=${encodeURIComponent(t.title)}`} size="sm" variant="secondary">Find a worker</LinkButton>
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

/** Home Care Schedule: reminders to book a service again, delivered in the Siesie thread when due. */
export function CareScheduleSection() {
  const { reminders, pros } = useMyHome();
  const workers = useDb((d) => d.workers);
  const run = useAction();
  const [service, setService] = useState<ServiceId>("cleaning");
  const [cadence, setCadence] = useState<Cadence>("1m");
  const free = RECURRING.filter((s) => !reminders.some((r) => r.service === s));
  const pick = free.includes(service) ? service : free[0];
  const soonest = [...reminders].sort((a, b) => a.nextDue.localeCompare(b.nextDue))[0];
  const summary = soonest ? `${SERVICES[soonest.service].label} · ${dueDate(soonest.nextDue)}${reminders.length > 1 ? ` +${reminders.length - 1}` : ""}` : "None set";
  return (
    <FoldingSection id="home-care" titleId="care-title" icon={<BellRingingIcon size={22} className="text-icon" aria-hidden />} title="Home Care Schedule" summary={summary} hasItems={reminders.length > 0}>
      <p className="home-section-lead">Reminders to rebook regular jobs, sent to your Siesie messages.</p>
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
                    <span className="care-meta">Next reminder {dueDate(r.nextDue)}{w ? ` · with ${first(w.name)}` : ""}</span>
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
        <form className="care-add" onSubmit={(e) => { e.preventDefault(); void run(() => setReminder(pick, cadence), "Reminder added. It arrives in your Siesie messages."); }}>
          <label htmlFor="care-service" className="sr-only">Service</label>
          <select id="care-service" className="field" value={pick} onChange={(e) => setService(e.target.value as ServiceId)}>
            {free.map((s) => <option key={s} value={s}>{SERVICES[s].label}</option>)}
          </select>
          <label htmlFor="care-cadence" className="sr-only">How often</label>
          <select id="care-cadence" className="field" value={cadence} onChange={(e) => setCadence(e.target.value as Cadence)}>
            {(Object.keys(CADENCE_LABEL) as Cadence[]).map((c) => <option key={c} value={c}>{CADENCE_LABEL[c]}</option>)}
          </select>
          <Button type="submit" variant="secondary">Add reminder</Button>
        </form>
      )}
    </FoldingSection>
  );
}

/**
 * One quiet suggestion after a finished job: the work that often follows it. Hidden once
 * the customer books that service or dismisses it.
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
        <p className="next-job-eyebrow">After your {SERVICES[lastFinished.service].label.toLowerCase()} job</p>
        <h2 id="next-job-title">{next.title}</h2>
        <p>{next.why}</p>
        <LinkButton to={`/search?service=${next.service}`} size="sm" variant="secondary" className="mt-3">Find a {SERVICES[next.service].worker.toLowerCase()}</LinkButton>
      </div>
      <button type="button" className="next-job-close" aria-label="Hide this suggestion" onClick={() => { setHidden(true); try { localStorage.setItem(key, "1"); } catch { /* storage may be unavailable */ } }}><XIcon size={18} aria-hidden /></button>
    </aside>
  );
}

/** What a pro sees about a customer's history: "Regular customer · 3 finished bookings". New customers show nothing. */
export function CustomerTierTag({ customerId, className }: { customerId: string; className?: string }) {
  const completed = useDb((d) => d.customers.find((c) => c.id === customerId)?.completedBookings ?? d.jobs.filter((j) => j.customerId === customerId && (j.status === "confirmed" || j.status === "closed")).length);
  const { tier, label } = tierFor(completed);
  if (tier === "member") return null;
  return <span className={cn("tier-tag", `is-${tier}`, className)} title={`${completed} finished bookings on Siesie`}><MedalIcon size={14} weight="fill" aria-hidden />{label} customer · {completed} finished</span>;
}

/**
 * Daily & Recurring Maintenance Schedule Card (Weekly Escrow Cycle & Visit Stamp Tracker).
 * Rendered on both CustomerJob and WorkerJob when a booking has a recurring schedule.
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
  const progressPct = Math.min(100, Math.round((visitsDone / Math.max(1, totalVisits)) * 100));
  const wFirst = worker ? firstName(worker.name) : "your pro";
  const tomorrowIso = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  const tomorrowSkipped = schedule.skippedDates.includes(tomorrowIso);

  return (
    <Tile as="section" aria-labelledby="recurring-plan-title" className="border-brand-edge bg-brand-wash/45 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-brand">
            <RepeatIcon size={15} weight="bold" aria-hidden />
            {meta.short} · Escrow Cycle #{schedule.cycleNumber}
          </p>
          <h2 id="recurring-plan-title" className="display-narrow mt-1 text-xl text-ink">
            {visitsDone} of {totalVisits} visit{totalVisits === 1 ? "" : "s"} completed this cycle
          </h2>
          {schedule.daysOfWeek.length > 0 && (
            <p className="mt-1 text-sm text-ink-mid">
              Scheduled days: <strong>{schedule.daysOfWeek.map((d) => WEEKDAYS[d]).join(" · ")}</strong>
              {schedule.autoBackupPro ? " · 2 km Backup Pro covered" : ""}
              {schedule.paused ? " · (Paused)" : ""}
            </p>
          )}
        </div>
        <span className="rounded-full bg-tile px-3 py-1 text-xs font-bold text-brand shadow-[var(--shadow-flush)]">
          {progressPct}% of cycle
        </span>
      </div>

      {/* Visit Progress Pills */}
      <div className="mt-4 flex flex-wrap gap-2" aria-label="Cycle visit stamps">
        {Array.from({ length: totalVisits }).map((_, idx) => {
          const stamped = schedule.completedVisits[idx];
          return (
            <div
              key={idx}
              className={cn(
                "flex min-w-28 flex-1 items-center gap-2 rounded-[var(--radius-tile)] border px-3 py-2 text-xs font-bold",
                stamped
                  ? "border-celadon bg-celadon-wash text-celadon-deep"
                  : "border-line bg-tile text-ink-soft",
              )}
            >
              {stamped ? (
                <CheckCircleIcon size={16} weight="fill" className="shrink-0 text-celadon" aria-hidden />
              ) : (
                <CircleIcon size={16} className="shrink-0 text-ink-faint" aria-hidden />
              )}
              <div className="min-w-0">
                <div className="truncate">Visit {idx + 1}</div>
                <div className="truncate font-normal opacity-80">
                  {stamped ? date(stamped.at) : "Upcoming"}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Logged Visit Notes */}
      {schedule.completedVisits.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5 rounded-[var(--radius-tile)] bg-tile p-3 text-xs text-ink-mid">
          {schedule.completedVisits.map((v, i) => (
            <li key={v.id} className="flex items-center justify-between gap-2">
              <span>
                <strong>Visit {i + 1}:</strong> {v.note}
              </span>
              <span className="shrink-0 text-ink-faint">{date(v.at)}</span>
            </li>
          ))}
        </ul>
      )}

      {/* Worker Perspective: Log Today's Daily Visit */}
      {perspective === "worker" && job.status === "in_progress" && (
        <form
          className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run(
              () => logRecurringVisit(job.id, visitNote || `Completed daily maintenance visit ${visitsDone + 1}`),
              `Visit ${visitsDone + 1} of ${totalVisits} logged.`,
            );
            if (ok) setVisitNote("");
          }}
        >
          <input
            type="text"
            className="field flex-1 text-sm"
            maxLength={140}
            placeholder={`Note for visit ${visitsDone + 1} (e.g. Cleaned kitchen, living room & compound)`}
            value={visitNote}
            onChange={(e) => setVisitNote(e.target.value)}
            aria-label="Daily visit note"
          />
          <Button type="submit" size="sm">
            <CalendarCheckIcon size={16} aria-hidden />
            Log visit {Math.min(totalVisits, visitsDone + 1)} of {totalVisits}
          </Button>
        </form>
      )}

      {/* Customer Perspective: Skip Next Day, Pause Plan, or Renew Next Weekly Cycle */}
      {perspective === "customer" && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <p className="text-xs text-ink-mid">
            {job.status === "in_progress"
              ? `You only confirm once when all ${totalVisits} visits in Cycle #${schedule.cycleNumber} are done.`
              : `Cycle #${schedule.cycleNumber} is ${job.status.replace("_", " ")}.`}
          </p>
          <div className="flex flex-wrap gap-2">
            {(job.status === "in_progress" || job.status === "quoted") && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={tomorrowSkipped}
                  onClick={() =>
                    void run(
                      () => skipRecurringVisit(job.id, tomorrowIso),
                      "Tomorrow's visit skipped. Your escrow visit credit rolls over automatically.",
                    )
                  }
                >
                  {tomorrowSkipped ? "Tomorrow skipped (credit rolled over)" : "Skip tomorrow & roll over"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void run(
                      () => toggleRecurringPause(job.id),
                      schedule.paused ? "Maintenance schedule resumed." : "Maintenance schedule paused.",
                    )
                  }
                >
                  {schedule.paused ? <PlayIcon size={15} aria-hidden /> : <PauseIcon size={15} aria-hidden />}
                  {schedule.paused ? "Resume plan" : "Pause plan"}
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
                  }, `Cycle #${schedule.cycleNumber + 1} ready with ${wFirst}. Fund escrow to start the week.`);
                  if (ok && nextId) navigate(`/jobs/${nextId}`);
                }}
              >
                <RepeatIcon size={16} aria-hidden />
                Start Cycle #{schedule.cycleNumber + 1} with {wFirst}
              </Button>
            )}
          </div>
        </div>
      )}
    </Tile>
  );
}

/**
 * Time-to-First-Quote Backup Professional Matcher.
 * Shown when a booking is still in `requested` status so the customer never abandons the app waiting for a slow reply.
 */
export function FastQuoteBackupPanel({ job }: { job: Job }) {
  const run = useAction();
  const backups = useDb((d) =>
    d.workers
      .filter(
        (w) =>
          w.id !== job.workerId &&
          w.verification === "verified" &&
          w.services.includes(job.service) &&
          (w.areas.includes(job.area) || w.baseArea === job.area),
      )
      .slice(0, 2),
  );
  if (job.status !== "requested" || backups.length === 0) return null;

  return (
    <Tile as="section" aria-labelledby="fast-quote-title" className="border-line bg-tile-dim p-4 sm:p-5">
      <div className="flex items-start gap-2.5">
        <LightningIcon size={20} weight="fill" className="mt-0.5 shrink-0 text-brand" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 id="fast-quote-title" className="text-base font-bold text-ink">
            Need a faster quote? ({backups.length} verified backup {backups.length === 1 ? "pro" : "pros"} online in {job.area})
          </h3>
          <p className="mt-0.5 text-sm text-ink-soft">
            In a rush? Switch this request in one tap to another Ghana Card–verified {SERVICES[job.service].worker.toLowerCase()} nearby without re-typing your job details.
          </p>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {backups.map((b) => (
              <li
                key={b.id}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-tile)] border border-line bg-tile p-3"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Avatar name={b.name} id={b.id} src={b.avatar} size="sm" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-ink">{b.name}</p>
                    <p className="truncate text-xs text-ink-soft">
                      {b.baseArea} · From {money(b.pricing.from, { whole: true })}
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    void run(
                      () => switchJobToBackupWorker(job.id, b.id),
                      `Request switched to ${firstName(b.name)}. They've been notified.`,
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
 * Stop Offline Leakage: Official Siesie Escrow Workmanship Warranty & Redo Shield Banner.
 * Makes it clear that only bookings paid inside Siesie Escrow carry the 48h/72h warranty, redo guarantee, and repeat loyalty perks.
 */
export function EscrowWarrantyShieldCard({ job }: { job: Job }) {
  const certId = jobWarrantyCertificateId(job);

  return (
    <Tile as="section" aria-labelledby="warranty-shield-title" className="border-line bg-tile p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <ShieldCheckIcon size={24} weight="duotone" className="mt-0.5 shrink-0 text-brand" aria-hidden />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="warranty-shield-title" className="text-base font-bold text-ink">
                Siesie 48-Hour Escrow Warranty &amp; GH₵ 25 Loyalty Reward
              </h3>
              <span className="reference rounded bg-grout px-2 py-0.5 text-xs font-bold text-ink-mid">
                {certId}
              </span>
            </div>
            <p className="mt-1 text-sm text-ink-soft">
              Protected by {BRAND.name} Escrow. Money only moves when you confirm the work is done, and you get <strong>GH₵ 25 off</strong> when you refer a friend or book again.
            </p>
          </div>
        </div>
      </div>
    </Tile>
  );
}

/**
 * Shareable Pro & Neighbourhood Referral Card ("Give GH₵ 25, Get GH₵ 25").
 * Can be rendered for a specific pro (after a great job or on their profile) or on the customer's Account tab.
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
  const code = customer ? customerReferralCode(customer) : "SIESIE-GH-25";
  const sharePath = workerId ? `/workers/${workerId}?ref=${encodeURIComponent(code)}` : `/?ref=${encodeURIComponent(code)}`;
  const shareUrl = `${typeof window !== "undefined" ? window.location.origin : "https://siesie.app"}${sharePath}`;
  const wFirst = workerName ? firstName(workerName) : null;
  const message = wFirst
    ? `I booked ${workerName} (${serviceLabel ?? "verified pro"}) on Siesie and the work was great! Use my link for GH₵ 25 off your first escrow-protected home booking: ${shareUrl}`
    : `Use my Siesie code (${code}) for GH₵ 25 off your first verified plumber, cleaner, electrician or tiler in Accra, Tema & Kumasi: ${shareUrl}`;
  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(message)}`;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast(`Referral link copied (${code})! Share it with a neighbour.`);
    } catch {
      toast(`Your referral code is ${code}`);
    }
  };

  return (
    <Tile as="section" aria-labelledby="referral-card-title" className="border-brand-edge bg-brand-wash/50 p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <GiftIcon size={24} weight="duotone" className="mt-0.5 shrink-0 text-brand" aria-hidden />
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-brand">
              Neighbourhood Referral · Code {code}
            </p>
            <h3 id="referral-card-title" className="display-narrow mt-0.5 text-lg text-ink">
              {wFirst ? `Recommend ${wFirst} to a neighbour — Give GH₵ 25, Get GH₵ 25` : "Give GH₵ 25, Get GH₵ 25 for every neighbour you invite"}
            </h3>
            <p className="mt-1 text-sm text-ink-mid">
              Share {wFirst ? `${wFirst}'s verified profile` : "Siesie"} on WhatsApp. Your neighbour gets <strong>GH₵ 25 off</strong> their first booking of GH₵ 120+, and you get <strong>GH₵ 25 Siesie credit</strong> when their job finishes.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={whatsappHref}
            target="_blank"
            rel="noopener noreferrer"
            className="press inline-flex min-h-10 items-center gap-1.5 rounded-full bg-brand-fill px-4 text-sm font-bold text-on-brand hover:bg-brand-hover"
          >
            <ShareNetworkIcon size={16} weight="bold" aria-hidden />
            Share on WhatsApp
          </a>
          <Button size="sm" variant="secondary" onClick={() => void copyLink()}>
            <CopyIcon size={15} aria-hidden />
            Copy link
          </Button>
        </div>
      </div>
    </Tile>
  );
}

/**
 * Post-Job 1-Tap Recurring Reminder & Rebook Prompt (shown on CustomerJob once confirmed/closed).
 */
export function PostJobRetentionCard({ job }: { job: Job }) {
  const run = useAction();
  const worker = useDb((d) => findWorker(d, job.workerId));
  if (!worker || (job.status !== "confirmed" && job.status !== "closed")) return null;
  const wFirst = firstName(worker.name);
  const serviceLabel = SERVICES[job.service].label;

  return (
    <div className="flex flex-col gap-4">
      <Tile as="section" aria-labelledby="post-job-rebook-title" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-brand">
              1-Tap Repeat &amp; Maintenance Schedule
            </p>
            <h3 id="post-job-rebook-title" className="display-narrow mt-0.5 text-lg text-ink">
              Want {wFirst} back for regular {serviceLabel.toLowerCase()}?
            </h3>
            <p className="mt-1 text-sm text-ink-soft">
              Set a 1-tap reminder in your Siesie inbox, or start a daily/weekly maintenance plan with {wFirst} at your repeat loyalty rate.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {(["2w", "1m", "3m"] as Cadence[]).map((cad) => (
              <Button
                key={cad}
                size="sm"
                variant="secondary"
                onClick={() =>
                  void run(
                    () => setReminder(job.service, cad, worker.id, job.id),
                    `Reminder set (${CADENCE_LABEL[cad].toLowerCase()}) with ${wFirst}.`,
                  )
                }
              >
                <BellRingingIcon size={15} aria-hidden />
                Remind me {CADENCE_LABEL[cad].toLowerCase()}
              </Button>
            ))}
            <LinkButton
              to={`/book/${worker.id}?again=${encodeURIComponent(job.id)}&frequency=daily`}
              size="sm"
            >
              <RepeatIcon size={15} aria-hidden />
              Start daily / weekly plan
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
 * Digital Property Maintenance Log ("Property Passport"):
 * Keeps all verified completed jobs, warranty certificates, and receipts in one official home log so customers never want to book off-platform.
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
      id="property-passport"
      titleId="passport-title"
      icon={<ShieldCheckIcon size={22} className="text-icon" aria-hidden />}
      title="Home Maintenance Log & Warranties"
      summary={finishedJobs.length ? `${finishedJobs.length} verified record${finishedJobs.length === 1 ? "" : "s"}` : "No records yet"}
      hasItems={finishedJobs.length > 0}
    >
      <p className="home-section-lead">
        Your official property service history, escrow receipts, and workmanship warranty certificates.
      </p>
      {finishedJobs.length === 0 ? (
        <p className="home-empty">
          Every job you pay for through Siesie Escrow is automatically logged here with its warranty certificate and receipt.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-line">
          {finishedJobs.map((j) => {
            const w = workers.find((x) => x.id === j.workerId);
            const amt = j.payment?.amount ?? j.quote?.amount ?? 0;
            return (
              <li key={j.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div>
                  <Link to={`/jobs/${j.id}`} className="font-bold text-ink hover:text-brand hover:underline">
                    {j.title}
                  </Link>
                  <p className="text-xs text-ink-soft">
                    {SERVICES[j.service].label} · {w ? w.name : "Verified pro"} · {date(finishedAt(j), true)} · {j.area}
                  </p>
                </div>
                <div className="flex items-center gap-3 text-right">
                  <span className="reference rounded bg-celadon-wash px-2 py-0.5 text-xs font-bold text-celadon-deep">
                    {jobWarrantyCertificateId(j)}
                  </span>
                  <span className="figure font-bold text-ink">{money(amt)}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </FoldingSection>
  );
}
