import { useSyncExternalStore } from "react";
import { AREAS, SERVICES } from "../config";
import type { ServiceId, Worker } from "../data/types";

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface UserLocation extends GeoPoint {
  area: string;
  source: "gps" | "manual";
  updatedAt: string;
}

export interface GeoState {
  location: UserLocation | null;
  status: "idle" | "locating" | "granted" | "denied" | "unavailable" | "error";
  error: string | null;
}

export const DEFAULT_SERVICE_RADIUS_KM = 15;
export const SERVICE_RADIUS_OPTIONS = [5, 10, 15, 25, 40, 50] as const;
export const DEFAULT_MAP_RADIUS_KM = 2;
export const MAP_RADIUS_OPTIONS = [1, 2, 5, 10, 15, 25, 50] as const;

export const AREA_COORDS: Record<string, GeoPoint> = {
  "Adenta": { lat: 5.7069, lng: -0.1603 },
  "Airport Residential": { lat: 5.6052, lng: -0.1815 },
  "Dansoman": { lat: 5.5432, lng: -0.2647 },
  "East Legon": { lat: 5.6358, lng: -0.1558 },
  "Haatso": { lat: 5.6697, lng: -0.2036 },
  "Kasoa": { lat: 5.5345, lng: -0.4244 },
  "Kumasi – Ahodwo": { lat: 6.6625, lng: -1.6231 },
  "Kumasi – Asokwa": { lat: 6.6714, lng: -1.6019 },
  "Madina": { lat: 5.6784, lng: -0.1669 },
  "Osu": { lat: 5.556, lng: -0.1818 },
  "Spintex": { lat: 5.6311, lng: -0.1039 },
  "Tema Comm. 25": { lat: 5.7219, lng: 0.0258 },
  "Tema Comm. 18": { lat: 5.6542, lng: -0.0564 },
  "Weija": { lat: 5.5622, lng: -0.3331 },
  "West Legon": { lat: 5.6531, lng: -0.2119 },
  "Lapaz": { lat: 5.6094, lng: -0.2494 },
  "North Kaneshie": { lat: 5.5828, lng: -0.2414 },
  "Dome": { lat: 5.6472, lng: -0.2361 },
  "Mile 7": { lat: 5.6353, lng: -0.2547 },
  "Ashaley Botwe": { lat: 5.6797, lng: -0.1333 },
  "Ashaiman": { lat: 5.6942, lng: -0.0322 },
  "Teshie": { lat: 5.5836, lng: -0.1072 },
  "Nungua": { lat: 5.5997, lng: -0.0758 },
  "Tantra Hills": { lat: 5.6481, lng: -0.2583 },
  "East Legon Hills": { lat: 5.6961, lng: -0.1086 },
  "Airport City": { lat: 5.5994, lng: -0.1747 },
  "Achimota": { lat: 5.6228, lng: -0.2261 },
  "Abelemkpe": { lat: 5.6119, lng: -0.2131 },
  "Abeka": { lat: 5.5986, lng: -0.2428 },
  "Abossey Okai": { lat: 5.5578, lng: -0.2364 },
  "Adabraka": { lat: 5.5656, lng: -0.2108 },
  "Agbogba": { lat: 5.6894, lng: -0.1917 },
  "Circle": { lat: 5.5697, lng: -0.2156 },
  "Saint Johns": { lat: 5.6458, lng: -0.2456 },
  "Labone": { lat: 5.5694, lng: -0.1706 },
  "North Ridge": { lat: 5.5719, lng: -0.1969 },
  "Other": { lat: 5.6037, lng: -0.187 },
};

const roundN = (v: number, decimals: number) => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
};

/**
 * Coarsens coordinates to ~1.1 km neighbourhood precision (2 decimal places)
 * so exact live GPS coordinates of workers are never exposed publicly.
 */
export function coarsenCoords(point: GeoPoint): GeoPoint {
  return { lat: roundN(point.lat, 2), lng: roundN(point.lng, 2) };
}

export function isValidCoords(point: unknown): point is GeoPoint {
  if (!point || typeof point !== "object") return false;
  const { lat, lng } = point as Record<string, unknown>;
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

export function areaCoords(area?: string | null): GeoPoint | null {
  if (!area) return null;
  return AREA_COORDS[area] ?? null;
}

/** Great-circle Haversine distance in kilometers, rounded to 0.1 km. */
export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return roundN(R * c, 1);
}

/** Finds the closest Siesie neighbourhood to the given GPS coordinates. */
export function nearestArea(lat: number, lng: number): string {
  const target = { lat, lng };
  let best = "East Legon";
  let bestDist = Infinity;
  for (const area of AREAS) {
    if (area === "Other") continue;
    const coords = AREA_COORDS[area];
    if (!coords) continue;
    const d = haversineKm(target, coords);
    if (d < bestDist) {
      bestDist = d;
      best = area;
    }
  }
  return best;
}

/** Returns all Siesie neighbourhoods whose centre lies within `radiusKm` of `center`. */
export function areasWithinRadius(center: GeoPoint, radiusKm: number): string[] {
  return AREAS.filter((area) => {
    if (area === "Other") return false;
    const coords = AREA_COORDS[area];
    return coords ? haversineKm(center, coords) <= radiusKm : false;
  });
}

export function workerCenterCoords(worker: Pick<Worker, "baseArea" | "serviceCenter">): GeoPoint | null {
  if (isValidCoords(worker.serviceCenter)) return worker.serviceCenter;
  return areaCoords(worker.baseArea);
}

/**
 * Checks whether a worker has enabled location sharing for map discovery.
 * Defaults to true for verified workers unless explicitly disabled.
 */
export function isWorkerLocationShared(
  worker: Pick<Worker, "locationSharing" | "availability">,
): boolean {
  if (worker.locationSharing === false) return false;
  if (worker.availability?.locationSharing === false) return false;
  return true;
}

/**
 * Checks whether a worker is currently available for discovery on the live map.
 */
export function isWorkerAvailableNow(
  worker: Pick<Worker, "verification" | "availableNow" | "availability">,
): boolean {
  if (worker.verification !== "verified") return false;
  if (worker.availableNow === false) return false;
  if (worker.availability?.online === false) return false;
  return (worker.availability?.days?.length ?? 0) > 0;
}

/**
 * Returns the map marker coordinates for a worker, applying a small deterministic
 * neighbourhood offset (and any live movement offset) so multiple workers in the
 * same area remain individually clickable without exposing exact home addresses.
 */
export function workerMapCoords(
  worker: Pick<Worker, "id" | "baseArea" | "serviceCenter" | "availability">,
): GeoPoint | null {
  const base = workerCenterCoords(worker);
  if (!base) return null;
  const hash = [...worker.id].reduce((h, c) => (h * 33 + c.charCodeAt(0)) >>> 0, 19);
  const angle = ((hash % 360) * Math.PI) / 180;
  const ring = 0.0022 + ((hash >> 4) % 5) * 0.0009;
  const liveDLat = worker.availability?.liveOffset?.dLat ?? 0;
  const liveDLng = worker.availability?.liveOffset?.dLng ?? 0;
  return {
    lat: roundN(base.lat + Math.sin(angle) * ring + liveDLat, 4),
    lng: roundN(base.lng + Math.cos(angle) * ring + liveDLng, 4),
  };
}

const PROFESSION_SYNONYMS: Record<string, string[]> = {
  plumber: ["plumber", "plumbing", "pipe", "leak", "water heater", "drain"],
  plumbing: ["plumber", "plumbing", "pipe", "leak", "water heater", "drain"],
  electrician: ["electrician", "electrical", "electri", "socket", "wiring", "rewiring", "meter", "breaker"],
  electrical: ["electrician", "electrical", "electri", "socket", "wiring", "rewiring", "meter"],
  cleaner: ["cleaner", "cleaning", "clean", "deep clean", "housekeeping"],
  cleaning: ["cleaner", "cleaning", "clean", "deep clean", "housekeeping"],
  tiler: ["tiler", "tiling", "tile", "tiles", "porcelain", "grout", "paver", "backsplash", "terrazzo"],
  tiling: ["tiler", "tiling", "tile", "tiles", "porcelain", "grout", "paver", "backsplash", "terrazzo"],
  carpenter: ["carpenter", "carpentry", "wood", "wardrobe", "cabinet", "ceiling"],
  carpentry: ["carpenter", "carpentry", "wood", "wardrobe", "cabinet", "ceiling"],
  handyman: ["handyman", "maintenance", "repair", "repairs", "fix", "fixes"],
  painter: ["painter", "painting", "paint"],
  ac: ["air conditioning", "ac", "hvac", "cooling", "split unit"],
};

/**
 * Matches a worker against an optional service category and free-text search query
 * (supporting profession names like "plumber", "electrician", "cleaner", "tiler", etc.).
 */
export function workerMatchesSearch(
  worker: Pick<Worker, "name" | "bio" | "services" | "baseArea" | "areas">,
  service?: ServiceId | null,
  query?: string | null,
): boolean {
  if (service && !worker.services.includes(service)) {
    return false;
  }
  const cleanQuery = (query ?? "").toLowerCase().trim();
  if (!cleanQuery) return true;

  const words = cleanQuery.split(/\s+/).filter(Boolean);
  const serviceText = worker.services
    .map((s) => {
      const meta = SERVICES[s];
      return meta ? [s, meta.label, meta.worker].join(" ") : s;
    })
    .join(" ");

  const searchable = [worker.name, worker.bio, worker.baseArea, ...worker.areas, serviceText]
    .join(" ")
    .toLowerCase();

  return words.every((word) => {
    if (searchable.includes(word)) return true;
    const stemmed = word.endsWith("s") && word.length > 4 ? word.slice(0, -1) : word;
    if (searchable.includes(stemmed)) return true;
    const synonyms = PROFESSION_SYNONYMS[word] ?? PROFESSION_SYNONYMS[stemmed];
    if (synonyms && synonyms.some((syn) => searchable.includes(syn))) return true;
    return false;
  });
}

/**
 * Calculates distance in km between a customer/job location and a worker's service centre.
 */
export function workerDistanceKm(
  worker: Pick<Worker, "baseArea" | "areas" | "serviceCenter">,
  target: GeoPoint | string | null | undefined,
): number | null {
  if (!target) return null;
  const targetPoint = typeof target === "string" ? areaCoords(target) : isValidCoords(target) ? target : null;
  if (!targetPoint) return null;
  const center = workerCenterCoords(worker);
  if (center) return haversineKm(center, targetPoint);
  let min = Infinity;
  for (const a of worker.areas) {
    const c = areaCoords(a);
    if (c) min = Math.min(min, haversineKm(c, targetPoint));
  }
  return Number.isFinite(min) ? min : null;
}

/**
 * Checks whether a worker serves the given area or geographic coordinates,
 * respecting both their listed areas and their operating radius (`serviceRadiusKm`).
 */
export function workerCoversLocation(
  worker: Pick<Worker, "baseArea" | "areas" | "serviceCenter" | "serviceRadiusKm">,
  area?: string | null,
  coords?: GeoPoint | null,
): boolean {
  if (!area && !coords) return true;
  if (area && worker.areas.includes(area)) return true;
  const target = isValidCoords(coords) ? coords : area ? areaCoords(area) : null;
  const center = workerCenterCoords(worker);
  if (target && center) {
    const radius = worker.serviceRadiusKm ?? DEFAULT_SERVICE_RADIUS_KM;
    if (haversineKm(center, target) <= radius) return true;
  }
  return false;
}

/** Returns all areas a worker can accept bookings in (listed areas + areas within operating radius). */
export function workerBookableAreas(worker: Pick<Worker, "baseArea" | "areas" | "serviceCenter" | "serviceRadiusKm">): string[] {
  const set = new Set<string>(worker.areas);
  const center = workerCenterCoords(worker);
  const radius = worker.serviceRadiusKm ?? DEFAULT_SERVICE_RADIUS_KM;
  if (center && radius > 0) {
    for (const a of areasWithinRadius(center, radius)) set.add(a);
  }
  return AREAS.filter((a) => set.has(a));
}

export function formatDistance(km: number | null | undefined): string {
  if (km === null || km === undefined || !Number.isFinite(km)) return "";
  if (km < 0.5) return "< 0.5 km away";
  return `${km.toFixed(1).replace(/\.0$/, "")} km away`;
}

export function mapsUrl(point: GeoPoint, label?: string): string {
  const query = label ? `${point.lat},${point.lng}` : `${point.lat},${point.lng}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

// ── Reactive Client Geolocation Store ──────────────────────────────────────

const STORAGE_KEY = "siesie.geo.v1";

function loadSavedLocation(): UserLocation | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserLocation;
    if (isValidCoords(parsed) && typeof parsed.area === "string" && AREAS.includes(parsed.area)) {
      return parsed;
    }
  } catch {
    /* ignore storage issues */
  }
  return null;
}

let state: GeoState = {
  location: loadSavedLocation(),
  status: loadSavedLocation()?.source === "gps" ? "granted" : "idle",
  error: null,
};

const listeners = new Set<() => void>();
function emit(next: Partial<GeoState>) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn());
}

function saveLocation(loc: UserLocation | null) {
  if (typeof window === "undefined") return;
  try {
    if (loc) localStorage.setItem(STORAGE_KEY, JSON.stringify(loc));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore storage issues */
  }
}

export function getGeoState(): GeoState {
  return state;
}

export function subscribeGeo(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useGeoState(): GeoState {
  return useSyncExternalStore(subscribeGeo, getGeoState);
}

export function setManualLocation(area: string): UserLocation | null {
  if (!area || !AREA_COORDS[area]) {
    clearLocation();
    return null;
  }
  const coords = AREA_COORDS[area];
  const loc: UserLocation = {
    lat: coords.lat,
    lng: coords.lng,
    area,
    source: "manual",
    updatedAt: new Date().toISOString(),
  };
  saveLocation(loc);
  emit({ location: loc, status: "idle", error: null });
  return loc;
}

export function clearLocation() {
  saveLocation(null);
  emit({ location: null, status: "idle", error: null });
}

/**
 * Requests a single GPS position reading from the browser (never continuous background tracking).
 */
export function detectLocation(options?: { silent?: boolean }): Promise<UserLocation | null> {
  if (typeof navigator === "undefined" || !("geolocation" in navigator) || !navigator.geolocation) {
    if (!options?.silent) {
      emit({
        status: "unavailable",
        error: "Location services are not available on this device. Choose your area from the list instead.",
      });
    }
    return Promise.resolve(null);
  }

  emit({ status: "locating", error: null });

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = roundN(pos.coords.latitude, 4);
        const lng = roundN(pos.coords.longitude, 4);
        const area = nearestArea(lat, lng);
        const loc: UserLocation = {
          lat,
          lng,
          area,
          source: "gps",
          updatedAt: new Date().toISOString(),
        };
        saveLocation(loc);
        emit({ location: loc, status: "granted", error: null });
        resolve(loc);
      },
      (err) => {
        if (options?.silent) {
          emit({ status: state.location ? state.status : "idle", error: null });
          resolve(null);
          return;
        }
        const code = err?.code;
        if (code === 1) {
          emit({
            status: "denied",
            error: "Location access was denied. Allow location access in your browser or choose your area manually.",
          });
        } else if (code === 2) {
          emit({
            status: "unavailable",
            error: "Your current location could not be determined. Choose your area manually.",
          });
        } else {
          emit({
            status: "error",
            error: "Location request timed out. Try again or choose your area manually.",
          });
        }
        resolve(null);
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300_000 },
    );
  });
}

// Automatically detect once when permission has already been granted by the user.
if (typeof window !== "undefined" && typeof navigator !== "undefined" && "permissions" in navigator && navigator.permissions?.query) {
  navigator.permissions
    .query({ name: "geolocation" as PermissionName })
    .then((perm) => {
      if (perm.state === "granted" && !state.location) {
        void detectLocation({ silent: true });
      }
      perm.onchange = () => {
        if (perm.state === "granted" && !state.location) {
          void detectLocation({ silent: true });
        } else if (perm.state === "denied" && state.location?.source === "gps") {
          emit({ status: "denied" });
        }
      };
    })
    .catch(() => {
      /* permissions API not supported */
    });
}

/**
 * Subscribes to battery-efficient live GPS updates while the map is mounted and visible.
 * Ignores jitter (< 50 m) and throttles updates to at most once every 20 seconds.
 */
export function watchLiveLocation(onLocation?: (loc: UserLocation) => void): () => void {
  if (typeof window === "undefined" || typeof navigator === "undefined" || !("geolocation" in navigator) || !navigator.geolocation) {
    return () => { };
  }

  let watchId: number | null = null;
  let lastEmitMs = 0;
  let stopped = false;

  const startWatch = () => {
    if (stopped || watchId !== null || document.visibilityState === "hidden") return;
    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          const nowMs = Date.now();
          if (nowMs - lastEmitMs < 20_000) return;
          const lat = roundN(pos.coords.latitude, 4);
          const lng = roundN(pos.coords.longitude, 4);
          const current = state.location;
          if (current && current.source === "gps" && haversineKm(current, { lat, lng }) < 0.05) {
            return;
          }
          lastEmitMs = nowMs;
          const area = nearestArea(lat, lng);
          const loc: UserLocation = {
            lat,
            lng,
            area,
            source: "gps",
            updatedAt: new Date(nowMs).toISOString(),
          };
          saveLocation(loc);
          emit({ location: loc, status: "granted", error: null });
          onLocation?.(loc);
        },
        () => {
          /* silent watch fallback */
        },
        { enableHighAccuracy: false, maximumAge: 60_000, timeout: 15_000 },
      );
    } catch {
      /* ignore watch errors */
    }
  };

  const stopWatch = () => {
    if (watchId !== null && navigator.geolocation) {
      try {
        navigator.geolocation.clearWatch(watchId);
      } catch {
        /* ignore */
      }
      watchId = null;
    }
  };

  const handleVisibility = () => {
    if (document.visibilityState === "hidden") {
      stopWatch();
    } else if (state.status === "granted") {
      startWatch();
    }
  };

  if (state.status === "granted") {
    startWatch();
  } else if ("permissions" in navigator && navigator.permissions?.query) {
    navigator.permissions
      .query({ name: "geolocation" as PermissionName })
      .then((perm) => {
        if (!stopped && perm.state === "granted") startWatch();
      })
      .catch(() => { });
  }

  document.addEventListener("visibilitychange", handleVisibility);
  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", handleVisibility);
    stopWatch();
  };
}
