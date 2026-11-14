/// <reference types="google.maps" />
import { useEffect, useSyncExternalStore } from "react";
import { LIVE_BACKEND } from "../data/runtime";
import { supabase } from "../data/supabase";

/*
 * Loads Google Maps once, the first time a map is shown, and never on other pages.
 *
 * Where the key comes from, in order:
 *   1. VITE_GOOGLE_MAPS_API_KEY at build time, if set (handy for local work).
 *   2. The `maps-config` Edge Function, which reads it from Supabase secrets (live build).
 * A Maps browser key is public by design; restrict it in Google Cloud to this site.
 *
 * If there is no key, Google can't be reached, or Google refuses the key, the status
 * becomes "unavailable" and the page draws its own built-in map instead. Nothing breaks.
 */

export interface MapsApi {
  maps: google.maps.MapsLibrary;
  core: google.maps.CoreLibrary;
}
export type MapsStatus = "idle" | "loading" | "ready" | "unavailable";
interface MapsState {
  status: MapsStatus;
  api: MapsApi | null;
  /** Why Google Maps is not in use: "no-key", "unreachable" or "refused". */
  reason: string;
}

declare global {
  interface Window {
    gm_authFailure?: () => void;
    __siesieMapsReady?: () => void;
  }
}

const KEY_CACHE = "siesie.maps.key";
const GOOGLE_KEY = /^AIza[0-9A-Za-z_-]{35}$/;
/** Build-time value that loads Google's watermarked preview without a key. Development only. */
const KEYLESS = "keyless";
const builtKey = ((import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || "").trim();

/*
 * When Google refuses this site's key (billing off, API not enabled, site not allowed), the
 * browser remembers it for a while and goes straight to the built-in map, so visitors don't
 * see Google's error box on every page load. It tries Google again after this long.
 */
const REFUSED = "siesie.maps.refused";
const REFUSED_FOR_MS = 30 * 60 * 1000;
function refusedRecently(): boolean {
  if (builtKey === KEYLESS) return false;
  try { return Date.now() - Number(localStorage.getItem(REFUSED) || 0) < REFUSED_FOR_MS; } catch { return false; }
}

// Test builds and the static prototype have no backend to ask, so they know at once.
let state: MapsState = !builtKey && !(LIVE_BACKEND && supabase)
  ? { status: "unavailable", api: null, reason: "no-key" }
  : refusedRecently()
    ? { status: "unavailable", api: null, reason: "refused" }
    : { status: "idle", api: null, reason: "" };
const listeners = new Set<() => void>();
function set(next: Partial<MapsState>) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn());
}
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

const within = <T,>(work: Promise<T>, ms: number, what: string) =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} took too long.`)), ms))]);

async function findKey(): Promise<string | null> {
  if (builtKey) return builtKey === KEYLESS ? "" : builtKey;
  if (!LIVE_BACKEND || !supabase) return null;
  try {
    const cached = sessionStorage.getItem(KEY_CACHE);
    if (cached && GOOGLE_KEY.test(cached)) return cached;
  } catch { /* storage unavailable: just ask */ }
  const { data, error } = await within(supabase.functions.invoke<{ key?: string }>("maps-config", { method: "GET" }), 8000, "Fetching the map settings");
  if (error || !data?.key || !GOOGLE_KEY.test(data.key)) return null;
  try { sessionStorage.setItem(KEY_CACHE, data.key); } catch { /* fine without the cache */ }
  return data.key;
}

function inject(key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    window.__siesieMapsReady = () => resolve();
    const params = new URLSearchParams({ v: "weekly", loading: "async", callback: "__siesieMapsReady", language: "en", region: "GH" });
    if (key) params.set("key", key);
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?${params}`;
    script.async = true;
    script.onerror = () => reject(new Error("Google Maps could not be downloaded."));
    document.head.append(script);
  });
}

/** Google won't show maps for this key: use the built-in map, and remember that for a while. */
function refuse(detail: string) {
  if (state.reason === "refused") return;
  try { sessionStorage.removeItem(KEY_CACHE); } catch { /* nothing cached */ }
  try { localStorage.setItem(REFUSED, String(Date.now())); } catch { /* still falls back for this page */ }
  console.warn(`Siesie map: ${detail} Check, in Google Cloud: billing is enabled for the key's project, the Maps JavaScript API is enabled, and the key allows this website. Showing the built-in map instead.`);
  set({ status: "unavailable", api: null, reason: "refused" });
}

/** Whether a real key is in use (as opposed to Google's keyless development preview). */
let usingKey = false;

/*
 * Some refusals (billing not enabled, the API not enabled for the project) don't call
 * gm_authFailure: Google draws the map dimmed and puts its own error box over it. This
 * watches a new map for that box for its first half minute and switches to the built-in
 * map if it appears. The text is stable because the script is always loaded in English.
 * The keyless preview always shows the box, so it is left alone there.
 */
const GOOGLE_ERROR = /(can.t|didn.t) load Google Maps correctly/i;
export function watchForRefusal(element: HTMLElement): () => void {
  if (!usingKey) return () => {};
  const started = Date.now();
  const timer = window.setInterval(() => {
    if (element.querySelector(".gm-err-container") || GOOGLE_ERROR.test(element.textContent || "")) {
      window.clearInterval(timer);
      refuse("Google loaded but refused to show the map for this key (its own console error above names the reason).");
    } else if (Date.now() - started > 30_000) window.clearInterval(timer);
  }, 500);
  return () => window.clearInterval(timer);
}

let started = false;
async function load() {
  if (started) return;
  started = true;
  set({ status: "loading" });
  try {
    const key = await findKey();
    if (key === null) { set({ status: "unavailable", reason: "no-key" }); return; }
    usingKey = key !== "";
    // Google calls this when it rejects the key outright (for example, the site isn't allowed).
    window.gm_authFailure = () => refuse("Google refused the Maps key for this site.");
    await within(inject(key), 15_000, "Loading Google Maps");
    const [maps, core] = await within(Promise.all([google.maps.importLibrary("maps"), google.maps.importLibrary("core")]), 15_000, "Loading Google Maps");
    if (state.status === "loading") set({ status: "ready", api: { maps: maps as google.maps.MapsLibrary, core: core as google.maps.CoreLibrary }, reason: "" });
  } catch (error) {
    console.warn("Siesie map: Google Maps is unavailable, showing the built-in map.", error instanceof Error ? error.message : error);
    set({ status: "unavailable", api: null, reason: "unreachable" });
  }
}

/** Starts loading Google Maps on first use and reports how far it has got. */
export function useGoogleMaps(): MapsState {
  const current = useSyncExternalStore(subscribe, () => state);
  useEffect(() => { if (state.status === "idle") void load(); }, []);
  return current;
}

/** Reads one of the site's theme colours, so the map matches whichever theme is active. */
export function themeColor(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/**
 * A calm, low-contrast base map: no shop or transit icons competing with the people on
 * it, soft parks and water, white roads. Used for the default (road) view.
 */
export const MAP_STYLE: google.maps.MapTypeStyle[] = [
  { elementType: "geometry", stylers: [{ color: "#f2f4f1" }] },
  { elementType: "labels.icon", stylers: [{ visibility: "off" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#5d6b66" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#ffffff" }, { weight: 3 }] },
  { featureType: "administrative", elementType: "geometry.stroke", stylers: [{ color: "#cdd6d1" }] },
  { featureType: "administrative.locality", elementType: "labels.text.fill", stylers: [{ color: "#2f3d38" }] },
  { featureType: "administrative.neighborhood", elementType: "labels.text.fill", stylers: [{ color: "#4a5a54" }] },
  { featureType: "landscape.man_made", elementType: "geometry", stylers: [{ color: "#eceeeb" }] },
  { featureType: "poi", stylers: [{ visibility: "off" }] },
  { featureType: "poi.park", stylers: [{ visibility: "on" }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ color: "#d9e9da" }] },
  { featureType: "poi.park", elementType: "labels", stylers: [{ visibility: "off" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#ffffff" }] },
  { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: "#e1e6e2" }] },
  { featureType: "road.highway", elementType: "geometry", stylers: [{ color: "#f7f1df" }] },
  { featureType: "road.highway", elementType: "geometry.stroke", stylers: [{ color: "#e6dcbd" }] },
  { featureType: "road.highway", elementType: "labels.text.fill", stylers: [{ color: "#6a6248" }] },
  { featureType: "road.arterial", elementType: "labels.text.fill", stylers: [{ color: "#6d7b76" }] },
  { featureType: "road.local", elementType: "labels.text.fill", stylers: [{ color: "#8a9691" }] },
  { featureType: "transit", stylers: [{ visibility: "off" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#cde2ea" }] },
  { featureType: "water", elementType: "labels.text.fill", stylers: [{ color: "#6b8f9c" }] },
];
