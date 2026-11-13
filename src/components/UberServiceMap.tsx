import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  ArrowRight,
  Clock,
  Compass,
  LocateFixed,
  MapPin,
  Minus,
  Plus,
  Radio,
  ShieldCheck,
  Star,
  X,
} from "lucide-react";
import { AREAS, SERVICES } from "../config";
import type { ServiceId, Worker } from "../data/types";
import type { WorkerStats } from "../data/store";
import { workerAvatarUrl } from "../lib/avatars";
import { cn } from "../lib/cn";
import { firstName } from "../lib/format";
import {
  AREA_COORDS,
  formatDistance,
  type GeoPoint,
  haversineKm,
  isWorkerAvailableNow,
  isWorkerLocationShared,
  type UserLocation,
  watchLiveLocation,
  workerMapCoords,
} from "../lib/geo";
import { priceFrom } from "../lib/pricing";
import { Stars, VerifiedBadge } from "./ui";

export interface MapWorkerEntry {
  w: Worker;
  stats: WorkerStats;
  distanceKm: number | null;
  coversTarget: boolean;
  availableToday: boolean;
}

interface UberServiceMapProps {
  entries: MapWorkerEntry[];
  activeService: ServiceId | null;
  searchQuery: string;
  selectedArea: string;
  userLocation: UserLocation | null;
  geoStatus: "idle" | "locating" | "granted" | "denied" | "unavailable" | "error";
  geoError: string | null;
  isCustomer: boolean;
  selectedWorkerId: string | null;
  onSelectWorker: (workerId: string | null) => void;
  onRequestLocation: () => void;
  onSelectManualArea: (area: string) => void;
  radiusKm: number | null;
  onChangeRadiusKm: (km: number | null) => void;
  className?: string;
}

const ACCRA_DEFAULT: GeoPoint = { lat: 5.622, lng: -0.175 };
const TILE_SIZE = 256;
const MIN_ZOOM = 7;
const MAX_ZOOM = 16;

function lngToWorldX(lng: number, zoom: number): number {
  return ((lng + 180) / 360) * TILE_SIZE * Math.pow(2, zoom);
}

function latToWorldY(lat: number, zoom: number): number {
  const clamped = Math.max(-85, Math.min(85, lat));
  const rad = (clamped * Math.PI) / 180;
  return (
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
    TILE_SIZE *
    Math.pow(2, zoom)
  );
}

function worldXToLng(wx: number, zoom: number): number {
  return (wx / (TILE_SIZE * Math.pow(2, zoom))) * 360 - 180;
}

function worldYToLat(wy: number, zoom: number): number {
  const n = Math.PI - (2 * Math.PI * wy) / (TILE_SIZE * Math.pow(2, zoom));
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/** Approximate meters per pixel at a given latitude and zoom. */
function metersPerPixel(lat: number, zoom: number): number {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);
}

// Major road corridors in Greater Accra / Tema & Kumasi for the resilient vector base layer
const ROAD_ARTERIALS: Array<{ name: string; points: Array<[number, number]>; major?: boolean }> = [
  {
    name: "N1 · George Walker Bush Hwy",
    major: true,
    points: [
      [5.552, -0.36],
      [5.568, -0.31],
      [5.609, -0.249],
      [5.615, -0.205],
      [5.624, -0.172],
      [5.642, -0.11],
      [5.668, -0.03],
      [5.695, 0.015],
    ],
  },
  {
    name: "Spintex Road",
    major: true,
    points: [
      [5.612, -0.172],
      [5.625, -0.135],
      [5.631, -0.104],
      [5.642, -0.062],
      [5.654, -0.025],
    ],
  },
  {
    name: "Liberation Rd · N4",
    major: true,
    points: [
      [5.552, -0.198],
      [5.575, -0.188],
      [5.605, -0.178],
      [5.636, -0.165],
      [5.678, -0.167],
      [5.707, -0.16],
    ],
  },
  {
    name: "Ring Road Central",
    points: [
      [5.543, -0.265],
      [5.569, -0.216],
      [5.572, -0.195],
      [5.562, -0.175],
    ],
  },
  {
    name: "Haatso – Achimota Link",
    points: [
      [5.623, -0.226],
      [5.647, -0.236],
      [5.669, -0.204],
      [5.678, -0.167],
      [5.68, -0.133],
    ],
  },
  {
    name: "Coastal Road",
    points: [
      [5.534, -0.424],
      [5.543, -0.265],
      [5.556, -0.182],
      [5.584, -0.107],
      [5.6, -0.076],
      [5.64, -0.01],
    ],
  },
  {
    name: "Kumasi Southern Bypass",
    major: true,
    points: [
      [6.645, -1.655],
      [6.663, -1.623],
      [6.671, -1.602],
      [6.688, -1.585],
    ],
  },
];

// Gulf of Guinea coastline polygon south of Accra/Tema
const COASTLINE_POINTS: Array<[number, number]> = [
  [5.51, -0.46],
  [5.522, -0.34],
  [5.528, -0.26],
  [5.538, -0.205],
  [5.546, -0.178],
  [5.568, -0.11],
  [5.585, -0.07],
  [5.615, -0.01],
  [5.645, 0.05],
  [5.35, 0.08],
  [5.35, -0.48],
];

const KEY_HUBS = [
  "East Legon",
  "Spintex",
  "Osu",
  "Airport Residential",
  "Madina",
  "Adenta",
  "Dansoman",
  "Lapaz",
  "Achimota",
  "Haatso",
  "Tema Comm. 18",
  "Tema Comm. 25",
  "Kasoa",
  "Weija",
  "Kumasi – Ahodwo",
  "Kumasi – Asokwa",
];

function resolveWorkerProfession(worker: Worker, activeService: ServiceId | null, query: string): {
  serviceId: ServiceId;
  roleLabel: string;
  serviceLabel: string;
} {
  const q = query.toLowerCase().trim();
  if (activeService && worker.services.includes(activeService)) {
    const meta = SERVICES[activeService];
    if (activeService === "maintenance") {
      if (q.includes("plumb") && (worker.services.includes("plumbing") || worker.bio.toLowerCase().includes("plumb"))) {
        return { serviceId: "maintenance", roleLabel: "Plumber", serviceLabel: "Plumbing & Maintenance" };
      }
      if (q.includes("electr") && (worker.services.includes("electrical") || worker.bio.toLowerCase().includes("electr"))) {
        return { serviceId: "maintenance", roleLabel: "Electrician", serviceLabel: "Electrical & Maintenance" };
      }
      if (q.includes("carpent") && (worker.services.includes("carpentry") || worker.bio.toLowerCase().includes("carpent"))) {
        return { serviceId: "maintenance", roleLabel: "Carpenter", serviceLabel: "Carpentry & Maintenance" };
      }
    }
    return { serviceId: activeService, roleLabel: meta.worker, serviceLabel: meta.label };
  }

  for (const s of worker.services) {
    const meta = SERVICES[s];
    if (q && (meta.worker.toLowerCase().includes(q) || meta.label.toLowerCase().includes(q))) {
      return { serviceId: s, roleLabel: meta.worker, serviceLabel: meta.label };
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
  userLocation,
  geoStatus,
  geoError,
  isCustomer,
  selectedWorkerId,
  onSelectWorker,
  onRequestLocation,
  onSelectManualArea,
  radiusKm,
  onChangeRadiusKm,
  className,
}: UberServiceMapProps) {
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 800, height: 460 });

  // Customer anchor point (live GPS if available, or selected manual area, or default Accra)
  const customerPoint: GeoPoint | null = useMemo(() => {
    if (selectedArea && AREA_COORDS[selectedArea]) {
      if (userLocation && userLocation.area === selectedArea) {
        return { lat: userLocation.lat, lng: userLocation.lng };
      }
      return AREA_COORDS[selectedArea];
    }
    if (userLocation) {
      return { lat: userLocation.lat, lng: userLocation.lng };
    }
    return null;
  }, [selectedArea, userLocation]);

  // Live micro-drift tick so available workers with locationSharing show realistic live GPS movement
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

  // Filter to only workers who are available now AND have enabled location sharing
  const mapWorkers = useMemo(() => {
    return entries
      .filter(({ w }) => isWorkerAvailableNow(w) && isWorkerLocationShared(w))
      .map((entry, idx) => {
        const baseCoords = workerMapCoords(entry.w);
        if (!baseCoords) return null;
        // Subtle live GPS oscillation (~35 meters) for online workers sharing location
        const phase = ((liveTick + idx * 47) * Math.PI) / 180;
        const driftLat = liveTick === 0 ? 0 : Math.sin(phase) * 0.00032;
        const driftLng = liveTick === 0 ? 0 : Math.cos(phase) * 0.00032;
        const coords: GeoPoint = {
          lat: Number((baseCoords.lat + driftLat).toFixed(4)),
          lng: Number((baseCoords.lng + driftLng).toFixed(4)),
        };
        const liveDistanceKm = customerPoint ? haversineKm(customerPoint, coords) : entry.distanceKm;
        const withinRadius =
          !customerPoint || !radiusKm ? true : liveDistanceKm !== null && liveDistanceKm <= radiusKm;
        return {
          ...entry,
          coords,
          distanceKm: liveDistanceKm,
          withinRadius,
          avatarUrl: workerAvatarUrl(entry.w),
          profession: resolveWorkerProfession(entry.w, activeService, searchQuery),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [entries, activeService, searchQuery, customerPoint, radiusKm, liveTick]);

  // Workers visible inside the active radius (with automatic fallback if none are in immediate radius)
  const visibleWorkers = useMemo(() => {
    const inRadius = mapWorkers.filter((m) => m.withinRadius);
    return inRadius.length > 0 ? inRadius : mapWorkers;
  }, [mapWorkers]);

  const showingFallbackOutsideRadius = useMemo(() => {
    if (!customerPoint || !radiusKm || mapWorkers.length === 0) return false;
    return mapWorkers.every((m) => !m.withinRadius);
  }, [customerPoint, radiusKm, mapWorkers]);

  // Map camera state: center + zoom
  const [center, setCenter] = useState<GeoPoint>(() => customerPoint ?? ACCRA_DEFAULT);
  const [zoom, setZoom] = useState<number>(12);
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    startCenter: GeoPoint;
    moved: boolean;
  } | null>(null);

  // Measure container size responsively
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateSize) : null;
    ro?.observe(el);
    window.addEventListener("resize", updateSize);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", updateSize);
    };
  }, []);

  // Re-center map when customer location or selected area changes
  useEffect(() => {
    if (customerPoint) {
      setCenter(customerPoint);
      setZoom(selectedArea.startsWith("Kumasi") ? 13 : 12);
    } else if (visibleWorkers.length > 0) {
      setCenter(visibleWorkers[0].coords);
    }
  }, [customerPoint?.lat, customerPoint?.lng, selectedArea]);

  // Keep selected worker valid or auto-select nearest worker when searching
  const selectedWorker = useMemo(
    () => visibleWorkers.find((m) => m.w.id === selectedWorkerId) ?? mapWorkers.find((m) => m.w.id === selectedWorkerId) ?? null,
    [visibleWorkers, mapWorkers, selectedWorkerId],
  );

  const handleMarkerClick = useCallback(
    (workerId: string, coords: GeoPoint) => {
      onSelectWorker(workerId);
      setCenter(coords);
    },
    [onSelectWorker],
  );

  // Convert lat/lng to pixel [x, y] inside viewport
  const project = useCallback(
    (pt: GeoPoint): { x: number; y: number } => {
      const cx = lngToWorldX(center.lng, zoom);
      const cy = latToWorldY(center.lat, zoom);
      const wx = lngToWorldX(pt.lng, zoom);
      const wy = latToWorldY(pt.lat, zoom);
      return {
        x: viewportSize.width / 2 + (wx - cx),
        y: viewportSize.height / 2 + (wy - cy),
      };
    },
    [center.lat, center.lng, zoom, viewportSize.width, viewportSize.height],
  );

  // Green zones / parks / water landmarks for architectural map depth
  const greenZones = useMemo(
    () => [
      {
        name: "Achimota Forest",
        points: [
          [5.635, -0.228],
          [5.638, -0.208],
          [5.616, -0.205],
          [5.614, -0.226],
        ] as Array<[number, number]>,
      },
      {
        name: "Legon Botanical",
        points: [
          [5.665, -0.192],
          [5.668, -0.175],
          [5.648, -0.174],
          [5.646, -0.191],
        ] as Array<[number, number]>,
      },
      {
        name: "Kumasi Golf Park",
        points: [
          [6.678, -1.628],
          [6.681, -1.611],
          [6.666, -1.609],
          [6.664, -1.625],
        ] as Array<[number, number]>,
      },
    ],
    [],
  );

  // Pointer pan handlers
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-map-interactive]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startCenter: center,
      moved: false,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) drag.moved = true;
    const startWx = lngToWorldX(drag.startCenter.lng, zoom);
    const startWy = latToWorldY(drag.startCenter.lat, zoom);
    const nextLng = worldXToLng(startWx - dx, zoom);
    const nextLat = Math.max(4.5, Math.min(11.2, worldYToLat(startWy - dy, zoom)));
    setCenter({
      lat: Number(nextLat.toFixed(5)),
      lng: Number(Math.max(-3.5, Math.min(1.5, nextLng)).toFixed(5)),
    });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
    setIsDragging(false);
  };

  const handleRecenter = () => {
    if (customerPoint) {
      setCenter(customerPoint);
      setZoom(selectedArea.startsWith("Kumasi") ? 13 : 12);
    } else {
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
    const search = new URLSearchParams({
      service: preferredService,
      ...(targetArea ? { area: targetArea } : {}),
    });
    const bookPath = `/book/${worker.id}?${search.toString()}`;
    navigate(isCustomer ? bookPath : `/login?as=customer&next=${encodeURIComponent(bookPath)}`);
  };

  const customerScreen = customerPoint ? project(customerPoint) : null;
  const selectedScreen = selectedWorker ? project(selectedWorker.coords) : null;
  const radiusPixels = useMemo(() => {
    if (!customerPoint || !radiusKm) return 0;
    const mpp = metersPerPixel(customerPoint.lat, zoom);
    return Math.min(1200, Math.max(24, (radiusKm * 1000) / mpp));
  }, [customerPoint, radiusKm, zoom]);

  const estimatedMinutes = selectedWorker?.distanceKm != null
    ? Math.max(12, Math.min(55, Math.round(selectedWorker.distanceKm * 3.2 + 10)))
    : 20;

  return (
    <section
      aria-label="Interactive nearby professionals map"
      className={cn(
        "relative overflow-hidden rounded-[20px] border border-[#d8e2e8] bg-[#e9f0f4] shadow-[0_18px_42px_-22px_rgba(20,46,67,0.28)]",
        className,
      )}
    >
      {/* Top Status & Discovery Control Bar */}
      <div className="relative z-20 flex flex-wrap items-center justify-between gap-2.5 border-b border-[#dde6ec] bg-white/95 px-3.5 py-2.5 backdrop-blur-md sm:px-5 sm:py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="relative flex size-2.5 shrink-0">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex size-2.5 rounded-full bg-emerald-600" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-extrabold text-ink sm:text-sm">
              {visibleWorkers.length} available {visibleWorkers.length === 1 ? "professional" : "professionals"} on map
              {activeService ? ` · ${SERVICES[activeService].label}` : ""}
              {searchQuery ? ` · “${searchQuery}”` : ""}
            </p>
            <p className="truncate text-[11px] text-ink-soft">
              {userLocation?.source === "gps"
                ? `Live GPS near ${userLocation.area} · Updates automatically`
                : selectedArea
                  ? `Showing coverage around ${selectedArea}`
                  : customerPoint
                    ? `Near ${userLocation?.area ?? "Accra"}`
                    : "Enable location or pick a neighbourhood to see distance"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {/* Discovery radius selector */}
          <label className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-grout-deep bg-tile-dim px-3 text-xs font-bold text-ink-mid">
            <Compass className="size-3.5 text-cobalt" aria-hidden />
            <span className="sr-only">Search radius</span>
            <select
              aria-label="Map discovery radius"
              value={radiusKm ?? "all"}
              onChange={(e) => {
                const v = e.target.value;
                onChangeRadiusKm(v === "all" ? null : Number(v));
              }}
              className="cursor-pointer bg-transparent font-bold text-ink focus:outline-none"
            >
              <option value={5}>Within 5 km</option>
              <option value={10}>Within 10 km</option>
              <option value={15}>Within 15 km</option>
              <option value={25}>Within 25 km</option>
              <option value={50}>Within 50 km</option>
              <option value="all">All Ghana</option>
            </select>
          </label>

          {/* Quick city switch */}
          <button
            type="button"
            onClick={() => {
              setCenter(ACCRA_DEFAULT);
              setZoom(12);
            }}
            className={cn(
              "press min-h-9 rounded-full px-3 text-xs font-bold transition-colors",
              center.lat < 6.1 ? "bg-cobalt text-white" : "border border-grout-deep bg-white text-ink-mid hover:bg-tile-dim",
            )}
          >
            Accra & Tema
          </button>
          <button
            type="button"
            onClick={() => {
              setCenter({ lat: 6.666, lng: -1.612 });
              setZoom(13);
            }}
            className={cn(
              "press min-h-9 rounded-full px-3 text-xs font-bold transition-colors",
              center.lat >= 6.1 ? "bg-cobalt text-white" : "border border-grout-deep bg-white text-ink-mid hover:bg-tile-dim",
            )}
          >
            Kumasi
          </button>
        </div>
      </div>

      {/* Location Permission / Fallback Banner when GPS is denied, unavailable, or not yet set */}
      {(geoStatus === "denied" || geoStatus === "unavailable" || geoStatus === "error" || !customerPoint) && (
        <div
          role="region"
          aria-label="Location access fallback"
          className="relative z-20 flex flex-wrap items-center justify-between gap-2 border-b border-cobalt-edge bg-cobalt-wash/90 px-3.5 py-2 text-xs backdrop-blur-sm sm:px-5"
        >
          <span className="font-semibold text-ink-mid">
            {geoError
              ? geoError
              : "Share your location to discover the closest available pros, or choose your neighbourhood:"}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRequestLocation}
              disabled={geoStatus === "locating"}
              className="press inline-flex min-h-9 items-center gap-1.5 rounded-full bg-cobalt-bright px-3 font-bold text-white shadow-xs hover:bg-cobalt"
            >
              <LocateFixed className="size-3.5" aria-hidden />
              {geoStatus === "locating" ? "Locating…" : "Share GPS location"}
            </button>
            <select
              aria-label="Fallback neighbourhood selector"
              value={selectedArea || userLocation?.area || ""}
              onChange={(e) => onSelectManualArea(e.target.value)}
              className="min-h-9 cursor-pointer rounded-full border border-cobalt-edge bg-white px-3 font-bold text-ink"
            >
              <option value="">Choose neighbourhood…</option>
              {AREAS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {showingFallbackOutsideRadius && (
        <div className="relative z-20 flex items-center justify-between gap-2 border-b border-grout-deep bg-white/90 px-3.5 py-1.5 text-xs text-ink-soft sm:px-5">
          <span>
            No available pros within {radiusKm} km right now — showing all {visibleWorkers.length} available pros across Ghana.
          </span>
          <button
            type="button"
            onClick={() => onChangeRadiusKm(null)}
            className="font-bold text-cobalt hover:underline"
          >
            Show all
          </button>
        </div>
      )}

      {/* Interactive Map Canvas */}
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{ touchAction: "pan-y" }}
        className={cn(
          "relative h-[430px] w-full select-none overflow-hidden bg-[#edf2f5] sm:h-[500px]",
          isDragging ? "cursor-grabbing" : "cursor-grab",
        )}
      >
        {/* Architectural Vector Base Map & Route Overlay */}
        <svg
          aria-hidden
          viewBox={`0 0 ${viewportSize.width} ${viewportSize.height}`}
          className="pointer-events-none absolute inset-0 size-full"
        >
          <defs>
            <pattern id="siesie-map-grid" width="56" height="56" patternUnits="userSpaceOnUse">
              <path d="M 56 0 L 0 0 0 56" fill="none" stroke="#1c384c" strokeWidth="0.7" strokeOpacity="0.06" />
              <path d="M 28 0 L 28 56 M 0 28 L 56 28" fill="none" stroke="#1c384c" strokeWidth="0.4" strokeOpacity="0.035" />
            </pattern>
            <radialGradient id="siesie-radius-fill" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#244d68" stopOpacity="0.14" />
              <stop offset="75%" stopColor="#244d68" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#244d68" stopOpacity="0.01" />
            </radialGradient>
          </defs>

          <rect width={viewportSize.width} height={viewportSize.height} fill="url(#siesie-map-grid)" />

          {/* Green Zones / Urban Parks */}
          {greenZones.map((zone) => (
            <polygon
              key={zone.name}
              points={zone.points
                .map(([lat, lng]) => {
                  const p = project({ lat, lng });
                  return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                })
                .join(" ")}
              fill="#d8ebe0"
              fillOpacity="0.65"
              stroke="#b7d8c6"
              strokeWidth="1"
            />
          ))}

          {/* Gulf of Guinea Coastline */}
          <polygon
            points={COASTLINE_POINTS.map(([lat, lng]) => {
              const p = project({ lat, lng });
              return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
            }).join(" ")}
            fill="#cbe1ee"
            fillOpacity="0.55"
            stroke="#94b8ce"
            strokeWidth="1.5"
          />

          {/* Major Road Corridors */}
          {ROAD_ARTERIALS.map((road) => {
            const pts = road.points
              .map(([lat, lng]) => {
                const p = project({ lat, lng });
                return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
              })
              .join(" ");
            return (
              <g key={road.name}>
                <polyline
                  points={pts}
                  fill="none"
                  stroke="#ffffff"
                  strokeOpacity="0.7"
                  strokeWidth={road.major ? 5.5 : 3.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <polyline
                  points={pts}
                  fill="none"
                  stroke={road.major ? "#94a3b8" : "#cbd5e1"}
                  strokeOpacity="0.65"
                  strokeWidth={road.major ? 2.2 : 1.4}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            );
          })}

          {/* Neighbourhood Hub Labels */}
          {KEY_HUBS.map((hub) => {
            const c = AREA_COORDS[hub];
            if (!c) return null;
            const p = project(c);
            if (p.x < -60 || p.x > viewportSize.width + 60 || p.y < -30 || p.y > viewportSize.height + 30) {
              return null;
            }
            const isSelectedHub = selectedArea === hub || userLocation?.area === hub;
            return (
              <g key={hub} transform={`translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`}>
                <circle r={isSelectedHub ? 3.5 : 2.2} fill={isSelectedHub ? "#244d68" : "#64748b"} opacity="0.55" />
                <text
                  y={-7}
                  textAnchor="middle"
                  fill={isSelectedHub ? "#142e43" : "#475569"}
                  fontSize={isSelectedHub ? "11" : "10"}
                  fontWeight={isSelectedHub ? "700" : "600"}
                  style={{
                    paintOrder: "stroke",
                    stroke: "rgba(255,255,255,0.88)",
                    strokeWidth: "3px",
                    strokeLinecap: "round",
                    strokeLinejoin: "round",
                  }}
                >
                  {hub}
                </text>
              </g>
            );
          })}

          {/* Customer Discovery Radius Ring */}
          {customerScreen && radiusPixels > 0 && (
            <g transform={`translate(${customerScreen.x.toFixed(1)}, ${customerScreen.y.toFixed(1)})`}>
              <circle
                r={radiusPixels}
                fill="url(#siesie-radius-fill)"
                stroke="#244d68"
                strokeOpacity="0.32"
                strokeWidth="1.5"
                strokeDasharray="6 6"
              />
            </g>
          )}

          {/* Uber-style Curved Route Line from Customer to Selected Worker */}
          {customerScreen && selectedScreen && (
            <g>
              {(() => {
                const mx = (customerScreen.x + selectedScreen.x) / 2;
                const my = (customerScreen.y + selectedScreen.y) / 2 - 28;
                const d = `M ${customerScreen.x.toFixed(1)} ${customerScreen.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${selectedScreen.x.toFixed(1)} ${selectedScreen.y.toFixed(1)}`;
                return (
                  <>
                    <path d={d} fill="none" stroke="#ffffff" strokeWidth="6" strokeLinecap="round" opacity="0.85" />
                    <path
                      d={d}
                      fill="none"
                      stroke="#142e43"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeDasharray="7 6"
                    />
                  </>
                );
              })()}
            </g>
          )}
        </svg>

        {/* Customer Current Location Pin */}
        {customerScreen &&
          customerScreen.x >= -40 &&
          customerScreen.x <= viewportSize.width + 40 &&
          customerScreen.y >= -40 &&
          customerScreen.y <= viewportSize.height + 40 && (
            <div
              style={{
                left: `${customerScreen.x}px`,
                top: `${customerScreen.y}px`,
              }}
              className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 transition-all duration-300"
              aria-label={`Your location: ${selectedArea || userLocation?.area || "Current location"}`}
            >
              <span className="relative flex size-10 items-center justify-center">
                <span className="absolute size-10 animate-ping rounded-full bg-cobalt-bright/25" />
                <span className="relative flex size-5 items-center justify-center rounded-full border-2 border-white bg-cobalt-bright shadow-md">
                  <span className="size-2 rounded-full bg-white" />
                </span>
              </span>
              <span className="mt-0.5 block whitespace-nowrap rounded-full bg-ink/90 px-2 py-0.5 text-center text-[10px] font-bold text-white shadow-xs">
                You · {selectedArea || userLocation?.area}
              </span>
            </div>
          )}

        {/* Circular Worker Profile Picture Markers */}
        {visibleWorkers.map((item) => {
          const pos = project(item.coords);
          const isSelected = selectedWorker?.w.id === item.w.id;
          // Keep markers rendered if within extended viewport bounds
          if (
            pos.x < -80 ||
            pos.x > viewportSize.width + 80 ||
            pos.y < -80 ||
            pos.y > viewportSize.height + 80
          ) {
            return null;
          }
          return (
            <button
              key={item.w.id}
              type="button"
              data-map-interactive="true"
              data-worker-marker={item.w.id}
              aria-label={`${item.w.name}, ${item.profession.roleLabel} in ${item.w.baseArea}${item.distanceKm !== null ? `, ${formatDistance(item.distanceKm)}` : ""}`}
              aria-pressed={isSelected}
              onClick={(e) => {
                e.stopPropagation();
                handleMarkerClick(item.w.id, item.coords);
              }}
              style={{
                left: `${pos.x}px`,
                top: `${pos.y}px`,
              }}
              className={cn(
                "group absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer transition-all duration-500 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt-bright",
                isSelected ? "z-30 scale-110" : "z-20 hover:z-30 hover:scale-105",
              )}
            >
              <span className="relative flex flex-col items-center">
                {/* Circular Worker Profile Picture */}
                <span
                  className={cn(
                    "relative flex size-12 items-center justify-center rounded-full bg-white p-0.5 shadow-[0_8px_20px_-4px_rgba(20,46,67,0.45)] transition-transform sm:size-13",
                    isSelected
                      ? "ring-3 ring-cobalt-bright"
                      : "ring-2 ring-white group-hover:ring-cobalt-bright/80",
                  )}
                >
                  <img
                    src={item.avatarUrl}
                    alt={item.w.name}
                    className="size-full rounded-full object-cover"
                    loading="eager"
                    decoding="async"
                  />
                  {/* Online & Location Sharing Live Indicator Dot */}
                  <span
                    title="Available now · Live location shared"
                    className="absolute -right-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-full border-2 border-white bg-emerald-600 text-white shadow-xs"
                  >
                    <span className="size-1.5 rounded-full bg-white" />
                  </span>
                </span>

                {/* Pointer Triangle */}
                <span
                  aria-hidden
                  className={cn(
                    "-mt-1 size-2.5 rotate-45 rounded-[2px] shadow-xs",
                    isSelected ? "bg-cobalt-bright" : "bg-white",
                  )}
                />

                {/* Compact Name + Rating + Price Pill */}
                <span
                  className={cn(
                    "mt-0.5 inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-extrabold shadow-sm transition-colors",
                    isSelected
                      ? "bg-ink text-white"
                      : "border border-slate-200/90 bg-white/95 text-ink group-hover:bg-ink group-hover:text-white",
                  )}
                >
                  <span>{firstName(item.w.name)}</span>
                  <span className="text-[10px] font-semibold opacity-80">· {item.profession.roleLabel}</span>
                  {item.stats.rating !== null && (
                    <span className="inline-flex items-center gap-0.5 text-[10px]">
                      <Star className="size-2.5 fill-current" aria-hidden />
                      {item.stats.rating.toFixed(1)}
                    </span>
                  )}
                </span>
              </span>
            </button>
          );
        })}

        {/* Floating Map Zoom & Recenter Controls (Right Side) */}
        <div
          data-map-interactive="true"
          className="absolute top-3.5 right-3.5 z-20 flex flex-col gap-1.5"
        >
          <button
            type="button"
            onClick={handleRecenter}
            aria-label="Center map on my location"
            title="Center map on my location"
            className="press grid size-10 cursor-pointer place-items-center rounded-full border border-slate-200/90 bg-white/95 text-cobalt shadow-md backdrop-blur-md hover:bg-white"
          >
            <LocateFixed className="size-4.5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z + 1))}
            disabled={zoom >= MAX_ZOOM}
            aria-label="Zoom in"
            title="Zoom in"
            className="press grid size-10 cursor-pointer place-items-center rounded-full border border-slate-200/90 bg-white/95 text-ink shadow-md backdrop-blur-md hover:bg-white disabled:opacity-45"
          >
            <Plus className="size-4.5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - 1))}
            disabled={zoom <= MIN_ZOOM}
            aria-label="Zoom out"
            title="Zoom out"
            className="press grid size-10 cursor-pointer place-items-center rounded-full border border-slate-200/90 bg-white/95 text-ink shadow-md backdrop-blur-md hover:bg-white disabled:opacity-45"
          >
            <Minus className="size-4.5" aria-hidden />
          </button>
        </div>

        {/* Floating Worker Quick-Select Pill Strip (Bottom-left when no card is open) */}
        {!selectedWorker && visibleWorkers.length > 0 && (
          <div
            data-map-interactive="true"
            className="absolute inset-x-3 bottom-3 z-20 flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar"
          >
            {visibleWorkers.slice(0, 6).map((item) => (
              <button
                key={item.w.id}
                type="button"
                onClick={() => handleMarkerClick(item.w.id, item.coords)}
                className="press inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-slate-200/90 bg-white/95 py-1 pr-3.5 pl-1.5 text-left text-xs shadow-md backdrop-blur-md hover:border-cobalt-bright"
              >
                <img
                  src={item.avatarUrl}
                  alt=""
                  className="size-8 rounded-full object-cover ring-1 ring-slate-200"
                />
                <span>
                  <strong className="block text-ink">{item.w.name}</strong>
                  <span className="block text-[10px] font-semibold text-ink-soft">
                    {item.profession.roleLabel} · {item.distanceKm !== null ? formatDistance(item.distanceKm) : item.w.baseArea}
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
            className="animate-rise absolute inset-x-3 bottom-3 z-30 mx-auto max-w-xl rounded-[18px] border border-slate-200/95 bg-white/98 p-4 shadow-[0_20px_50px_-15px_rgba(20,46,67,0.45)] backdrop-blur-xl sm:inset-x-4 sm:bottom-4 sm:p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3.5">
                <div className="relative shrink-0">
                  <img
                    src={selectedWorker.avatarUrl}
                    alt={selectedWorker.w.name}
                    className="size-14 rounded-full border-2 border-cobalt-bright/20 object-cover shadow-sm sm:size-16"
                  />
                  <span className="absolute -right-0.5 -bottom-0.5 inline-flex size-4 items-center justify-center rounded-full border-2 border-white bg-emerald-600" />
                </div>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="truncate text-base font-extrabold text-ink sm:text-lg">
                      {selectedWorker.w.name}
                    </h3>
                    <VerifiedBadge status={selectedWorker.w.verification} compact />
                    <span className="inline-flex items-center gap-1 rounded-full bg-celadon-wash px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                      <Radio className="size-3" aria-hidden />
                      Available now
                    </span>
                  </div>

                  <p className="mt-0.5 text-xs font-bold text-cobalt sm:text-sm">
                    {selectedWorker.profession.roleLabel} · {selectedWorker.profession.serviceLabel}
                  </p>

                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-soft">
                    <Stars value={selectedWorker.stats.rating} count={selectedWorker.stats.reviews} />
                    <span className="inline-flex items-center gap-1 font-semibold text-ink-mid">
                      <MapPin className="size-3.5 text-cobalt" aria-hidden />
                      {selectedWorker.w.baseArea}
                      {selectedWorker.distanceKm !== null ? ` · ${formatDistance(selectedWorker.distanceKm)}` : ""}
                    </span>
                    <span className="inline-flex items-center gap-1 font-semibold text-ink-soft">
                      <Clock className="size-3.5 text-emerald-600" aria-hidden />
                      ~{estimatedMinutes} min response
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
                <X className="size-4.5" aria-hidden />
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
                  Schedule: <strong className="font-semibold text-ink-mid">{selectedWorker.w.availability.note || "Available today"}</strong>
                </span>
              </div>
              <span className="inline-flex items-center gap-1 font-bold text-cobalt">
                <ShieldCheck className="size-3.5" aria-hidden />
                Escrow protected
              </span>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => handleRequestService(selectedWorker.w, selectedWorker.profession.serviceId)}
                className="press sheen inline-flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-cobalt-bright px-5 text-xs font-extrabold text-white shadow-[var(--shadow-cobalt)] hover:bg-cobalt sm:text-sm"
              >
                Request service
                <ArrowRight className="size-4" aria-hidden />
              </button>
              <Link
                to={`/workers/${selectedWorker.w.id}`}
                className="press inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-grout-deep bg-white px-4 text-xs font-bold text-ink hover:bg-tile-dim sm:text-sm"
              >
                View profile
              </Link>
            </div>
          </div>
        )}

        {/* Empty state overlay when no workers match the current search */}
        {visibleWorkers.length === 0 && (
          <div
            data-map-interactive="true"
            className="absolute inset-x-4 bottom-4 z-20 mx-auto max-w-md rounded-2xl border border-slate-200 bg-white/95 p-4 text-center shadow-lg backdrop-blur-md"
          >
            <p className="text-sm font-bold text-ink">No available pros on the map for this filter</p>
            <p className="mt-1 text-xs text-ink-soft">
              Try expanding the search radius or clearing the service filter to see all verified professionals nearby.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
