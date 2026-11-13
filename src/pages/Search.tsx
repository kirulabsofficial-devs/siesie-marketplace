import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { LayoutList, LocateFixed, Map as MapIcon, MapPin, Search as SearchIcon, SlidersHorizontal, X } from "lucide-react";
import type { ServiceId } from "../data/types";
import { AREAS, BRAND, SERVICES, SERVICE_IDS } from "../config";
import { findCustomer, updateCustomerLocation, useDb, workerStats } from "../data/store";
import { Button, Dialog, EmptyState, FilterChip } from "../components/ui";
import { ProCard } from "../components/ProCard";
import { UberServiceMap } from "../components/UberServiceMap";
import {
  areaCoords,
  clearLocation,
  DEFAULT_SERVICE_RADIUS_KM,
  detectLocation,
  isWorkerAvailableNow,
  isWorkerLocationShared,
  setManualLocation,
  useGeoState,
  workerCoversLocation,
  workerDistanceKm,
  workerMatchesSearch,
} from "../lib/geo";
import { useTitle } from "../lib/hooks";
import { ServiceRail } from "../components/ServiceRail";

const SORTS = [
  { id: "nearest", label: "Nearest to you" },
  { id: "rating", label: "Top rated" },
  { id: "price", label: "Lowest price" },
  { id: "experience", label: "Most experience" },
];

type ViewMode = "split" | "map" | "list";

export function Search() {
  const [params, setParams] = useSearchParams();
  const { location, status: geoStatus, error: geoError } = useGeoState();
  const customer = useDb((d) => (d.session?.role === "customer" ? findCustomer(d, d.session.userId) : undefined));
  const isCustomer = Boolean(customer);
  const requestedService = params.get("service") as ServiceId | null;
  const service = requestedService && SERVICE_IDS.includes(requestedService) ? requestedService : null;
  const area = params.get("area") ?? "";
  const query = params.get("q") ?? "";
  const targetPoint = location && (!area || location.area === area) ? location : area ? areaCoords(area) : location;
  const defaultSort = targetPoint ? "nearest" : "rating";
  const sort = SORTS.some((s) => s.id === params.get("sort")) ? params.get("sort")! : defaultSort;

  const [searchInput, setSearchInput] = useState(query);
  const [filterModalOpen, setFilterModalOpen] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [radiusKm, setRadiusKm] = useState<number | null>(DEFAULT_SERVICE_RADIUS_KM);

  useEffect(() => setSearchInput(query), [query]);
  const activeQuery = searchInput.trim();
  useTitle(`${service ? SERVICES[service].label : "Find a professional"}${area ? ` in ${area}` : ""} · ${BRAND.name}`);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const resetAll = () => {
    setSearchInput("");
    setSelectedWorkerId(null);
    setRadiusKm(DEFAULT_SERVICE_RADIUS_KM);
    clearLocation();
    setParams(new URLSearchParams(), { replace: true });
  };

  const handleUseMyLocation = async () => {
    const loc = await detectLocation();
    if (loc) {
      setParam("area", loc.area);
      if (customer) {
        try {
          await updateCustomerLocation(customer.id, { area: loc.area, lat: loc.lat, lng: loc.lng });
        } catch {
          /* ignore */
        }
      }
    }
  };

  const handleSelectArea = (nextArea: string) => {
    setParam("area", nextArea || null);
    if (nextArea) setManualLocation(nextArea);
    else clearLocation();
  };

  const todayDay = new Date().getDay();
  const results = useDb((d) => {
    const list = d.workers
      .filter((w) => isWorkerAvailableNow(w) && isWorkerLocationShared(w))
      .filter((w) => !area || workerCoversLocation(w, area, location?.area === area ? location : null))
      .filter((w) => workerMatchesSearch(w, service, activeQuery))
      .map((w) => ({
        w,
        stats: workerStats(d, w.id),
        distanceKm: targetPoint ? workerDistanceKm(w, targetPoint) : null,
        coversTarget: targetPoint ? workerCoversLocation(w, area || location?.area, targetPoint) : true,
        availableToday: w.availability.days.includes(todayDay),
      }));

    if (sort === "nearest") {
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

  // Clear selected worker if filtered out of results
  useEffect(() => {
    if (selectedWorkerId && !results.some((r) => r.w.id === selectedWorkerId)) {
      setSelectedWorkerId(null);
    }
  }, [results, selectedWorkerId]);

  const activeFilterCount = Number(Boolean(area)) + Number(Boolean(query)) + Number(Boolean(service));

  return (
    <div className="discovery-page">
      <div className="discovery-heading">
        <div>
          <p className="market-eyebrow">LOCAL EXPERTISE. PERSONAL CARE.</p>
          <h1>{service ? `${SERVICES[service].label}, taken care of.` : "Find your helping hand."}</h1>
          <p>
            {area
              ? `Meet verified professionals serving ${area}.`
              : location
                ? `Showing verified professionals near ${location.area}.`
                : "Skilled professionals for the place you call home. Compare, choose, and book with confidence."}
          </p>
        </div>
      </div>

      <div className="discovery-controls">
        <form
          role="search"
          className="discovery-search"
          onSubmit={(e) => {
            e.preventDefault();
            setParam("q", searchInput.trim() || null);
          }}
        >
          <SearchIcon size={19} aria-hidden />
          <label htmlFor="search-input" className="sr-only">
            Search artisans, skills or locations
          </label>
          <input
            id="search-input"
            type="search"
            value={searchInput}
            onChange={(e) => {
              const val = e.target.value;
              setSearchInput(val);
              setParam("q", val.trim() || null);
            }}
            placeholder="Search plumber, electrician, cleaner, tiler…"
          />
          {searchInput && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setSearchInput("");
                setParam("q", null);
              }}
            >
              <X size={17} aria-hidden />
            </button>
          )}
          <button type="submit" className="search-submit">
            Search
          </button>
        </form>
        <button
          className="discovery-filter-button"
          onClick={() => setFilterModalOpen(true)}
          aria-label={`Filters${activeFilterCount ? `, ${activeFilterCount} active` : ""}`}
        >
          <SlidersHorizontal size={18} aria-hidden />
          <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleUseMyLocation}
            disabled={geoStatus === "locating"}
            className="press inline-flex min-h-10 items-center gap-1.5 rounded-full border border-cobalt-edge bg-cobalt-wash px-3.5 font-bold text-cobalt hover:bg-cobalt-edge/60"
          >
            <LocateFixed size={13} aria-hidden />
            {geoStatus === "locating"
              ? "Detecting location…"
              : location?.source === "gps"
                ? `Near ${location.area} (GPS)`
                : "Use my location"}
          </button>
          {area && (
            <button
              className="inline-flex min-h-10 items-center gap-2 rounded-full bg-grout px-3 font-semibold"
              onClick={() => handleSelectArea("")}
              aria-label={`Remove area filter ${area}`}
            >
              <MapPin size={13} aria-hidden />
              {area}
              <X size={13} aria-hidden />
            </button>
          )}
          {!area && location && (
            <button
              className="inline-flex min-h-10 items-center gap-2 rounded-full bg-grout px-3 font-semibold"
              onClick={() => clearLocation()}
              aria-label={`Clear detected location ${location.area}`}
            >
              <MapPin size={13} aria-hidden />
              {location.area}
              <X size={13} aria-hidden />
            </button>
          )}
          {query && (
            <button
              className="inline-flex min-h-10 items-center gap-2 rounded-full bg-grout px-3"
              onClick={() => setParam("q", null)}
              aria-label={`Remove search term ${query}`}
            >
              {query}
              <X size={13} aria-hidden />
            </button>
          )}
        </div>

        {/* View Mode Switcher (Map + List / Map / List) */}
        <div
          role="group"
          aria-label="Discovery view mode"
          className="inline-flex items-center rounded-full border border-grout-deep bg-tile-dim p-1"
        >
          <button
            type="button"
            aria-pressed={viewMode === "split"}
            onClick={() => setViewMode("split")}
            className={`press inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-xs font-bold transition-colors ${viewMode === "split" ? "bg-cobalt text-white shadow-xs" : "text-ink-soft hover:text-ink"
              }`}
          >
            <MapIcon size={13} aria-hidden />
            <span>Map & list</span>
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "map"}
            onClick={() => setViewMode("map")}
            className={`press inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-xs font-bold transition-colors ${viewMode === "map" ? "bg-cobalt text-white shadow-xs" : "text-ink-soft hover:text-ink"
              }`}
          >
            <LocateFixed size={13} aria-hidden />
            <span>Map only</span>
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "list"}
            onClick={() => setViewMode("list")}
            className={`press inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-xs font-bold transition-colors ${viewMode === "list" ? "bg-cobalt text-white shadow-xs" : "text-ink-soft hover:text-ink"
              }`}
          >
            <LayoutList size={13} aria-hidden />
            <span>List only</span>
          </button>
        </div>
      </div>

      {geoError && (
        <p role="status" className="mt-2 rounded-xl bg-kiln-wash px-3.5 py-2.5 text-xs font-bold text-kiln-deep">
          {geoError}
        </p>
      )}

      <ServiceRail />

      {/* Interactive Uber-Style Live Worker Discovery Map */}
      {viewMode !== "list" && (
        <UberServiceMap
          className="mt-2 mb-6"
          entries={results}
          activeService={service}
          searchQuery={activeQuery}
          selectedArea={area}
          userLocation={location}
          geoStatus={geoStatus}
          geoError={geoError}
          isCustomer={isCustomer}
          selectedWorkerId={selectedWorkerId}
          onSelectWorker={setSelectedWorkerId}
          onRequestLocation={handleUseMyLocation}
          onSelectManualArea={handleSelectArea}
          radiusKm={radiusKm}
          onChangeRadiusKm={setRadiusKm}
        />
      )}

      {viewMode !== "map" && (
        <section aria-label="Professional search results">
          <div className="discovery-results-bar">
            <h2 aria-live="polite">
              {results.length} {results.length === 1 ? "professional" : "professionals"} found
            </h2>
            <label htmlFor="sort-results">
              Sort by
              <select id="sort-results" value={sort} onChange={(e) => setParam("sort", e.target.value)}>
                {SORTS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {results.length ? (
            <div className="pro-grid">
              {results.map(({ w, stats, distanceKm }) => (
                <ProCard
                  key={w.id}
                  worker={w}
                  rating={stats.rating}
                  reviews={stats.reviews}
                  distanceKm={distanceKm}
                  selectedOnMap={selectedWorkerId === w.id}
                  onLocateOnMap={
                    viewMode !== "list"
                      ? () => {
                        setSelectedWorkerId(w.id);
                      }
                      : undefined
                  }
                />
              ))}
            </div>
          ) : (
            <EmptyState
              title="No professionals match your search."
              body="Try a different service or neighbourhood, or clear your filters to meet everyone."
              action={<Button onClick={resetAll}>Reset all filters</Button>}
            />
          )}
        </section>
      )}

      <Dialog open={filterModalOpen} onClose={() => setFilterModalOpen(false)} title="Filter and sort">
        <div className="flex flex-col gap-5 pt-2">
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <label htmlFor="filter-area" className="eyebrow block text-ink-faint">
                Neighbourhood or city
              </label>
              <button
                type="button"
                onClick={handleUseMyLocation}
                disabled={geoStatus === "locating"}
                className="inline-flex items-center gap-1 text-xs font-bold text-cobalt hover:underline"
              >
                <LocateFixed size={13} aria-hidden />
                {geoStatus === "locating" ? "Detecting…" : "Use current location"}
              </button>
            </div>
            <select
              id="filter-area"
              className="field"
              value={area}
              onChange={(e) => handleSelectArea(e.target.value)}
            >
              <option value="">All areas (Accra, Tema and Kumasi)</option>
              {AREAS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </div>
          <fieldset>
            <legend className="eyebrow mb-2 block text-ink-faint">Sort results by</legend>
            <div className="flex flex-wrap gap-2">
              {SORTS.map((s) => (
                <FilterChip key={s.id} active={sort === s.id} onClick={() => setParam("sort", s.id)}>
                  {s.label}
                </FilterChip>
              ))}
            </div>
          </fieldset>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={resetAll}>
              Reset all filters
            </Button>
            <Button onClick={() => setFilterModalOpen(false)}>Show {results.length} results</Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
