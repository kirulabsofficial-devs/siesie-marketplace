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

// Test builds and the static prototype have no backend to ask, so they know at once.
let state: MapsState = !builtKey && !(LIVE_BACKEND && supabase)
  ? { status: "unavailable", api: null, reason: "no-key" }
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

let started = false;
async function load() {
  if (started) return;
  started = true;
  set({ status: "loading" });
  try {
    const key = await findKey();
    if (key === null) { set({ status: "unavailable", reason: "no-key" }); return; }
    // Google calls this when it rejects the key (wrong site, API not enabled, no billing).
    // The page then falls back to its own map instead of showing Google's error box.
    window.gm_authFailure = () => {
      try { sessionStorage.removeItem(KEY_CACHE); } catch { /* nothing cached */ }
      console.warn("Siesie map: Google refused the Maps key for this site. Check the key's website restrictions, that the Maps JavaScript API is enabled, and billing. Showing the built-in map instead.");
      set({ status: "unavailable", api: null, reason: "refused" });
    };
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
