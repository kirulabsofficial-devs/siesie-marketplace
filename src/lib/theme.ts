import { useSyncExternalStore } from "react";

/*
 * Light and dark mode.
 *
 * The site opens in light mode. The visitor can pick dark or "system" (follow the
 * device) in the appearance menu, and that choice is remembered. index.html applies the
 * saved choice before the first paint so the page never flashes the wrong mode; this
 * module keeps <html data-mode> and the browser's theme colour in step afterwards,
 * including when the device switches while the page is open.
 */

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedMode = "light" | "dark";

const KEY = "siesie.mode";
/** Browser chrome colour per mode: the page canvas, so the address bar blends in. */
const CHROME: Record<ResolvedMode, string> = { light: "#faf7f0", dark: "#121512" };

const isMode = (value: unknown): value is ThemeMode => value === "light" || value === "dark" || value === "system";
const media = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

/** Siesie opens in light mode until the visitor picks something else in the appearance menu. */
const DEFAULT_MODE: ThemeMode = "light";

function saved(): ThemeMode {
  try {
    const value = localStorage.getItem(KEY);
    return isMode(value) ? value : DEFAULT_MODE;
  } catch {
    return DEFAULT_MODE;
  }
}

let mode: ThemeMode = typeof window === "undefined" ? DEFAULT_MODE : saved();
let snapshot = { mode, resolved: resolve(mode) };
const listeners = new Set<() => void>();

function resolve(m: ThemeMode): ResolvedMode {
  if (m !== "system") return m;
  return media?.matches ? "dark" : "light";
}

function apply() {
  const resolved = resolve(mode);
  const root = document.documentElement;
  root.dataset.mode = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", CHROME[resolved]);
  if (snapshot.mode !== mode || snapshot.resolved !== resolved) {
    snapshot = { mode, resolved };
    listeners.forEach((l) => l());
  }
}

export function setThemeMode(next: ThemeMode) {
  mode = next;
  try {
    // Stored even for "system": with no saved choice the site opens in light.
    localStorage.setItem(KEY, next);
  } catch {
    /* storage may be disabled: the choice still holds for this visit */
  }
  apply();
}

/** Runs before React renders. Also follows the device while "system" is chosen. */
export function initTheme() {
  apply();
  media?.addEventListener?.("change", () => { if (mode === "system") apply(); });
}

export function useThemeMode(): { mode: ThemeMode; resolved: ResolvedMode } {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => snapshot,
    () => snapshot,
  );
}
