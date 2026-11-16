import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ArrowRightIcon, BroadcastIcon, CompassIcon, CrosshairIcon, MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import { ServiceIcon } from "../components/ServiceRail";
import { AREAS, BRAND, SERVICE_IDS } from "../config";
import type { ServiceId } from "../data/types";
import { findCustomer, updateCustomerLocation, useDb, useNearbyWorkers } from "../data/store";
import { resolveWorkerProfession, UberServiceMap } from "../components/UberServiceMap";
import { SearchMatch } from "../components/SearchMatch";
import { readQuery, titleFrom } from "../lib/serviceSearch";
import { FilterChip, Stars, VerifiedBadge } from "../components/ui";
import { workerAvatarUrl } from "../lib/avatars";
import {
  AREA_COORDS,
  DEFAULT_MAP_RADIUS_KM,
  detectLocation,
  formatDistance,
  type GeoPoint,
  MAP_RADIUS_OPTIONS,
  nearestArea,
  setManualLocation,
  useGeoState,
} from "../lib/geo";
import { useTitle } from "../lib/hooks";
import { priceFrom } from "../lib/pricing";

/** Quick filters. "icon" is the 3D service icon shown on the chip; the filter itself is unchanged. */
const QUICK_PROFESSIONS: Array<{
  id: string;
  label: string;
  service: ServiceId | null;
  query: string;
  icon: ServiceId | null;
}> = [
  { id: "all", label: "All nearby", service: null, query: "", icon: null },
  { id: "plumber", label: "Plumbers", service: null, query: "plumber", icon: "plumbing" },
  { id: "electrician", label: "Electricians", service: null, query: "electrician", icon: "electrical" },
  { id: "cleaner", label: "Cleaners", service: "cleaning", query: "", icon: "cleaning" },
  { id: "tiler", label: "Tilers", service: "tiling", query: "", icon: "tiling" },
  { id: "carpenter", label: "Carpenters", service: null, query: "carpenter", icon: "carpentry" },
  { id: "handyman", label: "Handymen", service: "maintenance", query: "", icon: "maintenance" },
];

export function NearbyMap() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { location, status: geoStatus, error: geoError } = useGeoState();
  const customer = useDb((d) => (d.session?.role === "customer" ? findCustomer(d, d.session.userId) : undefined));
  const isCustomer = Boolean(customer);

  const requestedService = params.get("service") as ServiceId | null;
  const activeService = requestedService && SERVICE_IDS.includes(requestedService) ? requestedService : null;
  const urlQuery = params.get("q") ?? "";
  const urlRadius = Number(params.get("radius"));
  const initialRadius = MAP_RADIUS_OPTIONS.includes(urlRadius as (typeof MAP_RADIUS_OPTIONS)[number])
    ? urlRadius
    : DEFAULT_MAP_RADIUS_KM;

  const [searchInput, setSearchInput] = useState(urlQuery);
  const [radiusKm, setRadiusKm] = useState<number>(initialRadius);
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  // The card being pointed at in the list, so its marker on the map lights up too.
  const [hoveredWorkerId, setHoveredWorkerId] = useState<string | null>(null);
  // A spot chosen with "Search this area" on the map. It takes over from GPS and the area list until either is used again.
  const [pinnedCenter, setPinnedCenter] = useState<GeoPoint | null>(null);
  const [selectedArea, setSelectedArea] = useState<string>(() => {
    const paramArea = params.get("area");
    if (paramArea && AREAS.includes(paramArea)) return paramArea;
    if (location?.area && AREAS.includes(location.area)) return location.area;
    if (customer?.area && AREAS.includes(customer.area)) return customer.area;
    return "East Legon";
  });

  useEffect(() => {
    setSearchInput(urlQuery);
  }, [urlQuery]);

  // Automatically detect customer's current location when opening the Map feature
  useEffect(() => {
    if (!location) {
      void detectLocation({ silent: true });
    }
  }, []);

  useEffect(() => {
    if (location?.area && !params.get("area")) {
      setSelectedArea(location.area);
    }
  }, [location?.area]);

  const activeQuery = searchInput.trim();
  const reading = useMemo(() => readQuery(activeQuery), [activeQuery]);
  useTitle(`Nearby professionals map · ${BRAND.name}`);

  // Customer geographical coordinates (live GPS when in same area, or selected neighbourhood coordinates)
  const customerCoords: GeoPoint = useMemo(() => {
    if (pinnedCenter) return pinnedCenter;
    if (location && (!selectedArea || location.area === selectedArea)) {
      return { lat: location.lat, lng: location.lng };
    }
    if (selectedArea && AREA_COORDS[selectedArea]) {
      return AREA_COORDS[selectedArea];
    }
    if (customer?.location) {
      return { lat: customer.location.lat, lng: customer.location.lng };
    }
    return AREA_COORDS["East Legon"];
  }, [pinnedCenter, location, selectedArea, customer?.location]);

  // Database/store query strictly enforcing the 2 km (or selected) geographical radius
  const nearbyWorkers = useNearbyWorkers({
    center: customerCoords,
    radiusKm,
    service: activeService,
    query: activeQuery,
  });

  // Keep selectedWorkerId valid when search or radius filters change
  useEffect(() => {
    if (selectedWorkerId && !nearbyWorkers.some((r) => r.w.id === selectedWorkerId)) {
      setSelectedWorkerId(null);
    }
  }, [nearbyWorkers, selectedWorkerId]);

  const syncUrlParams = (updates: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(updates)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const handleUseMyLocation = async () => {
    const loc = await detectLocation();
    if (loc) {
      setPinnedCenter(null);
      setSelectedArea(loc.area);
      syncUrlParams({ area: loc.area });
      if (customer) {
        try {
          await updateCustomerLocation(customer.id, { area: loc.area, lat: loc.lat, lng: loc.lng });
        } catch {
          /* ignore */
        }
      }
    }
  };

  const handleSelectManualArea = (area: string) => {
    if (!area || !AREAS.includes(area)) return;
    setPinnedCenter(null);
    setSelectedArea(area);
    setManualLocation(area);
    syncUrlParams({ area });
  };

  // "Search this area" on the map: look around the spot the map was moved to.
  const handleSearchHere = (center: GeoPoint) => {
    const point = { lat: Number(center.lat.toFixed(4)), lng: Number(center.lng.toFixed(4)) };
    const area = nearestArea(point.lat, point.lng);
    setPinnedCenter(point);
    setSelectedWorkerId(null);
    setSelectedArea(area);
    syncUrlParams({ area });
  };

  // Choosing someone in the list shows them on the map, even if the map has scrolled out of view.
  const handleSelectFromList = (workerId: string) => {
    setSelectedWorkerId(workerId);
    document.getElementById("nearby-map")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const handleChangeRadius = (km: number) => {
    setRadiusKm(km);
    syncUrlParams({ radius: km === DEFAULT_MAP_RADIUS_KM ? null : String(km) });
  };

  const handleClearFilters = () => {
    setSearchInput("");
    setSelectedWorkerId(null);
    syncUrlParams({ q: null, service: null });
  };

  const handleBookWorker = (workerId: string, preferredService: ServiceId, workerAreas: string[], baseArea: string) => {
    const targetArea = workerAreas.includes(selectedArea) ? selectedArea : baseArea;
    const search = new URLSearchParams({
      service: preferredService,
      ...(targetArea ? { area: targetArea } : {}),
      // The words the customer searched with become the request's title ("Leaking pipes").
      ...(activeQuery && (activeService || reading.service) ? { title: titleFrom(activeQuery) } : {}),
    });
    const bookPath = `/book/${workerId}?${search.toString()}`;
    navigate(isCustomer ? bookPath : `/login?as=customer&next=${encodeURIComponent(bookPath)}`);
  };

  return (
    <div className="mx-auto max-w-7xl px-4 pt-5 pb-24 sm:px-6 sm:pt-8 lg:pb-14">
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="sf-eyebrow inline-flex items-center gap-1.5">
            <BroadcastIcon className="size-3.5 text-celadon-deep" aria-hidden />
            LIVE GEOLOCATION DISCOVERY · {radiusKm} KM RADIUS
          </p>
          <h1 className="display mt-1 text-2xl text-ink sm:text-4xl">Nearby professionals map</h1>
          <p className="mt-1.5 max-w-2xl text-xs text-ink-soft sm:text-sm">
            Discover verified, available professionals sharing their live location within {radiusKm} km of{" "}
            <strong className="font-bold text-ink">{selectedArea}</strong>. Tap any profile marker to view details and request service.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleUseMyLocation}
            disabled={geoStatus === "locating"}
            className="press inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border border-brand-edge bg-brand-wash px-4 text-xs font-bold text-brand hover:bg-brand-edge/60"
          >
            <CrosshairIcon className="size-4" aria-hidden />
            {geoStatus === "locating"
              ? "Detecting GPS…"
              : location?.source === "gps"
                ? `GPS: ${location.area}`
                : "Use my current location"}
          </button>
        </div>
      </header>

      {/* Dedicated Map Search Bar & Quick Profession Pills */}
      <div className="mt-5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <form
            role="search"
            aria-label="Search nearby professionals on map"
            onSubmit={(e) => {
              e.preventDefault();
              syncUrlParams({ q: searchInput.trim() || null });
            }}
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl border border-[#d5e0e6] bg-tile px-3.5 py-1.5 shadow-[var(--shadow-flush)] focus-within:border-brand"
          >
            <MagnifyingGlassIcon className="size-4.5 shrink-0 text-ink-soft" aria-hidden />
            <label htmlFor="map-search-input" className="sr-only">
              Search profession on map
            </label>
            <input
              id="map-search-input"
              type="search"
              value={searchInput}
              onChange={(e) => {
                const nextVal = e.target.value;
                setSearchInput(nextVal);
                syncUrlParams({ q: nextVal.trim() || null });
              }}
              placeholder="Describe the job or a trade: leaking pipe, sparking socket…"
              className="min-h-10 min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-faint focus:outline-none"
            />
            {(searchInput || activeService) && (
              <button
                type="button"
                aria-label="Clear map search"
                onClick={handleClearFilters}
                className="press grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-ink-soft hover:bg-grout hover:text-ink"
              >
                <XIcon className="size-4" aria-hidden />
              </button>
            )}
            <button
              type="submit"
              className="press min-h-9 shrink-0 cursor-pointer rounded-xl bg-brand-fill px-4 text-xs font-bold text-white hover:bg-brand-fill"
            >
              Find on map
            </button>
          </form>
        </div>

        <SearchMatch reading={reading} chosen={activeService} count={nearbyWorkers.length} onChoose={(s) => syncUrlParams({ service: s })} onClear={handleClearFilters} />

        {/* Quick Profession Filter Bar */}
        <div
          role="group"
          aria-label="Filter map by profession"
          className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar"
        >
          {QUICK_PROFESSIONS.map(({ id, label, service, query, icon }) => {
            const isActive =
              id === "all"
                ? !activeService && !activeQuery
                : service
                  ? activeService === service && !activeQuery
                  : activeQuery.toLowerCase() === query.toLowerCase() || (!activeService && !!icon && reading.service === icon);
            return (
              <FilterChip
                key={id}
                active={isActive}
                onClick={() => {
                  setSearchInput(query);
                  syncUrlParams({
                    service: service ?? null,
                    q: query || null,
                  });
                }}
              >
                {icon ? <ServiceIcon service={icon} size={22} className="-my-1 -ml-1" /> : <CompassIcon className="size-4" aria-hidden />}
                {label}
              </FilterChip>
            );
          })}
        </div>
      </div>

      {/* Interactive Uber-Style Map */}
      <div id="nearby-map" className="mt-4 scroll-mt-24">
      <UberServiceMap
        entries={nearbyWorkers}
        highlightedWorkerId={hoveredWorkerId}
        onSearchHere={handleSearchHere}
        pinned={Boolean(pinnedCenter)}
        activeService={activeService}
        searchQuery={activeQuery}
        selectedArea={selectedArea}
        customerCoords={customerCoords}
        userLocation={location}
        geoStatus={geoStatus}
        geoError={geoError}
        isCustomer={isCustomer}
        selectedWorkerId={selectedWorkerId}
        onSelectWorker={setSelectedWorkerId}
        onRequestLocation={handleUseMyLocation}
        onSelectManualArea={handleSelectManualArea}
        radiusKm={radiusKm}
        onChangeRadiusKm={handleChangeRadius}
        onClearFilters={handleClearFilters}
      />
      </div>

      {/* Nearby Available Professionals Summary Cards Below Map */}
      <section aria-label="Professionals within discovery radius" className="mt-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="display-narrow text-base text-ink sm:text-lg">
            {nearbyWorkers.length > 0
              ? `Available within ${radiusKm} km of ${selectedArea} (${nearbyWorkers.length})`
              : `No professionals within ${radiusKm} km of ${selectedArea}`}
          </h2>
          {radiusKm !== DEFAULT_MAP_RADIUS_KM && (
            <button
              type="button"
              onClick={() => handleChangeRadius(DEFAULT_MAP_RADIUS_KM)}
              className="text-xs font-bold text-brand hover:underline"
            >
              Reset to default 2 km radius
            </button>
          )}
        </div>

        {nearbyWorkers.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {nearbyWorkers.map(({ w, stats, distanceKm }) => {
              const prof = resolveWorkerProfession(w, activeService, activeQuery);
              const avatar = workerAvatarUrl(w);
              const isSelected = selectedWorkerId === w.id;
              return (
                <article
                  key={w.id}
                  onClick={() => handleSelectFromList(w.id)}
                  onMouseEnter={() => setHoveredWorkerId(w.id)}
                  onMouseLeave={() => setHoveredWorkerId((current) => (current === w.id ? null : current))}
                  className={` flex cursor-pointer flex-col justify-between rounded-[18px] border bg-tile p-4 shadow-[var(--shadow-flush)] transition-all ${
                    isSelected
                      ? "border-brand ring-2 ring-brand/30"
                      : "border-line-strong/90 hover:border-brand-edge"
                  }`}
                >
                  <div className="flex items-start gap-3.5">
                    <div className="relative shrink-0">
                      <img
                        src={avatar}
                        alt={w.name}
                        className="size-13 rounded-full border-2 border-white object-cover shadow-xs"
                      />
                      <span
                        title="Available now"
                        className="absolute -right-0.5 -bottom-0.5 size-3.5 rounded-full border-2 border-white bg-celadon-fill"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <h3 className="truncate text-sm font-extrabold text-ink">{w.name}</h3>
                        <span className="rounded-full bg-celadon-wash px-2 py-0.5 text-xs font-bold text-celadon-deep">
                          {formatDistance(distanceKm)}
                        </span>
                      </div>
                      <p className="text-xs font-bold text-brand">
                        {prof.roleLabel} · {prof.serviceLabel}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-soft">
                        <Stars value={stats.rating} count={stats.reviews} />
                        <VerifiedBadge status={w.verification} compact />
                      </div>
                    </div>
                  </div>

                  <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-line pt-3">
                    <div className="text-xs">
                      <span className="text-ink-faint">From </span>
                      <strong className="font-extrabold text-ink">{priceFrom(w)}</strong>{" "}
                      <span className="text-ink-faint">{w.pricing.unit}</span>
                    </div>
                    <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                      <Link
                        to={`/workers/${w.id}?${new URLSearchParams({ service: prof.serviceId, ...(activeQuery && (activeService || reading.service) ? { need: activeQuery } : {}) })}`}
                        className="press inline-flex min-h-9 items-center rounded-full border border-grout-deep bg-tile px-3 text-xs font-bold text-ink hover:bg-tile-dim"
                      >
                        View profile
                      </Link>
                      <button
                        type="button"
                        onClick={() => handleBookWorker(w.id, prof.serviceId, w.areas, w.baseArea)}
                        className="press inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-full bg-brand-fill px-3.5 text-xs font-extrabold text-white hover:bg-brand-hover"
                      >
                        Request service
                        <ArrowRightIcon className="size-3.5" aria-hidden />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="rounded-[18px] border border-dashed border-grout-deep bg-tile-dim p-6 text-center">
            <p className="text-sm font-bold text-ink">
              No matching professionals available within {radiusKm} km of {selectedArea}.
            </p>
            <p className="mx-auto mt-1 max-w-md text-xs text-ink-soft">
              Only available professionals sharing their live coordinates within {radiusKm} km are displayed. You can expand the search radius or switch neighbourhoods above.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {radiusKm < 15 && (
                <button
                  type="button"
                  onClick={() => handleChangeRadius(15)}
                  className="press inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full bg-brand-fill px-4 text-xs font-bold text-white hover:bg-brand-hover"
                >
                  Expand radius to 15 km
                </button>
              )}
              {(activeQuery || activeService) && (
                <button
                  type="button"
                  onClick={handleClearFilters}
                  className="press inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border border-grout-deep bg-tile px-4 text-xs font-bold text-ink hover:bg-tile-dim"
                >
                  Clear profession filter
                </button>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
