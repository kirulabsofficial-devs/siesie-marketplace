import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CrosshairIcon, MagnifyingGlassIcon, MapPinIcon, MapTrifoldIcon, SealCheckIcon, SlidersHorizontalIcon, XIcon } from "@phosphor-icons/react";
import type { ServiceId } from "../data/types";
import { AREAS, BRAND, SERVICES, SERVICE_IDS } from "../config";
import { findCustomer, updateCustomerLocation, useDb, workerStats } from "../data/store";
import { logSearch } from "../data/searchLog";
import { Button, Dialog, FilterChip } from "../components/ui";
import { ProCard } from "../components/ProCard";
import { areaCoords, clearLocation, detectLocation, isWorkerAvailableNow, setManualLocation, useGeoState, workerCoversLocation, workerDistanceKm } from "../lib/geo";
import { useTitle } from "../lib/hooks";
import { isCertifiedPro } from "../lib/verification";
import { ServiceRail } from "../components/ServiceRail";
import { TrustedProsStrip } from "../components/HomeCare";
import { pluralWorker, SearchMatch } from "../components/SearchMatch";
import { SearchCombobox } from "../components/SearchCombobox";
import { cityOf, compareRelevance, localness, rankWorkers, readQuery, SUGGESTED_PROBLEMS, trustScore, type QueryReading, type RelevanceFacts } from "../lib/serviceSearch";
import { useScrolled } from "../lib/motion";
import { cn } from "../lib/cn";

const SORTS = [
  { id: "relevance", label: "Best match" },
  { id: "nearest", label: "Nearest to you" },
  { id: "rating", label: "Top rated" },
  { id: "price", label: "Lowest price" },
  { id: "experience", label: "Most experience" },
];

export function Search() {
  const [params, setParams] = useSearchParams();
  const { location, status: geoStatus, error: geoError } = useGeoState();
  const customer = useDb(d => (d.session?.role === "customer" ? findCustomer(d, d.session.userId) : undefined));
  const requestedService = params.get("service") as ServiceId | null;
  const service = requestedService && SERVICE_IDS.includes(requestedService) ? requestedService : null;
  const area = params.get("area") ?? "";
  const query = params.get("q") ?? "";
  const certifiedOnly = params.get("tier") === "certified";
  const hasCertifiedPros = useDb((d) => d.workers.some((w) => w.verification === "verified" && isCertifiedPro(w)));
  // What the words ask for: "leaking pipes" is a plumbing job. A service the customer picked always wins.
  const reading = useMemo(() => readQuery(query), [query]);
  const matched = service ?? reading.service;
  const targetPoint = location && (!area || location.area === area) ? location : area ? areaCoords(area) : location;
  const place = area || location?.area || null;
  const sorts = query ? SORTS : SORTS.filter(s => s.id !== "relevance");
  const defaultSort = query ? "relevance" : targetPoint ? "nearest" : "rating";
  const sort = sorts.some(s => s.id === params.get("sort")) ? params.get("sort")! : defaultSort;
  const [searchInput, setSearchInput] = useState(query);
  const [filterModalOpen, setFilterModalOpen] = useState(false);
  useEffect(() => setSearchInput(query), [query]);
  useTitle(`${matched ? SERVICES[matched].label : "Find a workerfessional"}${query ? ` for “${query}”` : ""}${area ? ` in ${area}` : ""} · ${BRAND.name}`);
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };
  /** A search from the box: the words, and the service when one was chosen from the suggestions. */
  const runSearch = (text: string, chosen: ServiceId | null = null) => {
    const next = new URLSearchParams(params);
    if (text.trim()) next.set("q", text.trim()); else next.delete("q");
    if (chosen) next.set("service", chosen); else next.delete("service");
    next.delete("sort");
    setSearchInput(text.trim());
    setParams(next, { replace: true });
  };
  const resetAll = () => {
    setSearchInput("");
    clearLocation();
    setParams(new URLSearchParams(), { replace: true });
  };
  const handleUseMyLocation = async () => {
    const loc = await detectLocation();
    if (loc) {
      setParam("area", loc.area);
      if (customer) {
        try { await updateCustomerLocation(customer.id, { area: loc.area, lat: loc.lat, lng: loc.lng }); } catch { /* ignore */ }
      }
    }
  };
  const handleSelectArea = (nextArea: string) => {
    setParam("area", nextArea || null);
    if (nextArea) setManualLocation(nextArea);
    else clearLocation();
  };
  const todayDay = new Date().getDay();
  const results = useDb(d => {
    const eligible = d.workers.filter(w => w.verification === "verified")
      .filter(w => !certifiedOnly || isCertifiedPro(w))
      .filter(w => !service || w.services.includes(service))
      .filter(w => !area || workerCoversLocation(w, area, location?.area === area ? location : null));
    const list = rankWorkers(eligible, reading, service).map(({ worker: w, score, service: fit, tier, mentions }) => {
      const stats = workerStats(d, w.id);
      const distanceKm = targetPoint ? workerDistanceKm(w, targetPoint) : null;
      const coversTarget = targetPoint ? workerCoversLocation(w, area || location?.area, targetPoint) : true;
      const availableToday = w.availability.days.includes(todayDay);
      const facts: RelevanceFacts = {
        tier, mentions, score, distanceKm,
        local: localness(coversTarget, distanceKm, Boolean(targetPoint)),
        trust: trustScore(stats.rating, stats.reviews, stats.jobsDone),
        availability: isWorkerAvailableNow(w) ? 2 : availableToday ? 1 : 0,
      };
      return { w, fit, stats, distanceKm, coversTarget, availableToday, facts };
    });
    if (sort === "relevance") list.sort((a, b) => compareRelevance(a.facts, b.facts));
    else if (sort === "nearest") {
      list.sort((a, b) => {
        if (a.coversTarget !== b.coversTarget) return a.coversTarget ? -1 : 1;
        const da = a.distanceKm ?? 9999;
        const db = b.distanceKm ?? 9999;
        if (da !== db) return da - db;
        if (a.availableToday !== b.availableToday) return a.availableToday ? -1 : 1;
        return (b.stats.rating ?? 0) - (a.stats.rating ?? 0) || b.stats.reviews - a.stats.reviews;
      });
    } else if (sort === "price") list.sort((a, b) => a.w.pricing.from - b.w.pricing.from);
    else if (sort === "experience") list.sort((a, b) => b.w.yearsExperience - a.w.yearsExperience);
    else list.sort((a, b) => (b.stats.rating ?? 0) - (a.stats.rating ?? 0) || b.stats.reviews - a.stats.reviews);
    return list;
  });
  // Once a search settles, it is counted (anonymously) so admins can see demand and gaps.
  useEffect(() => {
    if (!query.trim() && !service) return;
    const timer = window.setTimeout(() => logSearch({ query, service: matched, area: place, results: results.length }), 1200);
    return () => window.clearTimeout(timer);
  }, [query, service, matched, place, results.length]);
  const activeFilterCount = Number(Boolean(area)) + Number(Boolean(query)) + Number(Boolean(service)) + Number(certifiedOnly);
  const stuck = useScrolled(180);
  // No one serves this neighbourhood yet: drop the area filter but keep sorting by distance from it.
  const showNearby = () => {
    if (area) setManualLocation(area);
    const next = new URLSearchParams(params);
    next.delete("area");
    next.set("sort", "nearest");
    setParams(next, { replace: true });
  };
  return (
    <div className="discovery-page">
      <div className="discovery-heading">
        <div>
          <p className="sf-eyebrow">Local expertise. Personal care.</p>
          <h1>{service ? `${SERVICES[service].label}, taken care of.` : "Find your helping hand."}</h1>
          <p>{area ? `Verified professionals serving ${area}.` : location ? `Verified professionals near ${location.area}.` : "Skilled, ID-verified professionals for your home and business. MoMo escrow protected."}</p>
        </div>
        <Link to={`/map${area ? `?area=${encodeURIComponent(area)}` : ""}`} className="discovery-map-link"><MapTrifoldIcon size={18} aria-hidden />Map view</Link>
      </div>
      <div className={cn("discovery-controls", stuck && "is-stuck")}>
        <SearchCombobox
          id="search-input" className="discovery-search-wrap" label="Describe the job, or search a service, professional or neighbourhood"
          value={searchInput} onChange={setSearchInput} area={place} placeholder="What needs doing? e.g. leaking pipe"
          onSearch={(text) => runSearch(text)} onService={(s, text) => runSearch(text, s)}
          field={(input) => (
            <form role="search" className="discovery-search" onSubmit={e => { e.preventDefault(); runSearch(searchInput); }}>
              <MagnifyingGlassIcon size={19} aria-hidden /><label htmlFor="search-input" className="sr-only">Describe the job, or search a service, professional or neighbourhood</label>{input}
              {searchInput && <button type="button" aria-label="Clear search" onClick={() => { setSearchInput(""); setParam("q", null); }}><XIcon size={18} aria-hidden /></button>}
              <button type="submit" className="search-submit">Search</button>
            </form>
          )} />
        <button className="discovery-filter-button" onClick={() => setFilterModalOpen(true)} aria-label={`Filters${activeFilterCount ? `, ${activeFilterCount} active` : ""}`}><SlidersHorizontalIcon size={18} aria-hidden /><span>Filters</span>{activeFilterCount > 0 && <span className="discovery-filter-count" aria-hidden>{activeFilterCount}</span>}</button>
      </div>
      <div className="discovery-chips">
        <button type="button" onClick={handleUseMyLocation} disabled={geoStatus === "locating"} className="discovery-chip is-brand">
          <CrosshairIcon size={15} aria-hidden />
          {geoStatus === "locating" ? "Finding you…" : location?.source === "gps" ? `Near ${location.area}` : "Use my location"}
        </button>
        {area && <button className="discovery-chip" onClick={() => handleSelectArea("")} aria-label={`Remove area filter ${area}`}><MapPinIcon size={15} aria-hidden />{area}<XIcon size={15} aria-hidden /></button>}
        {!area && location && <button className="discovery-chip" onClick={() => clearLocation()} aria-label={`Clear detected location ${location.area}`}><MapPinIcon size={15} aria-hidden />{location.area}<XIcon size={15} aria-hidden /></button>}
        {(hasCertifiedPros || certifiedOnly) && (
          <button
            type="button"
            className={cn("discovery-chip", certifiedOnly && "is-brand")}
            aria-pressed={certifiedOnly}
            onClick={() => setParam("tier", certifiedOnly ? null : "certified")}
          >
            <SealCheckIcon size={15} aria-hidden />
            Certified / Commercial
            {certifiedOnly && <XIcon size={14} aria-hidden />}
          </button>
        )}
      </div>
      {geoError && <p role="status" className="mt-3 rounded-xl bg-kiln-wash px-4 py-3 text-sm font-semibold text-kiln-deep">{geoError}</p>}
      <SearchMatch className="mt-4" reading={reading} chosen={service} count={results.length} area={place}
        onChoose={(s) => setParam("service", s)}
        onClear={() => { setSearchInput(""); const next = new URLSearchParams(params); next.delete("q"); next.delete("service"); next.delete("sort"); setParams(next, { replace: true }); }} />
      {!query && <TrustedProsStrip service={service} />}
      <ServiceRail matched={matched} />
      <section aria-label="Professional search results">
        <div className="discovery-results-bar"><h2 aria-live="polite">{results.length} {results.length === 1 ? "professional" : "professionals"} found</h2><label htmlFor="sort-results">Sort by<select id="sort-results" value={sort} onChange={e => setParam("sort", e.target.value)}>{sorts.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label></div>
        {results.length
          ? <div className="pro-grid">{results.map(({ w, stats, distanceKm, fit }) => <ProCard key={w.id} worker={w} rating={stats.rating} reviews={stats.reviews} distanceKm={distanceKm} service={fit ?? service} need={reading.service || service ? query : ""} />)}</div>
          : <SearchRecovery reading={reading} query={query} service={service} area={area}
            onService={(s) => setParam("service", s)} onNearby={showNearby} onReset={resetAll} onTry={(text) => runSearch(text)} />}
      </section>
      <Dialog open={filterModalOpen} onClose={() => setFilterModalOpen(false)} title="Filter and sort"><div className="flex flex-col gap-5 pt-1"><div><div className="mb-2 flex items-center justify-between gap-2"><label htmlFor="filter-area" className="text-sm font-bold text-ink">Neighbourhood or city</label><button type="button" onClick={handleUseMyLocation} disabled={geoStatus === "locating"} className="inline-flex min-h-10 items-center gap-1.5 text-sm font-bold text-brand hover:underline"><CrosshairIcon size={15} aria-hidden />{geoStatus === "locating" ? "Finding you…" : "Use my location"}</button></div><select id="filter-area" className="field" value={area} onChange={e => handleSelectArea(e.target.value)}><option value="">All areas (Accra, Tema and Kumasi)</option>{AREAS.map(a => <option key={a} value={a}>{a}</option>)}</select></div><fieldset><legend className="mb-2 block text-sm font-bold text-ink">Service</legend><select className="field" aria-label="Service" value={service ?? ""} onChange={e => setParam("service", e.target.value || null)}><option value="">Any service</option>{SERVICE_IDS.map(s => <option key={s} value={s}>{SERVICES[s].label}</option>)}</select></fieldset><fieldset><legend className="mb-2 block text-sm font-bold text-ink">Sort results by</legend><div className="flex flex-wrap gap-2">{sorts.map(s => <FilterChip key={s.id} active={sort === s.id} onClick={() => setParam("sort", s.id)}>{s.label}</FilterChip>)}</div></fieldset><div className="flex flex-wrap gap-2 border-t border-line pt-4"><Button variant="secondary" onClick={resetAll}>Clear all</Button><Button className="flex-1" onClick={() => setFilterModalOpen(false)}>Show {results.length} {results.length === 1 ? "pro" : "pros"}</Button></div></div></Dialog>
    </div>
  );
}

/**
 * Nothing found: never a dead end. Offers the trade the words most likely meant (when it has
 * pros), pros from nearby neighbourhoods, problems to try, and clearing the filters.
 */
function SearchRecovery({ reading, query, service, area, onService, onNearby, onReset, onTry }: {
  reading: QueryReading; query: string; service: ServiceId | null; area: string;
  onService: (s: ServiceId) => void; onNearby: () => void; onReset: () => void; onTry: (text: string) => void;
}) {
  const matched = service ?? reading.service;
  // The closest trade that isn't the one already showing and that has verified pros.
  const suggestion = useDb((d) => {
    const fits = [reading.service, ...reading.candidates.map((c) => c.service)].filter((s): s is ServiceId => !!s && s !== matched);
    return fits.find((s) => d.workers.some((w) => w.verification === "verified" && w.services.includes(s))) ?? null;
  });
  const anyForTrade = useDb((d) => !matched || d.workers.some((w) => w.verification === "verified" && w.services.includes(matched)));
  const who = matched ? pluralWorker(matched) : "pros";
  const title = area ? `No ${who} in ${area} yet.`
    : matched && !anyForTrade ? `No ${who} on Siesie yet.`
      : query ? `Nothing matches “${query}” yet.` : "No professionals match these filters.";
  const body = area ? "Pros from neighbouring areas often travel. See who works closest to you."
    : matched && !anyForTrade ? "We're adding them now. Searches like yours show us where they're needed most."
      : "Describe the problem in your own words, or try one of these.";
  return (
    <div className="search-recovery" role="status">
      <MagnifyingGlassIcon size={28} aria-hidden />
      <h3>{title}</h3>
      <p>{body}</p>
      <div className="search-recovery-actions">
        {area && <Button onClick={onNearby}><MapPinIcon size={17} aria-hidden />Expand to nearby areas in {cityOf(area)}</Button>}
        {suggestion && <Button variant={area ? "secondary" : "primary"} onClick={() => onService(suggestion)}>Looking for {SERVICES[suggestion].label}?</Button>}
        <Button variant="secondary" onClick={onReset}>Clear filters</Button>
      </div>
      {!area && !suggestion && (
        <div className="search-recovery-try"><span>Try:</span>{SUGGESTED_PROBLEMS.slice(0, 4).map((p) => <button key={p} type="button" className="search-match-link" onClick={() => onTry(p)}>{p}</button>)}</div>
      )}
    </div>
  );
}
