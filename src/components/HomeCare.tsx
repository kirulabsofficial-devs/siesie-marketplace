import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ArrowRightIcon, BellRingingIcon, CaretDownIcon, CheckCircleIcon, HeartIcon, CircleIcon, ListChecksIcon, MedalIcon, SparkleIcon, StarIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { SERVICES, SERVICE_IDS } from "../config";
import { addTodo, bookAgainHref, deleteTodo, finishedAt, savePro, setReminder, updateTodo, useMyHome, type TrustedPro } from "../data/home";
import type { Cadence, ServiceId } from "../data/types";
import { useDb } from "../data/store";
import { date } from "../lib/format";
import { NEXT_JOB, tierFor } from "../lib/tiers";
import { cn } from "../lib/cn";
import { useAction } from "./Toast";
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
      <LinkButton to={bookAgainHref(p)} size="sm" className="mt-auto w-full">Book again</LinkButton>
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

/** Recognition, not rewards: Member, Regular, Trusted. */
export function TierCard() {
  const { completed } = useMyHome();
  const { tier, label, next } = tierFor(completed);
  return (
    <Tile as="section" aria-labelledby="tier-title" className={cn("tier-card", `is-${tier}`)}>
      <span className="tier-medal" aria-hidden><MedalIcon size={26} weight="duotone" /></span>
      <div>
        <h2 id="tier-title" className="tier-title">{label} customer</h2>
        <p className="tier-copy">
          {completed} finished booking{completed === 1 ? "" : "s"}.{" "}
          {tier === "member" ? "Finish two bookings to become a Regular: pros see it on your requests." : tier === "regular" ? "Pros see you're a Regular when you send a request." : "Pros see you're a Trusted customer when you send a request."}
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
