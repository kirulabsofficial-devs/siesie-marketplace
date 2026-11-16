import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowRightIcon, ArrowsInIcon, ArrowsOutIcon, BroadcastIcon, ClockIcon, CompassIcon, CrosshairIcon, MagnifyingGlassPlusIcon, MapPinIcon, MinusIcon, PlusIcon, ShieldCheckIcon, StackSimpleIcon, XIcon } from "@phosphor-icons/react";
import { AREAS, SERVICES } from "../config";
import type { ServiceId, Worker } from "../data/types";
import type { NearbyWorkerResult } from "../data/store";
import { workerAvatarUrl } from "../lib/avatars";
import { cn } from "../lib/cn";
import {
  DEFAULT_MAP_RADIUS_KM,
  formatDistance,
  type GeoPoint,
  haversineKm,
  MAP_RADIUS_OPTIONS,
  type UserLocation,
  watchLiveLocation,
} from "../lib/geo";
import { useGoogleMaps } from "../lib/googleMaps";
import { priceFrom } from "../lib/pricing";
import { readQuery } from "../lib/serviceSearch";
import { GoogleSurface } from "./map/GoogleSurface";
import type { MapSurfaceHandle, MapWorker } from "./map/markers";
import { VECTOR_ZOOM_LIMITS, VectorSurface } from "./map/VectorSurface";
import { Stars, VerifiedBadge } from "./ui";

/*
 * The nearby-professionals map.
 *
 * This file is the frame: the status bar, the controls and the cards. The map inside it
 * is drawn by one of two interchangeable surfaces:
 *   - GoogleSurface: real Google Maps, used whenever a Maps key is available;
 *   - VectorSurface: the built-in drawn map, used by the test builds and whenever Google
 *     Maps is not configured, cannot be reached or refuses the key.
 * Both draw the same markers, so everything around them works the same on either.
 */

interface UberServiceMapProps {
  entries: NearbyWorkerResult[];
  activeService: ServiceId | null;
  searchQuery: string;
  selectedArea: string;
  customerCoords: GeoPoint;
  userLocation: UserLocation | null;
  geoStatus: "idle" | "locating" | "granted" | "denied" | "unavailable" | "error";
  geoError: string | null;
  isCustomer: boolean;
  selectedWorkerId: string | null;
  onSelectWorker: (workerId: string | null) => void;
  onRequestLocation: () => void;
  onSelectManualArea: (area: string) => void;
  radiusKm: number;
  onChangeRadiusKm: (km: number) => void;
  onClearFilters?: () => void;
  /** A professional being pointed at in the list beside the map. */
  highlightedWorkerId?: string | null;
  /** Search around a spot the person moved the map to. Enables the "Search this area" button. */
  onSearchHere?: (center: GeoPoint) => void;
  /** The search point is a spot picked on the map, not the person's own location. */
  pinned?: boolean;
  className?: string;
}

const GOOGLE_ZOOM_LIMITS = { min: 6, max: 19 };
const controlButton = "press grid size-10 cursor-pointer place-items-center rounded-full border border-line-strong/90 bg-tile/95 text-ink shadow-md backdrop-blur-md hover:bg-tile disabled:opacity-45";

export function resolveWorkerProfession(
  worker: Worker,
  activeService: ServiceId | null,
  query: string,
): {
  serviceId: ServiceId;
  roleLabel: string;
  serviceLabel: string;
} {
  // The trade the search was read as ("leaking pipes" → plumbing), if this pro offers it.
  const reading = query.trim() ? readQuery(query) : null;
  const fit = [activeService, reading?.service, ...(reading?.candidates.map((c) => c.service) ?? [])].find((s): s is ServiceId => !!s && worker.services.includes(s));
  if (fit) {
    const meta = SERVICES[fit];
    return { serviceId: fit, roleLabel: meta.worker, serviceLabel: meta.label };
  }
  const q = query.toLowerCase().trim();

  if (q) {
    if (q.includes("plumb") && (worker.services.includes("plumbing") || worker.bio.toLowerCase().includes("plumb"))) {
      return {
        serviceId: worker.services.includes("plumbing") ? "plumbing" : worker.services[0],
        roleLabel: "Plumber",
        serviceLabel: "Plumbing",
      };
    }
    if (q.includes("electr") && (worker.services.includes("electrical") || worker.bio.toLowerCase().includes("electr"))) {
      return {
        serviceId: worker.services.includes("electrical") ? "electrical" : worker.services[0],
        roleLabel: "Electrician",
        serviceLabel: "Electrical services",
      };
    }
    if (q.includes("carpent") && (worker.services.includes("carpentry") || worker.bio.toLowerCase().includes("carpent"))) {
      return {
        serviceId: worker.services.includes("carpentry") ? "carpentry" : worker.services[0],
        roleLabel: "Carpenter",
        serviceLabel: "Carpentry",
      };
    }
    for (const s of worker.services) {
      const meta = SERVICES[s];
      if (meta.worker.toLowerCase().includes(q) || meta.label.toLowerCase().includes(q)) {
        return { serviceId: s, roleLabel: meta.worker, serviceLabel: meta.label };
      }
    }
  }

  const primary = worker.services[0] ?? "maintenance";
  const meta = SERVICES[primary];
  return { serviceId: primary, roleLabel: meta.worker, serviceLabel: meta.label };
}

export function UberServiceMap({
  entries,
  activeService,
  searchQuery,
  selectedArea,
  customerCoords,
  userLocation,
  geoStatus,
  geoError,
  isCustomer,
  selectedWorkerId,
  onSelectWorker,
  onRequestLocation,
  onSelectManualArea,
  radiusKm = DEFAULT_MAP_RADIUS_KM,
  onChangeRadiusKm,
  onClearFilters,
  highlightedWorkerId = null,
  onSearchHere,
  pinned = false,
  className,
}: UberServiceMapProps) {
  const navigate = useNavigate();
  const google = useGoogleMaps();
  const onGoogle = google.status === "ready" && !!google.api;
  // Only the live site waits on Google; everything else knows at once it has no key.
  const waiting = google.status === "idle" || google.status === "loading";
  const surface = useRef<MapSurfaceHandle>(null);
  const [zoom, setZoom] = useState(14);
  const [satellite, setSatellite] = useState(false);
  const [expanded, setExpanded] = useState(false);
  /** Where the person dragged the map to, once it is far enough to be worth searching there. */
  const [movedTo, setMovedTo] = useState<GeoPoint | null>(null);

  // Live micro-drift tick so available workers with locationSharing show realistic live GPS updates
  const [liveTick, setLiveTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        setLiveTick((t) => (t + 1) % 360);
      }
    }, 8000);
    return () => window.clearInterval(timer);
  }, []);

  // Subscribe to battery-friendly live GPS watcher when mounted
  useEffect(() => {
    return watchLiveLocation();
  }, []);

  // Enrich database-filtered entries (already strictly <= radiusKm) with avatar & live coordinates
  const visibleWorkers: MapWorker[] = useMemo(() => {
    return entries
      .map((entry, idx) => {
        const phase = ((liveTick + idx * 47) * Math.PI) / 180;
        const driftLat = liveTick === 0 ? 0 : Math.sin(phase) * 0.00018;
        const driftLng = liveTick === 0 ? 0 : Math.cos(phase) * 0.00018;
        const coords: GeoPoint = {
          lat: Number((entry.coords.lat + driftLat).toFixed(4)),
          lng: Number((entry.coords.lng + driftLng).toFixed(4)),
        };
        const liveDist = haversineKm(customerCoords, coords);
        if (liveDist > radiusKm) return null;
        return {
          ...entry,
          coords,
          distanceKm: liveDist,
          avatarUrl: workerAvatarUrl(entry.w),
          profession: resolveWorkerProfession(entry.w, activeService, searchQuery),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [entries, activeService, searchQuery, customerCoords, radiusKm, liveTick]);

  const selectedWorker = useMemo(
    () => visibleWorkers.find((m) => m.w.id === selectedWorkerId) ?? null,
    [visibleWorkers, selectedWorkerId],
  );

  const handleSelect = useCallback(
    (item: MapWorker | null) => onSelectWorker(item ? item.w.id : null),
    [onSelectWorker],
  );

  // Bring a newly selected professional into view, whether they were picked on the map or in the list.
  const selectedKey = selectedWorker?.w.id ?? null;
  useEffect(() => {
    if (selectedWorker) surface.current?.focus(selectedWorker.coords);
  }, [selectedKey, onGoogle]);

  // A different surface, or a different search, starts from a clean slate.
  useEffect(() => { setMovedTo(null); }, [onGoogle, customerCoords.lat, customerCoords.lng, radiusKm]);

  // The full-screen map: lock the page behind it and let Escape close it.
  useEffect(() => {
    if (!expanded) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [expanded]);
  // Full screen is a Google Maps feature; leave it if the map falls back.
  useEffect(() => { if (!onGoogle) setExpanded(false); }, [onGoogle]);

  const handleRecenter = () => {
    surface.current?.recenter();
    setMovedTo(null);
    if (geoStatus === "idle") {
      onRequestLocation();
    }
  };

  const handleRequestService = (worker: Worker, preferredService: ServiceId) => {
    const targetArea =
      selectedArea && worker.areas.includes(selectedArea)
        ? selectedArea
        : userLocation?.area && worker.areas.includes(userLocation.area)
          ? userLocation.area
          : worker.baseArea;
    const bookService = worker.services.includes(preferredService) ? preferredService : worker.services[0];
    const search = new URLSearchParams({
      service: bookService,
      ...(targetArea ? { area: targetArea } : {}),
    });
    const bookPath = `/book/${worker.id}?${search.toString()}`;
    navigate(isCustomer ? bookPath : `/login?as=customer&next=${encodeURIComponent(bookPath)}`);
  };

  const estimatedMinutes = selectedWorker
    ? Math.max(8, Math.min(45, Math.round(selectedWorker.distanceKm * 4 + 6)))
    : 12;

  const activeArea = selectedArea || userLocation?.area || "East Legon";
  const centerLabel = `${pinned ? "Searching" : "You"} · ${activeArea}`;
  const limits = onGoogle ? GOOGLE_ZOOM_LIMITS : VECTOR_ZOOM_LIMITS;

  return (
    <section
      aria-label="Interactive nearby professionals map"
      className={cn(
        "overflow-hidden border-[#d8e2e8] bg-[#e9f0f4]",
        expanded
          ? "fixed inset-0 z-50 flex flex-col"
          : "relative rounded-[22px] border shadow-[0_18px_42px_-22px_rgba(20,46,67,0.28)]",
        !expanded && className,
      )}
    >
      {/* Top Status & Discovery Control Bar */}
      <div className="relative z-20 flex flex-wrap items-center justify-between gap-2.5 border-b border-[#dde6ec] bg-tile/95 px-3.5 py-2.5 backdrop-blur-md sm:px-5 sm:py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="relative flex size-2.5 shrink-0">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-celadon opacity-75" />
            <span className="relative inline-flex size-2.5 rounded-full bg-celadon-fill" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-extrabold text-ink sm:text-sm" aria-live="polite">
              {visibleWorkers.length} available {visibleWorkers.length === 1 ? "professional" : "professionals"} within {radiusKm} km
              {activeService ? ` · ${SERVICES[activeService].label}` : ""}
              {searchQuery ? ` · “${searchQuery}”` : ""}
            </p>
            <p className="truncate text-[11px] text-ink-soft">
              {userLocation?.source === "gps"
                ? `Live GPS near ${userLocation.area} (${customerCoords.lat.toFixed(3)}, ${customerCoords.lng.toFixed(3)})`
                : `Near ${selectedArea || userLocation?.area || "East Legon"} (${customerCoords.lat.toFixed(3)}, ${customerCoords.lng.toFixed(3)})`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {/* Discovery radius selector (Default 2 km) */}
          <label className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-grout-deep bg-tile-dim px-3 text-xs font-bold text-ink-mid">
            <CompassIcon className="size-3.5 text-brand" aria-hidden />
            <span className="sr-only">Search radius</span>
            <select
              aria-label="Search radius"
              value={radiusKm}
              onChange={(e) => onChangeRadiusKm(Number(e.target.value))}
              className="cursor-pointer bg-transparent font-bold text-ink focus:outline-none"
            >
              {MAP_RADIUS_OPTIONS.map((km) => (
                <option key={km} value={km}>
                  Within {km} km{km === DEFAULT_MAP_RADIUS_KM ? " (default)" : ""}
                </option>
              ))}
            </select>
          </label>

          {/* Neighbourhood selector for quick relocation / permission fallback */}
          <select
            aria-label="Map location area"
            value={selectedArea || userLocation?.area || "East Legon"}
            onChange={(e) => onSelectManualArea(e.target.value)}
            className="min-h-9 cursor-pointer rounded-full border border-grout-deep bg-tile px-3 text-xs font-bold text-ink hover:bg-tile-dim"
          >
            {AREAS.filter((a) => a !== "Other").map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onRequestLocation}
            disabled={geoStatus === "locating"}
            className="press inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full bg-brand-wash px-3 text-xs font-bold text-brand hover:bg-brand-edge/70 disabled:opacity-50"
          >
            <CrosshairIcon className="size-3.5" aria-hidden />
            {geoStatus === "locating" ? "Locating…" : userLocation?.source === "gps" ? "GPS active" : "Use my GPS"}
          </button>
        </div>
      </div>

      {/* Location Permission / Denied Warning Banner */}
      {(geoStatus === "denied" || geoStatus === "unavailable" || geoStatus === "error") && geoError && (
        <div
          role="status"
          className="relative z-20 flex flex-wrap items-center justify-between gap-2 border-b border-brand-edge bg-brand-wash/90 px-3.5 py-2 text-xs font-semibold text-ink-mid sm:px-5"
        >
          <span>{geoError}</span>
          <button
            type="button"
            onClick={onRequestLocation}
            className="font-bold text-brand underline underline-offset-2 hover:text-ink"
          >
            Try GPS again
          </button>
        </div>
      )}

      {/* Interactive Map Canvas */}
      <div
        className={cn(
          "relative w-full overflow-hidden bg-[#edf2f5]",
          expanded ? "min-h-0 flex-1" : "h-[480px] sm:h-[560px]",
        )}
      >
        {onGoogle && google.api ? (
          <GoogleSurface
            ref={surface}
            api={google.api}
            center={customerCoords}
            radiusKm={radiusKm}
            centerLabel={centerLabel}
            workers={visibleWorkers}
            selectedId={selectedWorker?.w.id ?? null}
            highlightedId={highlightedWorkerId}
            satellite={satellite}
            immersive={expanded}
            onSelect={handleSelect}
            onZoomChange={setZoom}
            onMoved={setMovedTo}
          />
        ) : waiting ? (
          <div role="status" aria-label="Loading the map" className="absolute inset-0 animate-pulse bg-[#e4ebef]">
            <span className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-xs font-bold text-ink-soft">Loading the map…</span>
          </div>
        ) : (
          <VectorSurface
            ref={surface}
            center={customerCoords}
            radiusKm={radiusKm}
            centerLabel={centerLabel}
            activeArea={activeArea}
            workers={visibleWorkers}
            selectedId={selectedWorker?.w.id ?? null}
            highlightedId={highlightedWorkerId}
            onSelect={handleSelect}
            onZoomChange={setZoom}
          />
        )}

        {/* Search wherever the map was moved to */}
        {onGoogle && movedTo && onSearchHere && (
          <div data-map-interactive="true" className="pointer-events-none absolute inset-x-0 top-3.5 z-20 flex justify-center">
            <button
              type="button"
              onClick={() => {
                onSearchHere(movedTo);
                setMovedTo(null);
              }}
              className="press animate-rise pointer-events-auto inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full bg-ink px-4 text-xs font-extrabold text-canvas shadow-[0_10px_26px_-8px_rgba(20,46,67,0.6)] hover:bg-brand-hover"
            >
              <MagnifyingGlassPlusIcon className="size-4" aria-hidden />
              Search this area
            </button>
          </div>
        )}

        {/* Floating Map Controls (Right Side) */}
        <div
          data-map-interactive="true"
          className="absolute top-3.5 right-3.5 z-20 flex flex-col gap-1.5"
        >
          {onGoogle && (
            <button
              type="button"
              onClick={() => setExpanded((open) => !open)}
              aria-label={expanded ? "Exit full screen map" : "Open full screen map"}
              aria-pressed={expanded}
              title={expanded ? "Exit full screen" : "Full screen"}
              className={controlButton}
            >
              {expanded ? <ArrowsInIcon className="size-4.5" aria-hidden /> : <ArrowsOutIcon className="size-4.5" aria-hidden />}
            </button>
          )}
          <button
            type="button"
            onClick={handleRecenter}
            aria-label="Center map on my location"
            title="Center map on my location"
            className={cn(controlButton, "text-brand")}
          >
            <CrosshairIcon className="size-4.5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => surface.current?.zoomBy(1)}
            disabled={waiting || zoom >= limits.max}
            aria-label="Zoom in"
            title="Zoom in"
            className={controlButton}
          >
            <PlusIcon className="size-4.5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => surface.current?.zoomBy(-1)}
            disabled={waiting || zoom <= limits.min}
            aria-label="Zoom out"
            title="Zoom out"
            className={controlButton}
          >
            <MinusIcon className="size-4.5" aria-hidden />
          </button>
          {onGoogle && (
            <button
              type="button"
              onClick={() => setSatellite((on) => !on)}
              aria-label={satellite ? "Show the street map" : "Show satellite view"}
              aria-pressed={satellite}
              title={satellite ? "Street map" : "Satellite"}
              className={satellite
                ? "press grid size-10 cursor-pointer place-items-center rounded-full border border-brand bg-brand-fill text-white shadow-md hover:bg-brand-hover"
                : controlButton}
            >
              <StackSimpleIcon className="size-4.5" aria-hidden />
            </button>
          )}
        </div>

        {/* Floating Worker Quick-Select Pill Strip (Bottom when no card is open) */}
        {!selectedWorker && visibleWorkers.length > 0 && (
          <div
            data-map-interactive="true"
            className={cn("absolute inset-x-3 z-20 flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar", onGoogle ? "bottom-8" : "bottom-3")}
          >
            {visibleWorkers.map((item) => (
              <button
                key={item.w.id}
                type="button"
                onClick={() => handleSelect(item)}
                className="press inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2.5 rounded-full border border-line-strong/90 bg-tile/95 py-1 pr-3.5 pl-1.5 text-left text-xs shadow-md backdrop-blur-md hover:border-brand"
              >
                <img
                  src={item.avatarUrl}
                  alt=""
                  className="size-8 rounded-full object-cover ring-1 ring-line-strong"
                />
                <span>
                  <strong className="block text-ink">{item.w.name}</strong>
                  <span className="block text-xs font-semibold text-ink-soft">
                    {item.profession.roleLabel} · {formatDistance(item.distanceKm)}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Selected Worker Compact Details Card (Uber-style Floating Card) */}
        {selectedWorker && (
          <div
            data-map-interactive="true"
            role="dialog"
            aria-label={`Selected professional: ${selectedWorker.w.name}`}
            className={cn("animate-rise absolute inset-x-3 z-30 mx-auto max-w-xl rounded-[18px] border border-line-strong/95 bg-tile/98 p-4 shadow-[0_20px_50px_-15px_rgba(20,46,67,0.45)] backdrop-blur-xl sm:inset-x-4 sm:p-5", onGoogle ? "bottom-8 sm:bottom-9" : "bottom-3 sm:bottom-4")}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3.5">
                <div className="relative shrink-0">
                  <img
                    src={selectedWorker.avatarUrl}
                    alt={selectedWorker.w.name}
                    className="size-14 rounded-full border-2 border-brand/20 object-cover shadow-sm sm:size-16"
                  />
                  <span className="absolute -right-0.5 -bottom-0.5 inline-flex size-4 items-center justify-center rounded-full border-2 border-white bg-celadon-fill" />
                </div>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="truncate text-base font-extrabold text-ink sm:text-lg">
                      {selectedWorker.w.name}
                    </h3>
                    <VerifiedBadge status={selectedWorker.w.verification} compact />
                    <span className="inline-flex items-center gap-1 rounded-full bg-celadon-wash px-2 py-0.5 text-[11px] font-bold text-celadon-deep">
                      <BroadcastIcon className="size-3" aria-hidden />
                      Available now
                    </span>
                  </div>

                  <p className="mt-0.5 text-xs font-bold text-brand sm:text-sm">
                    {selectedWorker.profession.roleLabel} · {selectedWorker.profession.serviceLabel}
                  </p>

                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-soft">
                    <Stars value={selectedWorker.stats.rating} count={selectedWorker.stats.reviews} />
                    <span className="inline-flex items-center gap-1 font-semibold text-ink-mid">
                      <MapPinIcon className="size-3.5 text-brand" aria-hidden />
                      {formatDistance(selectedWorker.distanceKm)} ({selectedWorker.w.baseArea})
                    </span>
                    <span className="inline-flex items-center gap-1 font-semibold text-ink-soft">
                      <ClockIcon className="size-3.5 text-celadon-deep" aria-hidden />
                      ~{estimatedMinutes} min away
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onSelectWorker(null)}
                aria-label="Close worker card"
                className="press -m-1 grid size-9 shrink-0 cursor-pointer place-items-center rounded-full text-ink-soft hover:bg-grout hover:text-ink"
              >
                <XIcon className="size-4.5" aria-hidden />
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-tile-dim px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  <span className="text-ink-soft">Starting from </span>
                  <strong className="font-extrabold text-ink">{priceFrom(selectedWorker.w)}</strong>{" "}
                  <span className="text-ink-soft">{selectedWorker.w.pricing.unit}</span>
                </span>
                <span className="text-ink-soft">
                  Availability: <strong className="font-semibold text-ink-mid">{selectedWorker.w.availability.note || "Available today"}</strong>
                </span>
              </div>
              <span className="inline-flex items-center gap-1 font-bold text-brand">
                <ShieldCheckIcon className="size-3.5" aria-hidden />
                Escrow protected
              </span>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => handleRequestService(selectedWorker.w, selectedWorker.profession.serviceId)}
                className="press sheen inline-flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-brand-fill px-5 text-xs font-extrabold text-white shadow-[var(--shadow-brand)] hover:bg-brand-hover sm:text-sm"
              >
                Request service
                <ArrowRightIcon className="size-4" aria-hidden />
              </button>
              <Link
                to={`/workers/${selectedWorker.w.id}`}
                className="press inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-grout-deep bg-tile px-4 text-xs font-bold text-ink hover:bg-tile-dim sm:text-sm"
              >
                View profile
              </Link>
            </div>
          </div>
        )}

        {/* Helpful Empty State when no professionals are available within the active radius */}
        {visibleWorkers.length === 0 && (
          <div
            data-map-interactive="true"
            role="status"
            className={cn("absolute inset-x-4 z-20 mx-auto max-w-md rounded-2xl border border-line-strong bg-tile/96 p-5 text-center shadow-lg backdrop-blur-md", onGoogle ? "bottom-9" : "bottom-4")}
          >
            <p className="text-sm font-extrabold text-ink">
              No available professionals within {radiusKm} km
            </p>
            <p className="mt-1 text-xs leading-relaxed text-ink-soft">
              {searchQuery || activeService
                ? `No available professionals matching your search are currently within ${radiusKm} km of ${selectedArea || userLocation?.area || "your location"}.`
                : `There are currently no available professionals sharing their live location within ${radiusKm} km of ${selectedArea || userLocation?.area || "your location"}.`}
            </p>
            <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
              {radiusKm < 15 && (
                <button
                  type="button"
                  onClick={() => onChangeRadiusKm(15)}
                  className="press inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full bg-brand-fill px-4 text-xs font-bold text-white shadow-xs hover:bg-brand-hover"
                >
                  Expand radius to 15 km
                </button>
              )}
              {(searchQuery || activeService) && onClearFilters && (
                <button
                  type="button"
                  onClick={onClearFilters}
                  className="press inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-grout-deep bg-tile px-4 text-xs font-bold text-ink hover:bg-tile-dim"
                >
                  Show all professions
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
