import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router";
import { ArrowsClockwiseIcon, BellRingingIcon, LifebuoyIcon, MagnifyingGlassIcon, PhoneIcon, StarIcon, ThumbsUpIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { TAGS } from "../../../supabase/functions/_shared/assistant";
import { BRAND, SERVICES } from "../../config";
import { findCustomer, findJob, findWorker, resolveSupportCase, useDb } from "../../data/store";
import type { FeedbackTag, SupportCase } from "../../data/types";
import { Button, Dialog, EmptyState, Field, PageHeader, StatCard } from "../../components/ui";
import { useAction } from "../../components/Toast";
import { searchInsights, type SearchInsights } from "../../data/searchLog";
import { computeInsights, INACTIVE_DAYS, type FollowUp, type Likelihood } from "../../lib/insights";
import { ago, money } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { cn } from "../../lib/cn";

const CATEGORY_LABEL: Record<SupportCase["category"], string> = {
  unfinished: "Unfinished work", quality: "Quality", punctuality: "Punctuality", damage: "Damage", price: "Price or payment", conduct: "Conduct", other: "Other",
};
const LIKELIHOOD: Record<Likelihood, { label: string; tag: string }> = {
  high: { label: "Likely to return", tag: "tag tag-released" },
  medium: { label: "Might return", tag: "tag" },
  low: { label: "At risk", tag: "tag tag-held" },
};
const REBOOK_LABEL = { yes: "Definitely", maybe: "Maybe", no: "No, someone else" } as const;
const TIDINESS_LABEL = { spotless: "Yes, spotless", mostly: "Mostly", needs_improvement: "Needs improvement" } as const;
const PRICE_LABEL = { clear: "Yes, transparent", unclear: "Slightly unclear", issue: "Issue with price" } as const;
const TAG_LABEL = Object.fromEntries(TAGS.map((t) => [t.value, t.label])) as Record<FeedbackTag, string>;
const show = (n: number | null, suffix = "%") => (n === null ? "No data yet" : `${n}${suffix}`);
/** Bar rows from a tally: one brand colour, share of answers beside each count. */
const rowsOf = <K extends string>(tally: { key: K; count: number }[], labels: Record<K, string>) => {
  const total = tally.reduce((s, x) => s + x.count, 0);
  const max = Math.max(1, ...tally.map((x) => x.count));
  return tally.map((x) => ({ key: x.key, name: labels[x.key], value: x.count, max, detail: total ? `${Math.round((x.count / total) * 100)}%` : "" }));
};

/**
 * How customers feel and whether they come back: Siesie Assistant's check-ins (stars,
 * tidiness, price clarity, rebook intent), low ratings to follow up while the payment is
 * still held, support cases, how each pro is doing, and which customers have gone quiet.
 * Everything is computed from recorded bookings and answers.
 */
export function AdminInsights() {
  useTitle(`Customer insights · ${BRAND.name} admin`);
  const db = useDb((d) => d);
  const insights = useMemo(() => computeInsights(db), [db]);
  const { satisfaction: s, customerTotals: totals, cases, followUps } = insights;
  const { hash } = useLocation();
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash]);
  const [resolving, setResolving] = useState<SupportCase | null>(null);
  const [filter, setFilter] = useState<Likelihood | "all">("all");
  const customers = insights.customers.filter((c) => filter === "all" || c.likelihood === filter);
  const maxStars = Math.max(1, ...s.distribution.map((d) => d.count));
  const maxService = Math.max(1, ...insights.services.map((x) => x.bookings));
  const held = followUps.filter((u) => u.money === "held").length;
  const answeredRebook = s.rebook.reduce((n, x) => n + x.count, 0);

  return (
    <div>
      <PageHeader title="Customer insights" lead="How customers rate their jobs in Siesie Assistant's check-ins, who needs a call before their payment is released, and who might not come back." />

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Check-in rating" value={s.averageRating === null ? "No data yet" : `${s.averageRating.toFixed(1)} ★`} note={`${s.ratings} check-in${s.ratings === 1 ? "" : "s"} · ${s.reviews} public review${s.reviews === 1 ? "" : "s"}`} tone="brand" icon={<StarIcon size={16} />} />
        <StatCard label="Happy (4–5 stars)" value={show(s.happyShare)} tone="released" icon={<ThumbsUpIcon size={16} />} />
        <StatCard label="Repeat booking rate" value={show(totals.repeatShare)} note={`${totals.repeat} of ${totals.booked} customers booked again`} tone="brand" icon={<UsersThreeIcon size={16} />} />
        <StatCard label="Would rebook the worker" value={show(s.rebookYes)} note={s.rebookNo === null ? "No answers yet" : `“Definitely” · ${s.rebookNo}% said no`} tone="brand" icon={<ArrowsClockwiseIcon size={16} />} />
        <StatCard label="Low ratings to follow up" value={String(followUps.length)} note={held ? `${held} with payment still held` : "None with payment held"} tone={held ? "alert" : "neutral"} icon={<BellRingingIcon size={16} />} />
        <StatCard label="Open support cases" value={String(cases.open.length)} note={cases.urgentOpen ? `${cases.urgentOpen} urgent` : "None urgent"} tone={cases.urgentOpen ? "alert" : "neutral"} icon={<LifebuoyIcon size={16} />} />
      </div>

      <section id="follow-ups" className="mt-8 scroll-mt-24" aria-labelledby="follow-h">
        <h2 id="follow-h" className="display-narrow mb-1 text-xl">Low ratings to follow up</h2>
        <p className="mb-3 text-sm text-ink-soft">Three stars or fewer, a reported problem, or words that say something still isn't right. Payments still held come first: call before they release.</p>
        {followUps.length === 0 ? (
          <EmptyState icon={<BellRingingIcon size={32} weight="duotone" />} title="No low ratings right now." body="When a customer gives three stars or fewer, or reports a problem, it shows here with where their payment is." />
        ) : (
          <ul className="grid gap-3">{followUps.map((u) => <FollowUpCard key={u.feedback.id} item={u} />)}</ul>
        )}
      </section>

      <div className="mt-8 grid gap-4 lg:grid-cols-2">
        <section className="surface-flat p-4 sm:p-5" aria-labelledby="stars-h">
          <h2 id="stars-h" className="display-narrow text-lg">How customers rate their jobs</h2>
          <p className="mt-1 text-sm text-ink-soft">Stars given in Siesie Assistant's check-ins.</p>
          <BarList label="Check-ins by stars" rows={s.distribution.map((d) => ({ key: String(d.stars), name: `${d.stars} star${d.stars === 1 ? "" : "s"}`, value: d.count, max: maxStars, detail: s.ratings ? `${Math.round((d.count / s.ratings) * 100)}%` : "" }))} />
          <p className="mt-3 text-xs text-ink-faint">Check-ins finished: {s.conversationsDone} of {s.conversationsStarted} started.</p>
        </section>
        <section className="surface-flat p-4 sm:p-5" aria-labelledby="rebook-h">
          <h2 id="rebook-h" className="display-narrow text-lg">Would they book the worker again?</h2>
          <p className="mt-1 text-sm text-ink-soft">{answeredRebook ? `${answeredRebook} answer${answeredRebook === 1 ? "" : "s"}.` : "No answers yet."} “No” means the customer asked to be matched with someone else.</p>
          <BarList label="Rebook intent" rows={rowsOf(s.rebook, REBOOK_LABEL)} />
        </section>
        <section className="surface-flat p-4 sm:p-5" aria-labelledby="tidy-h">
          <h2 id="tidy-h" className="display-narrow text-lg">On time and tidy?</h2>
          <BarList label="On time and tidy" rows={rowsOf(s.tidiness, TIDINESS_LABEL)} />
          <h2 className="display-narrow mt-5 text-lg">Was the price clear?</h2>
          <BarList label="Price clarity" rows={rowsOf(s.priceClarity, PRICE_LABEL)} />
        </section>
        <section className="surface-flat p-4 sm:p-5" aria-labelledby="tags-h">
          <h2 id="tags-h" className="display-narrow text-lg">What customers mention</h2>
          <p className="mt-1 text-sm text-ink-soft">Tags picked at the end of a check-in.</p>
          <BarList label="Tags picked" rows={rowsOf(s.tags, TAG_LABEL)} />
        </section>
        <section className="surface-flat p-4 sm:p-5 lg:col-span-2" aria-labelledby="services-h">
          <h2 id="services-h" className="display-narrow text-lg">What customers book</h2>
          <p className="mt-1 text-sm text-ink-soft">Paid bookings by service.</p>
          {insights.services.length
            ? <BarList label="Paid bookings by service" rows={insights.services.slice(0, 8).map((x) => ({ key: x.service, name: SERVICES[x.service].label, value: x.bookings, max: maxService, detail: "" }))} />
            : <p className="mt-4 text-sm text-ink-soft">No paid bookings yet.</p>}
        </section>
      </div>

      <section id="cases" className="mt-8 scroll-mt-24" aria-labelledby="cases-h">
        <h2 id="cases-h" className="display-narrow mb-1 text-xl">Support cases</h2>
        <p className="mb-3 text-sm text-ink-soft">Opened by Siesie Assistant when a customer reports a problem after the payment was released.{cases.medianHoursToResolve !== null ? ` Typically resolved in ${cases.medianHoursToResolve} hours.` : ""}</p>
        {cases.open.length === 0 ? (
          <EmptyState icon={<LifebuoyIcon size={32} weight="duotone" />} title="No open support cases." body="When a customer tells the assistant something still isn't right after being paid out, the case appears here." />
        ) : (
          <ul className="grid gap-3">
            {cases.open.map((c) => {
              const job = c.jobId ? findJob(db, c.jobId) : undefined;
              return (
                <li key={c.id} className={cn("surface-flat p-4 sm:p-5", c.urgency === "high" && "border-kiln/40")}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="reference text-sm font-bold">{c.reference}</span>
                    {c.urgency === "high" && <span className="tag border-kiln/40 bg-kiln-wash text-kiln-deep">Urgent</span>}
                    <span className="tag">{CATEGORY_LABEL[c.category]}</span>
                    <span className="ml-auto text-xs text-ink-faint">{ago(c.createdAt)}</span>
                  </div>
                  <p className="mt-2 text-[0.9375rem] text-ink">“{c.summary}”</p>
                  <p className="mt-2 text-sm text-ink-soft">
                    {findCustomer(db, c.customerId)?.name ?? "Customer"}{c.workerId ? ` · worker ${findWorker(db, c.workerId)?.name ?? ""}` : ""}
                    {job && <> · <Link className="font-bold text-brand hover:underline" to={`/admin/bookings?q=${encodeURIComponent(job.id)}`}>{job.title}</Link></>}
                  </p>
                  <Button size="sm" variant="secondary" className="mt-3" onClick={() => setResolving(c)}>Resolve</Button>
                </li>
              );
            })}
          </ul>
        )}
        {cases.resolved.length > 0 && (
          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-bold text-brand">Resolved cases ({cases.resolved.length})</summary>
            <ul className="mt-2 grid gap-2">
              {cases.resolved.slice(0, 20).map((c) => (
                <li key={c.id} className="surface-flat p-3 text-sm">
                  <span className="reference font-bold">{c.reference}</span> · {CATEGORY_LABEL[c.category]} · resolved {ago(c.resolvedAt!)}
                  <p className="mt-1 text-ink-soft">{c.resolution}</p>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section className="mt-8" aria-labelledby="pros-h">
        <h2 id="pros-h" className="display-narrow mb-1 text-xl">How workers are doing</h2>
        <p className="mb-3 text-sm text-ink-soft">Workers with complaints (support cases and low check-ins) first, then the lowest rated.</p>
        {insights.providers.length === 0 ? <p className="text-sm text-ink-soft">No finished jobs yet.</p> : (
          <div className="admin-table" role="table" aria-label="Worker performance">
            <div role="row" className="admin-table-head admin-cols-insight-pros">
              {["Worker", "Jobs done", "Rating", "Repeat customers", "Would rebook", "Complaints"].map((h) => <span key={h} role="columnheader">{h}</span>)}
            </div>
            {insights.providers.map((p) => (
              <div key={p.worker.id} role="row" className="admin-table-row admin-cols-insight-pros">
                <span role="cell" className="font-bold text-ink">{p.worker.name}</span>
                <span role="cell"><span className="admin-cell-label">Jobs done </span><span className="figure">{p.jobsDone}</span></span>
                <span role="cell"><span className="admin-cell-label">Rating </span>{p.averageRating === null ? "None yet" : <span className="figure">{p.averageRating.toFixed(1)} ★ <span className="text-ink-faint">({p.reviews})</span></span>}</span>
                <span role="cell"><span className="admin-cell-label">Repeat customers </span>{show(p.repeatShare)}</span>
                <span role="cell"><span className="admin-cell-label">Would rebook </span>{show(p.wouldBookAgain)}</span>
                <span role="cell"><span className="admin-cell-label">Complaints </span><span className={cn("figure", p.complaints > 0 && "font-bold text-kiln-deep")}>{p.complaints}</span></span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="mt-8" aria-labelledby="customers-h">
        <h2 id="customers-h" className="display-narrow mb-1 text-xl">Will they come back?</h2>
        <p className="mb-3 text-sm text-ink-soft">
          {totals.active} active · {totals.inactive} quiet for more than {INACTIVE_DAYS} days · {totals.neverBooked} signed up but never booked
          {totals.averageBookings !== null ? ` · ${totals.averageBookings.toFixed(1)} bookings each on average` : ""}
          {totals.medianDaysBetween !== null ? ` · usually ${totals.medianDaysBetween} days between bookings` : ""}.
          The score adds up recency, how often they book, their last rating, whether they'd rebook, and open cases.
        </p>
        <div role="tablist" aria-label="Filter customers" className="app-tabs mb-3">
          {(["all", "low", "medium", "high"] as const).map((f) => (
            <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={cn("app-tab", filter === f && "is-active")}>
              {f === "all" ? "All" : LIKELIHOOD[f].label}
              <span className="app-tab-count">{f === "all" ? insights.customers.length : insights.customers.filter((c) => c.likelihood === f).length}</span>
            </button>
          ))}
        </div>
        {customers.length === 0 ? <p className="text-sm text-ink-soft">No customers here.</p> : (
          <div className="admin-table" role="table" aria-label="Customers and how likely they are to return">
            <div role="row" className="admin-table-head admin-cols-insight-customers">
              {["Customer", "Bookings", "Last booking", "Usually books", "Return", "Why"].map((h) => <span key={h} role="columnheader">{h}</span>)}
            </div>
            {customers.map((c) => (
              <div key={c.customer.id} role="row" className="admin-table-row admin-cols-insight-customers">
                <span role="cell" className="font-bold text-ink">{c.customer.name}<span className="block text-xs font-normal text-ink-faint">{c.customer.area}</span></span>
                <span role="cell"><span className="admin-cell-label">Bookings </span><span className="figure">{c.bookings}</span></span>
                <span role="cell"><span className="admin-cell-label">Last booking </span>{c.lastBooking ? ago(c.lastBooking) : "Never"}</span>
                <span role="cell"><span className="admin-cell-label">Usually books </span>{c.favouriteService ? SERVICES[c.favouriteService].label : "—"}</span>
                <span role="cell"><span className={LIKELIHOOD[c.likelihood].tag}>{LIKELIHOOD[c.likelihood].label} · <span className="figure">{c.score}</span></span></span>
                <span role="cell" className="text-sm text-ink-soft">{c.reasons.slice(0, 2).join(" · ")}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <SearchDemand />

      <ResolveDialog supportCase={resolving} onClose={() => setResolving(null)} />
    </div>
  );
}

/**
 * What customers search for, kept without names or accounts: the commonest searches, the ones no
 * verified pro answered (where to recruit), demand by trade, and neighbourhoods that came up empty.
 */
function SearchDemand() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<SearchInsights | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setError("");
    searchInsights(days).then((d) => { if (current) setData(d); }, (e) => { if (current) setError(e instanceof Error ? e.message : "Searches couldn't be loaded."); });
    return () => { current = false; };
  }, [days]);
  const bars = <T,>(list: T[], name: (x: T) => string, value: (x: T) => number, detail: (x: T) => string, key: (x: T) => string = name) => {
    const max = Math.max(1, ...list.map(value));
    return list.map((x) => ({ key: key(x), name: name(x), value: value(x), max, detail: detail(x) }));
  };
  const share = data && data.total ? Math.round((data.zero / data.total) * 100) : 0;
  return (
    <section id="searches" className="mt-8 scroll-mt-24" aria-labelledby="searches-h">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="searches-h" className="display-narrow mb-1 text-xl">What customers search for</h2>
          <p className="text-sm text-ink-soft">
            {data ? `${data.total} search${data.total === 1 ? "" : "es"} in the last ${data.days} days${data.total ? ` · ${share}% found no verified worker` : ""}. ` : ""}
            Kept without names, accounts or phone numbers.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm font-bold text-ink">Period
          <select className="field !min-h-10 !w-auto !py-1" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[7, 30, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}
          </select>
        </label>
      </div>
      {error ? <p role="alert" className="rounded-xl bg-kiln-wash px-4 py-3 text-sm font-semibold text-kiln-deep">{error}</p>
        : !data ? <p className="text-sm text-ink-soft" role="status">Loading searches…</p>
        : data.total === 0 ? <EmptyState icon={<MagnifyingGlassIcon size={32} weight="duotone" />} title="No searches yet." body="When customers search from the home page or Explore, the commonest searches and the ones no worker answered show here." />
        : (
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="surface-flat p-4 sm:p-5" aria-labelledby="top-searches-h">
              <h3 id="top-searches-h" className="display-narrow text-lg">Top searches</h3>
              <p className="mt-1 text-sm text-ink-soft">The words customers typed most, and the trade they matched.</p>
              <BarList label="Top searches" rows={bars(data.queries, (q) => q.query, (q) => q.count, (q) => [q.service ? SERVICES[q.service].label : "", q.zero ? `${q.zero} found none` : ""].filter(Boolean).join(" · "))} />
            </section>
            <section className="surface-flat p-4 sm:p-5" aria-labelledby="unmet-h">
              <h3 id="unmet-h" className="display-narrow text-lg">Where more workers are needed</h3>
              <p className="mt-1 text-sm text-ink-soft">Searches that found no verified worker, with the trade and neighbourhood.</p>
              {data.unmet.length === 0 ? <p className="mt-3 text-sm text-ink-soft">Every search found at least one worker.</p>
                : <BarList label="Searches with no workers" rows={bars(data.unmet, (u) => u.query ?? (u.service ? SERVICES[u.service].label : "Browsing"), (u) => u.count, (u) => [u.service ? SERVICES[u.service].label : "", u.area ?? ""].filter(Boolean).join(" · "), (u) => JSON.stringify([u.query, u.service, u.area]))} />}
            </section>
            <section className="surface-flat p-4 sm:p-5" aria-labelledby="demand-h">
              <h3 id="demand-h" className="display-narrow text-lg">Demand by trade</h3>
              <BarList label="Searches by trade" rows={bars(data.services, (s) => SERVICES[s.service]?.label ?? s.service, (s) => s.count, (s) => (s.zero ? `${s.zero} found none` : ""))} />
            </section>
            <section className="surface-flat p-4 sm:p-5" aria-labelledby="empty-areas-h">
              <h3 id="empty-areas-h" className="display-narrow text-lg">Neighbourhoods with no workers found</h3>
              {data.areas.length === 0 ? <p className="mt-3 text-sm text-ink-soft">No neighbourhood came up empty.</p>
                : <BarList label="Neighbourhoods where searches found no workers" rows={bars(data.areas, (a) => a.area, (a) => a.count, () => "")} />}
            </section>
          </div>
        )}
    </section>
  );
}

/** One customer to call: what they said, where the money is, and the ways to act on it. */
function FollowUpCard({ item: u }: { item: FollowUp }) {
  const customer = useDb((d) => findCustomer(d, u.feedback.customerId));
  const worker = useDb((d) => findWorker(d, u.feedback.workerId));
  const said = u.feedback.answers.details ?? u.feedback.answers.notes;
  const amount = u.job.payment?.amount;
  const moneyTag = u.money === "held" ? <span className="tag border-kiln/40 bg-kiln-wash text-kiln-deep">Payment held · releases {u.hoursLeft ? `in ${u.hoursLeft} h` : "soon"}</span>
    : u.money === "on_hold" ? <span className="tag tag-held">On hold · review open</span>
    : u.money === "working" ? <span className="tag">Work under way</span>
    : <span className="tag tag-released">Paid out</span>;
  return (
    <li className={cn("surface-flat p-4 sm:p-5", u.money === "held" && "border-kiln/40")}>
      <div className="flex flex-wrap items-center gap-2">
        {u.feedback.rating && <span className="inline-flex items-center gap-1 font-bold text-ink"><StarIcon size={16} weight="fill" className="text-star" aria-hidden />{u.feedback.rating}<span className="sr-only"> out of 5</span></span>}
        {moneyTag}
        {u.openCase && <a className="tag hover:underline" href="#cases">Case {u.openCase.reference}</a>}
        <span className="ml-auto text-xs text-ink-faint">{ago(u.feedback.updatedAt)}</span>
      </div>
      <p className="mt-2 font-bold text-ink">{u.job.title}{amount ? <span className="figure font-normal text-ink-soft"> · {money(amount)}</span> : null}</p>
      <p className="text-sm text-ink-soft">{customer?.name ?? "Customer"} · worker {worker?.name ?? ""} · {u.reasons.join(" · ")}</p>
      {said && <p className="mt-2 text-[0.9375rem] text-ink">“{said}”</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {customer?.phone && <a className="assistant-link-button" href={`tel:${customer.phone.replace(/\s+/g, "")}`}><PhoneIcon size={16} weight="fill" aria-hidden />Call {customer.name.split(" ")[0]}</a>}
        {u.money === "on_hold" ? <Link className="assistant-link-button" to={`/admin/disputes/${u.job.id}`}>Open the review</Link>
          : <Link className="assistant-link-button" to={`/admin/bookings?q=${encodeURIComponent(u.job.id)}`}>Open booking</Link>}
      </div>
    </li>
  );
}

/**
 * A single-series horizontal bar list: thin bars in one brand colour, values in ink beside
 * them, a tooltip per bar. The rows double as the table view.
 */
function BarList({ label, rows }: { label: string; rows: { key: string; name: string; value: number; max: number; detail: string }[] }) {
  return (
    <ul className="insight-bars" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key} title={`${r.name}: ${r.value}${r.detail ? ` (${r.detail})` : ""}`}>
          <span className="insight-bar-name">{r.name}</span>
          <span className="insight-bar-track" aria-hidden><span className="insight-bar" style={{ width: `${r.value ? Math.max(2, (r.value / r.max) * 100) : 0}%` }} /></span>
          <span className="insight-bar-value figure">{r.value}{r.detail && <span className="text-ink-faint"> · {r.detail}</span>}</span>
        </li>
      ))}
    </ul>
  );
}

function ResolveDialog({ supportCase, onClose }: { supportCase: SupportCase | null; onClose: () => void }) {
  const run = useAction();
  const [note, setNote] = useState("");
  useEffect(() => setNote(""), [supportCase?.id]);
  const valid = note.trim().length >= 10 && note.trim().length <= 1000;
  return (
    <Dialog open={!!supportCase} onClose={onClose} title={supportCase ? `Resolve ${supportCase.reference}` : "Resolve case"}>
      {supportCase && (
        <form onSubmit={async (e) => { e.preventDefault(); if (valid && await run(() => resolveSupportCase(supportCase.id, note), "Case resolved. The customer has been told.")) onClose(); }} className="flex flex-col gap-4">
          <p className="text-sm text-ink-soft">“{supportCase.summary}”</p>
          <Field label="How was it resolved?" hint="The customer sees this in their notifications.">
            {(p) => <textarea {...p} className="field min-h-28" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: the worker returned on Tuesday and replaced the loose tiles." />}
          </Field>
          <Button type="submit" disabled={!valid}>Resolve and tell the customer</Button>
        </form>
      )}
    </Dialog>
  );
}
