import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CrosshairIcon, MagnifyingGlassIcon, MapPinIcon, MapTrifoldIcon, SlidersHorizontalIcon, XIcon } from "@phosphor-icons/react";
import type { ServiceId } from "../data/types";
import { AREAS, BRAND, SERVICES, SERVICE_IDS } from "../config";
import { findCustomer, updateCustomerLocation, useDb, workerStats } from "../data/store";
import { Button, Dialog, EmptyState, FilterChip } from "../components/ui";
import { ProCard } from "../components/ProCard";
import { areaCoords, clearLocation, detectLocation, setManualLocation, useGeoState, workerCoversLocation, workerDistanceKm } from "../lib/geo";
import { useTitle } from "../lib/hooks";
import { ServiceRail } from "../components/ServiceRail";
import { TrustedProsStrip } from "../components/HomeCare";
import { SearchMatch } from "../components/SearchMatch";
import { rankWorkers, readQuery } from "../lib/serviceSearch";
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
  // What the words ask for: "leaking pipes" is a plumbing job. A service the customer picked always wins.
  const reading = useMemo(() => readQuery(query), [query]);
  const matched = service ?? reading.service;
  const targetPoint = location && (!area || location.area === area) ? location : area ? areaCoords(area) : location;
  const sorts = query ? SORTS : SORTS.filter(s => s.id !== "relevance");
  const defaultSort = query ? "relevance" : targetPoint ? "nearest" : "rating";
  const sort = sorts.some(s => s.id === params.get("sort")) ? params.get("sort")! : defaultSort;
  const [searchInput, setSearchInput] = useState(query);
  const [filterModalOpen, setFilterModalOpen] = useState(false);
  useEffect(() => setSearchInput(query), [query]);
  useTitle(`${matched ? SERVICES[matched].label : "Find a professional"}${query ? ` for “${query}”` : ""}${area ? ` in ${area}` : ""} · ${BRAND.name}`);
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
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
      .filter(w => !service || w.services.includes(service))
      .filter(w => !area || workerCoversLocation(w, area, location?.area === area ? location : null));
    const list = rankWorkers(eligible, reading, service).map(({ worker: w, score, service: fit }) => ({
        w,
        score,
        fit,
        stats: workerStats(d, w.id),
        distanceKm: targetPoint ? workerDistanceKm(w, targetPoint) : null,
        coversTarget: targetPoint ? workerCoversLocation(w, area || location?.area, targetPoint) : true,
        availableToday: w.availability.days.includes(todayDay),
      }));
    if (sort === "relevance") {
      list.sort((a, b) => b.score - a.score || Number(b.coversTarget) - Number(a.coversTarget) || (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999) || (b.stats.rating ?? 0) - (a.stats.rating ?? 0));
    } else if (sort === "nearest") {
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
  const activeFilterCount = Number(Boolean(area)) + Number(Boolean(query)) + Number(Boolean(service));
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
          <p>{area ? `Verified professionals serving ${area}.` : location ? `Verified professionals near ${location.area}.` : "Skilled, Ghana Card–verified professionals for the place you call home. Compare, choose and book with confidence."}</p>
        </div>
        <Link to={`/map${area ? `?area=${encodeURIComponent(area)}` : ""}`} className="discovery-map-link"><MapTrifoldIcon size={18} aria-hidden />Map view</Link>
      </div>
      <div className={cn("discovery-controls", stuck && "is-stuck")}>
        <form role="search" className="discovery-search" onSubmit={e => { e.preventDefault(); setParam("q", searchInput.trim() || null); }}>
          <MagnifyingGlassIcon size={19} aria-hidden /><label htmlFor="search-input" className="sr-only">Describe the job, or search a service, professional or neighbourhood</label><input id="search-input" type="search" value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="What needs doing? e.g. leaking pipe" />
          {searchInput && <button type="button" aria-label="Clear search" onClick={() => { setSearchInput(""); setParam("q", null); }}><XIcon size={18} aria-hidden /></button>}
          <button type="submit" className="search-submit">Search</button>
        </form>
        <button className="discovery-filter-button" onClick={() => setFilterModalOpen(true)} aria-label={`Filters${activeFilterCount ? `, ${activeFilterCount} active` : ""}`}><SlidersHorizontalIcon size={18} aria-hidden /><span>Filters</span>{activeFilterCount > 0 && <span className="discovery-filter-count" aria-hidden>{activeFilterCount}</span>}</button>
      </div>
      <div className="discovery-chips">
        <button type="button" onClick={handleUseMyLocation} disabled={geoStatus === "locating"} className="discovery-chip is-brand">
          <CrosshairIcon size={15} aria-hidden />
          {geoStatus === "locating" ? "Finding you…" : location?.source === "gps" ? `Near ${location.area}` : "Use my location"}
        </button>
        {area && <button className="discovery-chip" onClick={() => handleSelectArea("")} aria-label={`Remove area filter ${area}`}><MapPinIcon size={15} aria-hidden />{area}<XIcon size={15} aria-hidden /></button>}
        {!area && location && <button className="discovery-chip" onClick={() => clearLocation()} aria-label={`Clear detected location ${location.area}`}><MapPinIcon size={15} aria-hidden />{location.area}<XIcon size={15} aria-hidden /></button>}
      </div>
      {geoError && <p role="status" className="mt-3 rounded-xl bg-kiln-wash px-4 py-3 text-sm font-semibold text-kiln-deep">{geoError}</p>}
      <SearchMatch className="mt-4" reading={reading} chosen={service} count={results.length}
        onChoose={(s) => setParam("service", s)}
        onClear={() => { setSearchInput(""); const next = new URLSearchParams(params); next.delete("q"); next.delete("service"); next.delete("sort"); setParams(next, { replace: true }); }} />
      {!query && <TrustedProsStrip service={service} />}
      <ServiceRail matched={matched} />
      <section aria-label="Professional search results">
        <div className="discovery-results-bar"><h2 aria-live="polite">{results.length} {results.length === 1 ? "professional" : "professionals"} found</h2><label htmlFor="sort-results">Sort by<select id="sort-results" value={sort} onChange={e => setParam("sort", e.target.value)}>{sorts.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label></div>
        {results.length
          ? <div className="pro-grid">{results.map(({ w, stats, distanceKm, fit }) => <ProCard key={w.id} worker={w} rating={stats.rating} reviews={stats.reviews} distanceKm={distanceKm} service={fit ?? service} need={reading.service || service ? query : ""} />)}</div>
          : <EmptyState
              icon={<MagnifyingGlassIcon size={22} />}
              title={area ? `No matching pros in ${area} yet.` : "No professionals match your search."}
              body={area ? "Pros from neighbouring areas often travel. See who works closest to you, or clear your filters to meet everyone." : "Try a different service or neighbourhood, or clear your filters to meet everyone."}
              action={<div className="discovery-empty-actions">{area && <Button onClick={showNearby}><MapPinIcon size={17} aria-hidden />Show nearby areas</Button>}<Button variant="secondary" onClick={resetAll}>Clear all filters</Button></div>}
            />}
      </section>
      <Dialog open={filterModalOpen} onClose={() => setFilterModalOpen(false)} title="Filter and sort"><div className="flex flex-col gap-5 pt-1"><div><div className="mb-2 flex items-center justify-between gap-2"><label htmlFor="filter-area" className="text-sm font-bold text-ink">Neighbourhood or city</label><button type="button" onClick={handleUseMyLocation} disabled={geoStatus === "locating"} className="inline-flex min-h-10 items-center gap-1.5 text-sm font-bold text-brand hover:underline"><CrosshairIcon size={15} aria-hidden />{geoStatus === "locating" ? "Finding you…" : "Use my location"}</button></div><select id="filter-area" className="field" value={area} onChange={e => handleSelectArea(e.target.value)}><option value="">All areas (Accra, Tema and Kumasi)</option>{AREAS.map(a => <option key={a} value={a}>{a}</option>)}</select></div><fieldset><legend className="mb-2 block text-sm font-bold text-ink">Service</legend><select className="field" aria-label="Service" value={service ?? ""} onChange={e => setParam("service", e.target.value || null)}><option value="">Any service</option>{SERVICE_IDS.map(s => <option key={s} value={s}>{SERVICES[s].label}</option>)}</select></fieldset><fieldset><legend className="mb-2 block text-sm font-bold text-ink">Sort results by</legend><div className="flex flex-wrap gap-2">{sorts.map(s => <FilterChip key={s.id} active={sort === s.id} onClick={() => setParam("sort", s.id)}>{s.label}</FilterChip>)}</div></fieldset><div className="flex flex-wrap gap-2 border-t border-line pt-4"><Button variant="secondary" onClick={resetAll}>Clear all</Button><Button className="flex-1" onClick={() => setFilterModalOpen(false)}>Show {results.length} {results.length === 1 ? "pro" : "pros"}</Button></div></div></Dialog>
    </div>
  );
}
