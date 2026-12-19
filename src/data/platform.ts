import { useSyncExternalStore } from "react";
import { BRAND, SERVICES } from "../config";
import { LIVE_BACKEND } from "./runtime";
import { getDb, subscribe } from "./store";
import { requireSupabase } from "./supabase";
import { rpc } from "./supabaseStore";
import type { ServiceId } from "./types";

/*
 * Waitlist mode and live mode. The mode lives in the database (siesie_platform_config) and
 * only an admin can change it (siesie_platform). The browser only reads it, and fails
 * closed: until the mode is known nothing private is drawn, and if it can't be read the
 * site behaves as waitlist. The prototype has no server and is always live.
 */

export type AppMode = "waitlist" | "live";
const PREVIEW = "Siesie is currently in private preview. Join the waitlist for early access.";
export const PRIVATE_PREVIEW_MESSAGE = PREVIEW;

interface ModeState { mode: AppMode | null; notice: string }
let state: ModeState = { mode: LIVE_BACKEND ? null : "live", notice: "" };
const listeners = new Set<() => void>();
const set = (patch: Partial<ModeState>) => { state = { ...state, ...patch }; listeners.forEach((fn) => fn()); };
export const useAppMode = () => useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => state);
const read = (value: unknown): AppMode => (value === "live" ? "live" : "waitlist");

const withTimeout = <T,>(promise: Promise<T>, ms: number) => Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);

/**
 * Asks the server for the mode. The first answer decides: anything but a clear "live",
 * including an error or a timeout, is waitlist. Later failures keep the last real answer,
 * so a dropped connection doesn't throw someone out of a page they could already see.
 */
export async function refreshMode() {
  if (!LIVE_BACKEND) return;
  try { set({ mode: read(await withTimeout(rpc<string>("siesie_mode"), 8000)) }); }
  catch { if (state.mode === null) set({ mode: "waitlist" }); }
}

/** Keeps the mode current in every tab and device: on start, on return to the page, once a minute, and with each snapshot. */
export function startModeSync() {
  if (!LIVE_BACKEND) return () => {};
  void refreshMode();
  const tick = () => { if (document.visibilityState === "visible") void refreshMode(); };
  const timer = setInterval(tick, 60_000);
  window.addEventListener("focus", tick);
  document.addEventListener("visibilitychange", tick);
  // The snapshot carries the mode too, so a signed-in session follows a switch at its next refresh.
  let last = getDb().mode;
  const unsubscribe = subscribe(() => { const next = getDb().mode; if (next && next !== last) { last = next; set({ mode: read(next) }); } });
  return () => { clearInterval(timer); window.removeEventListener("focus", tick); document.removeEventListener("visibilitychange", tick); unsubscribe(); };
}

/** A message to show on the waitlist or team sign-in page (for example after an account was turned away). */
export const setPlatformNotice = (notice: string) => set({ notice });

// ── Joining the waitlist ───────────────────────────────────────────────────

export interface WaitlistEntry {
  name: string; email: string; phone: string; city: "Accra" | "Tema" | "Kumasi" | "Elsewhere"; area: string;
  role: "customer" | "provider"; services: ServiceId[]; otherService?: string; answer: string; experienceYears: string;
  /** The Partner Manager whose link a worker came through (PM-XXXXXX). */
  partnerCode?: string;
}
export interface WaitlistResult { status: "joined" | "already"; saved: boolean; emailed: boolean }

const TRANSIENT = /^(Cannot reach Siesie|Something went wrong on our side|Your session has ended)/;

/** The sign-up, laid out for the support inbox. Never anything secret: no passwords, no tokens. */
async function emailSupport(entry: WaitlistEntry) {
  const role = entry.role === "customer" ? "Customer" : "Worker (artisan)";
  const other = entry.otherService?.trim() || "";
  const serviceLabels = [
    ...entry.services.map((s) => SERVICES[s].label),
    ...(other ? [`Others (${other})`] : []),
  ];
  const response = await fetch(`https://formsubmit.co/ajax/${BRAND.supportEmail}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      _subject: `Siesie waitlist: ${entry.name.trim()} (${entry.role === "customer" ? "customer" : "worker"}, ${entry.city})`,
      _template: "table",
      _captcha: "false",
      _replyto: entry.email.trim(),
      Name: entry.name.trim(),
      Email: entry.email.trim(),
      Phone: entry.phone.trim(),
      Location: [entry.area.trim(), entry.city].filter(Boolean).join(", "),
      "Joining as": role,
      Services: serviceLabels.join(", ") || "Not chosen",
      ...(other ? { "Other service": other } : {}),
      ...(entry.role === "customer"
        ? { "Home job they need most": entry.answer.trim() || "Not given" }
        : { "Years of experience": entry.experienceYears || "Not given", "About their work": entry.answer.trim() || "Not given" }),
      ...(entry.partnerCode ? { "Partner Manager": entry.partnerCode } : {}),
      Source: "siesie.app waitlist",
    }),
  });
  if (!response.ok) return false;
  const body = await response.json().catch(() => null) as { success?: boolean | string } | null;
  return body?.success === true || body?.success === "true";
}

/**
 * Saves the sign-up to the database and emails it to support@siesie.app through FormSubmit.
 * The database is the record and the email a copy: either one landing counts as joined, so a
 * lead is only lost if both fail, and then the person is told to try again.
 */
export async function joinWaitlist(entry: WaitlistEntry, clientId: string): Promise<WaitlistResult> {
  let status: WaitlistResult["status"] = "joined";
  let saved = false;
  let failure: Error | null = null;
  const other = entry.otherService?.trim() || "";
  const combinedAnswer = [other ? `Other service: ${other}` : "", entry.answer.trim()].filter(Boolean).join(" · ").slice(0, 300);
  const dbServices: ServiceId[] =
    entry.role === "provider" && entry.services.length === 0 && other
      ? ["maintenance"]
      : entry.services;
  if (LIVE_BACKEND) {
    try {
      const result = await rpc<{ status: WaitlistResult["status"] }>("siesie_join_waitlist", {
        input: { ...entry, services: dbServices, answer: combinedAnswer, clientId },
      });
      status = result.status; saved = true;
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      // A detail to fix (a phone number, a missing service) goes back to the form, not to the inbox.
      if (!TRANSIENT.test(failure.message)) throw failure;
    }
  } else saved = true;
  // Already on the list: no second email.
  const emailed = status === "joined" && LIVE_BACKEND ? await emailSupport(entry).catch(() => false) : false;
  if (!saved && !emailed) throw new Error("We couldn't add you just now. Check your connection and try again: nothing was lost.");
  return { status, saved, emailed };
}

// ── Application availability (admins) ──────────────────────────────────────

export interface PlatformOverview {
  mode: AppMode; updatedAt: string; updatedBy: string | null;
  team: { id: string; name: string; role: "admin" | "customer" | "worker" }[];
  invites: { email: string; createdAt: string; usedAt: string | null }[];
  audit: { action: string; details: Record<string, unknown>; at: string; actor: string | null }[];
  waitlist: { total: number; customers: number; providers: number; lastWeek: number; services: { service: ServiceId; count: number }[]; places: { place: string; count: number }[] };
}
export interface WaitlistRow {
  id: string; name: string; email: string; phone: string; city: string; area?: string; role: "customer" | "provider";
  services: ServiceId[]; answer?: string; experienceYears?: number; createdAt: string;
}
export const platformOverview = () => rpc<PlatformOverview>("siesie_platform", { action: "overview", input: {} });
export const waitlistRows = (limit = 5000) => rpc<WaitlistRow[]>("siesie_platform", { action: "waitlist", input: { limit } });
export async function setAppMode(mode: AppMode) {
  const result = await rpc<{ mode: AppMode }>("siesie_platform", { action: "set_mode", input: { mode } });
  set({ mode: read(result.mode) });
  return result.mode;
}
export const setEarlyAccess = (userId: string, access: boolean) => rpc("siesie_platform", { action: "set_access", input: { userId, access } });
export async function inviteTeamMember(email: string) {
  await rpc("siesie_platform", { action: "invite", input: { email } });
  if (LIVE_BACKEND) {
    // Flush the queued team_invite email straight away so it doesn't wait for the 5-minute cron job.
    await requireSupabase().functions.invoke("siesie-mail", { body: { action: "flush" } }).catch(() => null);
  }
}
export const removeTeamInvite = (email: string) => rpc("siesie_platform", { action: "uninvite", input: { email } });
