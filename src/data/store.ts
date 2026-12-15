/**
 * Client-side stand-in for the backend. Every exported action maps to one API call the
 * real backend must provide (see README, "API contract"). State lives in localStorage so
 * the demo survives reloads; the escrow rules below are the ones the server must enforce.
 */
import { useSyncExternalStore } from "react";
import type {
  CredentialKind,
  Customer,
  Db,
  DisputeReason,
  EscrowState,
  IdentityDocKind,
  Job,
  JobEvent,
  Notice,
  Payment,
  Photo,
  ProCredential,
  RecurringSchedule,
  ReviewTag,
  Role,
  ServiceId,
  Settings,
  Worker,
  Session,
} from "./types";
import { api } from "./api";
import { createSeed, DB_VERSION } from "./seed";
import { commissionOn, money, reference, round2, uid } from "../lib/format";
import { AREAS, DISPUTE_REASONS, SERVICES } from "../config";
import {
  clearPendingWorkerReferral,
  normalizeWorkerReferralCode,
  WORKER_REFERRAL_TARGET,
  workerReferralCode,
} from "../lib/workerReferrals";
import {
  areaCoords,
  coarsenCoords,
  DEFAULT_MAP_RADIUS_KM,
  haversineKm,
  isValidCoords,
  isWorkerAvailableNow,
  isWorkerLocationShared,
  workerCoversLocation,
  workerMapCoords,
} from "../lib/geo";
import { normalizeAltDocumentNumber, normalizeDocNumber, normalizeGhanaCard, normalizePayoutKey, normalizePhone, validateAccount, validateWorkerProfile } from "../lib/validation";
import { identityDocLabel, verificationTierOf } from "../lib/verification";
import { rankWorkers, readQuery } from "../lib/serviceSearch";
import { LIVE_BACKEND } from "./runtime";
import { checkLiveSignup, emptyLiveDb, liveSnapshot, liveAction, clearLiveImages, removeImage, rpc, storagePath, uploadImage } from "./supabaseStore";
import { requireSupabase } from "./supabase";
import { recordLivePayout, resolveLiveDispute, retryLivePayout, triggerLivePayouts } from "../payments/paystack";
import { analyzeWithRules, cedis, intentWithRules, nextTurn, openingMessages, paymentsSummary, replyTo, startReport, validateAnswer, writtenPart, type Answer as AssistantAnswer, type AssistantLine, type FeedbackContext, type FeedbackState, type Inbox } from "../../supabase/functions/_shared/assistant";
import type { AssistantMessage, Cadence, Feedback, SupportCase } from "./types";

const KEY = "siesie.db";

function load(): Db {
  if (LIVE_BACKEND) return emptyLiveDb();
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Db;
      if (parsed.version === DB_VERSION) return parsed;
    }
  } catch {
    /* storage blocked or corrupt: fall through to a fresh seed */
  }
  return createSeed();
}

let db: Db = load();
// Never trust an account saved by an older browser-only prototype.
db.session = null;
// Preserve existing prototype data while pinning fees on previously agreed quotes.
db.jobs.forEach((job) => {
  if (job.quote && job.quote.commissionPct === undefined) job.quote.commissionPct = db.settings.commissionPct;
});
// Ensure cached workers have neighbourhood coordinates and availability flags for map discovery.
const seedById = Object.fromEntries(createSeed().workers.map((sw) => [sw.id, sw]));
// Demo pros added to the seed after a browser saved its demo data join it (prototype only).
if (!LIVE_BACKEND) for (const sw of Object.values(seedById)) if (!db.workers.some((w) => w.id === sw.id)) db.workers.push(sw);
db.workers.forEach((w) => {
  const sw = seedById[w.id];
  if (sw) {
    if (!w.serviceCenter && sw.serviceCenter) w.serviceCenter = sw.serviceCenter;
    for (const s of sw.services) {
      if (!w.services.includes(s)) w.services.push(s);
    }
  }
  if (!w.serviceCenter && w.baseArea) {
    const c = areaCoords(w.baseArea);
    if (c) w.serviceCenter = coarsenCoords(c);
  }
  if (w.availableNow === undefined) w.availableNow = w.availability?.online ?? true;
  if (w.locationSharing === undefined) w.locationSharing = w.availability?.locationSharing ?? true;
});
const listeners = new Set<() => void>();

function persist() {
  if (LIVE_BACKEND) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...db, session: null }));
  } catch {
    /* quota or private mode: state still lives in memory */
  }
}

function commit(mutator: (draft: Db) => void) {
  if (LIVE_BACKEND) throw new Error("This change must be saved to your account online.");
  const draft = structuredClone(db);
  mutator(draft);
  db = draft;
  persist();
  listeners.forEach((l) => l());
}

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function getDb() {
  return db;
}

/** Subscribes to the whole db (a new object per commit) and derives in render. */
export function useDb<T>(select: (d: Db) => T): T {
  return select(useSyncExternalStore(subscribe, getDb));
}

export function resetDemo() {
  if (LIVE_BACKEND) throw new Error("Demo resets are unavailable for live accounts.");
  try { localStorage.removeItem("siesie.chat.v1"); } catch { /* storage may be disabled */ }
  window.dispatchEvent(new Event("siesie:reset-chat"));
  const session = db.session;
  const currentCustomer = db.customers.find((c) => c.id === session?.userId);
  const currentWorker = db.workers.find((w) => w.id === session?.userId);
  db = { ...createSeed(), session };
  if (currentCustomer && !db.customers.some((c) => c.id === currentCustomer.id)) db.customers.push(currentCustomer);
  if (currentWorker && !db.workers.some((w) => w.id === currentWorker.id)) db.workers.push(currentWorker);
  persist();
  listeners.forEach((l) => l());
}

// ── Lookups ────────────────────────────────────────────────────────────────

export const findWorker = (d: Db, id: string) => d.workers.find((w) => w.id === id);
export const findCustomer = (d: Db, id: string) => d.customers.find((c) => c.id === id);
export const findJob = (d: Db, id: string) => d.jobs.find((j) => j.id === id);

export function escrowState(job: Job): EscrowState {
  switch (job.status) {
    case "requested":
    case "quoted":
    case "declined":
    case "cancelled":
      return "unpaid";
    case "in_progress":
    case "completed":
    case "confirmed":
      return "held";
    case "disputed":
      return "disputed";
    case "closed": {
      const r = job.dispute?.resolution;
      if (r?.outcome === "refund") return "refunded";
      if (r?.outcome === "split") return "split";
      return "released";
    }
  }
}

export interface WorkerStats {
  rating: number | null;
  reviews: number;
  jobsDone: number;
}

export function workerStats(d: Db, workerId: string): WorkerStats {
  if (LIVE_BACKEND) {
    const worker = findWorker(d, workerId);
    return { rating: worker?.rating ?? null, reviews: worker?.reviewCount ?? 0, jobsDone: worker?.jobsDone ?? 0 };
  }
  const done = d.jobs.filter((j) => j.workerId === workerId && (j.status === "closed" || j.status === "confirmed") && escrowState(j) !== "refunded");
  const rated = done.filter((j) => j.customerReview);
  const rating = rated.length ? rated.reduce((s, j) => s + j.customerReview!.rating, 0) / rated.length : null;
  return { rating: rating === null ? null : Math.round(rating * 10) / 10, reviews: rated.length, jobsDone: done.length };
}

/**
 * Median minutes from a request reaching a pro to their first reply (accept or decline), over the
 * last 90 days. Live mode reads the server's figure; the prototype works it out from local jobs.
 */
export function workerReplyStats(d: Db, workerId: string): { medianMins: number; count: number } | undefined {
  if (LIVE_BACKEND) return findWorker(d, workerId)?.replyStats;
  const since = Date.now() - 90 * 86400_000;
  const mins: number[] = [];
  for (const j of d.jobs) {
    if (j.workerId !== workerId) continue;
    const from = Date.parse(j.assignedAt ?? j.createdAt);
    if (!(from >= since)) continue;
    const reply = j.events.find((e) => e.by === "worker" && Date.parse(e.at) >= from);
    if (reply) mins.push(Math.max(0, (Date.parse(reply.at) - from) / 60_000));
  }
  if (!mins.length) return undefined;
  mins.sort((a, b) => a - b);
  const mid = mins.length / 2;
  const median = mins.length % 2 ? mins[Math.floor(mid)] : (mins[mid - 1] + mins[mid]) / 2;
  return { medianMins: Math.round(median), count: mins.length };
}

/** Minutes a requested pro has to reply before the request moves on, and the most hand-offs per request. */
export const AUTO_ROUTE_AFTER_MINS = 30;
export const MAX_AUTO_ROUTES = 2;

/**
 * Verified pros who could take over a waiting request: same service, cover the job's area,
 * available right now, and not the current or any earlier pro. Fastest repliers first, then rating.
 */
export function backupCandidates(d: Db, job: Job, at: Date = new Date()): Worker[] {
  const tried = new Set([job.workerId, ...(job.triedWorkerIds ?? [])]);
  const speed = (w: Worker) => workerReplyStats(d, w.id)?.medianMins ?? Infinity;
  return d.workers
    .filter((w) => !tried.has(w.id) && w.services.includes(job.service) && isWorkerAvailableNow(w, at) && workerCoversLocation(w, job.area, job.location))
    .sort((a, b) => speed(a) - speed(b) || (workerStats(d, b.id).rating ?? 0) - (workerStats(d, a.id).rating ?? 0) || workerStats(d, b.id).jobsDone - workerStats(d, a.id).jobsDone || a.id.localeCompare(b.id));
}

/** Moves a waiting request to another pro; the previous pro is never offered it again. */
function handOff(job: Job, next: Worker) {
  job.triedWorkerIds = [...new Set([...(job.triedWorkerIds ?? []), job.workerId])];
  job.workerId = next.id;
  job.assignedAt = now();
}

export interface NearbyWorkerQuery {
  center: { lat: number; lng: number } | null;
  radiusKm?: number;
  service?: ServiceId | null;
  query?: string | null;
}

export interface NearbyWorkerResult {
  w: Worker;
  stats: WorkerStats;
  coords: { lat: number; lng: number };
  distanceKm: number;
  availableToday: boolean;
  /** The trade this pro was found for ("leaking pipes" → plumbing), when the search named one. */
  fit: ServiceId | null;
}

/**
 * Authoritative database/store query for the Nearby Professionals Map.
 * Filters verified workers by live availability, location sharing, service/profession match,
 * and strictly enforces the geographical radius (default 2 km) using exact latitude/longitude Haversine distance.
 */
export function queryNearbyWorkers(d: Db, input: NearbyWorkerQuery): NearbyWorkerResult[] {
  if (!input.center || !isValidCoords(input.center)) return [];
  const radiusKm =
    typeof input.radiusKm === "number" && Number.isFinite(input.radiusKm) && input.radiusKm > 0
      ? input.radiusKm
      : DEFAULT_MAP_RADIUS_KM;
  const todayDay = new Date().getDay();
  const results: NearbyWorkerResult[] = [];
  // The same reading of the words as Explore: only pros in the matched trade, or the chosen one.
  const matches = new Map(rankWorkers(d.workers, readQuery(input.query ?? ""), input.service ?? null).map((r) => [r.worker.id, r]));

  for (const w of d.workers) {
    if (!isWorkerAvailableNow(w)) continue;
    if (!isWorkerLocationShared(w)) continue;
    const match = matches.get(w.id);
    if (!match) continue;
    const coords = workerMapCoords(w);
    if (!coords) continue;
    const distanceKm = haversineKm(input.center, coords);
    if (distanceKm > radiusKm) continue;
    results.push({
      w,
      stats: workerStats(d, w.id),
      coords,
      distanceKm,
      availableToday: w.availability.days.includes(todayDay),
      fit: match.service,
    });
  }

  results.sort(
    (a, b) =>
      a.distanceKm - b.distanceKm ||
      (b.stats.rating ?? 0) - (a.stats.rating ?? 0) ||
      b.stats.reviews - a.stats.reviews,
  );
  return results;
}

export function useNearbyWorkers(input: NearbyWorkerQuery): NearbyWorkerResult[] {
  return useDb((d) => queryNearbyWorkers(d, input));
}

export function currentUserName(d: Db) {
  const s = d.session;
  if (!s) return null;
  if (s.role === "customer") return findCustomer(d, s.userId)?.name ?? null;
  if (s.role === "worker") return findWorker(d, s.userId)?.name ?? null;
  return d.admins.find((a) => a.id === s.userId)?.name ?? null;
}

// ── Internal helpers ───────────────────────────────────────────────────────

function now() {
  return new Date().toISOString();
}

function mustJob(d: Db, id: string) {
  const j = findJob(d, id);
  if (!j) throw new ActionError(`Job ${id} doesn't exist.`);
  return j;
}

export class ActionError extends Error { }

function requireActor(d: Db, role: Role, userId?: string) {
  if (d.session?.role !== role || (userId && d.session.userId !== userId)) {
    throw new ActionError("Log in to the account responsible for this action.");
  }
}

function jobActor(d: Db, job: Job, role: "customer" | "worker") {
  requireActor(d, role, role === "customer" ? job.customerId : job.workerId);
}

function requirePrice(amount: number) {
  if (!Number.isFinite(amount) || amount < 0.01 || amount > 1_000_000) {
    throw new ActionError("Enter a price between GH₵ 0.01 and GH₵ 1,000,000.");
  }
}

export function jobCommissionPct(d: Db, job: Job) {
  return job.quote?.commissionPct ?? d.settings.commissionPct;
}

function guard(job: Job, allowed: Job["status"][], action: string) {
  if (!allowed.includes(job.status)) {
    throw new ActionError(`Can't ${action}: this job is ${job.status.replace("_", " ")}.`);
  }
}

function log(job: Job, by: JobEvent["by"], text: string) {
  job.events.push({ at: now(), by, text });
}

function notify(d: Db, to: string, text: string, jobId?: string) {
  const n: Notice = { id: uid("n"), to, text, jobId, at: now(), read: false };
  d.notices.unshift(n);
}

function payoutDestination(w: Worker) {
  const p = w.payout;
  return p.type === "momo" ? `MoMo ${p.number}` : `${p.bank} ••${p.number.slice(-4)}`;
}

function queuePayout(d: Db, job: Job, gross: number) {
  const { commission, net } = commissionOn(gross, jobCommissionPct(d, job));
  const w = findWorker(d, job.workerId)!;
  job.payout = {
    reference: reference("TRF"),
    gross,
    commission,
    net,
    destination: payoutDestination(w),
    status: "queued",
    queuedAt: now(),
  };
}

/**
 * Jobs whose inspection window has passed without a dispute are treated as confirmed.
 * On the server this is a scheduled job; here it runs on load and once a minute.
 */
export function sweepExpiredWindows() {
  if (LIVE_BACKEND) return;
  const t = Date.now();
  const due = db.jobs.filter((j) => j.status === "completed" && j.confirmBy && new Date(j.confirmBy).getTime() <= t);
  if (!due.length) return;
  commit((d) => {
    for (const id of due.map((j) => j.id)) {
      const job = mustJob(d, id);
      job.status = "confirmed";
      job.confirmedAt = job.confirmBy;
      job.autoConfirmed = true;
      queuePayout(d, job, job.payment!.amount);
      log(job, "system", "Inspection deadline passed with no dispute. Payout queued");
      notify(d, job.workerId, `The inspection window on “${job.title}” closed with no dispute. Your payout is queued.`, job.id);
      feedbackOnJobStatus(d, job);
    }
  });
}

/**
 * Requests with backup matching on that the pro hasn't answered in 30 minutes go to the next
 * available verified pro, at most twice. On the server this is the siesie-request-routing cron
 * job; here it runs on load and once a minute.
 */
export function sweepUnansweredRequests() {
  if (LIVE_BACKEND) return;
  const cutoff = Date.now() - AUTO_ROUTE_AFTER_MINS * 60_000;
  const due = db.jobs.filter(
    (j) => j.status === "requested" && j.autoBackupMatch && !j.routingDone && (j.autoRoutes ?? 0) < MAX_AUTO_ROUTES && Date.parse(j.assignedAt ?? j.createdAt) <= cutoff,
  );
  if (!due.length) return;
  commit((d) => {
    for (const id of due.map((j) => j.id)) {
      const job = mustJob(d, id);
      const waited = findWorker(d, job.workerId);
      const waitedName = waited?.name.split(" ")[0] ?? "Your pro";
      const next = backupCandidates(d, job)[0];
      if (!next) {
        job.routingDone = true;
        log(job, "system", `No other available pro to pass the request to. Still waiting on ${waitedName}`);
        notify(d, job.customerId, `${waitedName} hasn't replied to “${job.title}” yet and no other pro is available right now. We'll keep it with ${waitedName}.`, job.id);
        continue;
      }
      handOff(job, next);
      job.autoRoutes = (job.autoRoutes ?? 0) + 1;
      const nextName = next.name.split(" ")[0];
      log(job, "system", `No reply from ${waitedName} in ${AUTO_ROUTE_AFTER_MINS} mins. Sent to ${nextName}`);
      notify(d, next.id, `New booking request: “${job.title}” in ${job.area}. The first pro didn't reply in time, so it's yours to quote.`, job.id);
      notify(d, job.customerId, `${waitedName} didn't reply within ${AUTO_ROUTE_AFTER_MINS} mins, so we sent “${job.title}” to ${nextName}.`, job.id);
      if (waited) notify(d, waited.id, `“${job.title}” went to another pro after ${AUTO_ROUTE_AFTER_MINS} mins without a reply.`, job.id);
    }
  });
}

// ── Session ────────────────────────────────────────────────────────────────

interface SessionResponse {
  session: Session | null;
  user: { id: string; role: Role; name: string; phone: string; area: string; services: ServiceId[]; joinedAt: string } | null;
  testMode: boolean;
}
interface DirectoryUser {
  id: string;
  role: Role;
  name: string;
  phone: string;
  area: string;
  services: ServiceId[];
  verified: boolean;
  joinedAt: string;
}
let sessionState = { ready: false, pending: false, testMode: !LIVE_BACKEND, error: "" };
const sessionListeners = new Set<() => void>();
const sessionSubscribe = (fn: () => void) => { sessionListeners.add(fn); return () => { sessionListeners.delete(fn); }; };
function setSessionState(next: Partial<typeof sessionState>) { sessionState = { ...sessionState, ...next }; sessionListeners.forEach((fn) => fn()); }
export const useSessionState = () => useSyncExternalStore(sessionSubscribe, () => sessionState);
let sessionGeneration = 0;
let liveRefresh: { generation: number; promise: Promise<void> } | null = null;
function applySession(result: SessionResponse, directoryUsers?: DirectoryUser[]) {
  const changed = db.session?.userId !== result.session?.userId;
  commit((d) => {
    const u = result.user;
    if (u?.role === "customer" && !d.customers.some((c) => c.id === u.id)) d.customers.push({ id: u.id, name: u.name, phone: u.phone, area: u.area, joinedAt: u.joinedAt });
    if (u?.role === "worker" && !d.workers.some((w) => w.id === u.id)) d.workers.push({
      id: u.id, name: u.name, phone: u.phone, baseArea: u.area, areas: [u.area], services: u.services,
      bio: "", pricing: { mode: "quote", from: 100, to: 500, unit: "per job" }, availability: { days: [], note: "" },
      verification: "pending", payout: { type: "momo", network: "mtn", number: u.phone, name: u.name }, portfolio: [], joinedAt: u.joinedAt, yearsExperience: 0,
    });
    if (directoryUsers) {
      for (const item of directoryUsers) {
        if (item.role === "customer" && !d.customers.some((c) => c.id === item.id)) {
          d.customers.push({ id: item.id, name: item.name, phone: item.phone, area: item.area, joinedAt: item.joinedAt });
        } else if (item.role === "worker" && !d.workers.some((w) => w.id === item.id)) {
          d.workers.push({
            id: item.id, name: item.name, phone: item.phone, baseArea: item.area, areas: item.area ? [item.area] : [], services: item.services,
            bio: "", pricing: { mode: "quote", from: 100, to: 500, unit: "per job" }, availability: { days: [], note: "" },
            verification: item.verified ? "verified" : "not_submitted",
            payout: { type: "momo", network: "mtn", number: item.phone, name: item.name }, portfolio: [], joinedAt: item.joinedAt, yearsExperience: 0,
          });
        }
      }
    }
    d.session = result.session;
  });
  setSessionState({ ready: true, testMode: result.testMode, error: "" });
  if (changed) window.dispatchEvent(new Event("siesie:account-changed"));
}
async function loadDirectoryIfAdmin(result: SessionResponse): Promise<DirectoryUser[] | undefined> {
  if (result.session?.role !== "admin") return undefined;
  try {
    const list = await api<{ users: DirectoryUser[] }>("/test/users");
    return list.users;
  } catch {
    return undefined;
  }
}
export async function refreshSession() {
  if (sessionState.pending) return;
  const generation = sessionGeneration;
  if (LIVE_BACKEND) {
    if (liveRefresh?.generation === generation) return liveRefresh.promise;
    const promise = (async () => {
      try {
        const next = await liveSnapshot();
        if (generation !== sessionGeneration) return;
        const changed = db.session?.userId !== next.session?.userId;
        db = next;
        listeners.forEach((fn) => fn());
        setSessionState({ ready: true, testMode: false, error: "" });
        if (changed) window.dispatchEvent(new Event("siesie:account-changed"));
      } catch (error) {
        if (generation !== sessionGeneration) return;
        setSessionState({ ready: true, error: (error as Error).message });
      }
    })();
    liveRefresh = { generation, promise };
    try { await promise; } finally { if (liveRefresh?.promise === promise) liveRefresh = null; }
    return;
  }
  try {
    const result = await api<SessionResponse>("/session");
    const directoryUsers = await loadDirectoryIfAdmin(result);
    if (generation === sessionGeneration) applySession(result, directoryUsers);
  }
  catch (error) { if (generation === sessionGeneration) setSessionState({ ready: true, error: (error as Error).message }); }
}
async function sessionAction(path: string, input: unknown) {
  if (sessionState.pending) throw new ActionError("Please wait for the account change to finish.");
  sessionGeneration++;
  setSessionState({ pending: true, error: "" });
  try {
    const result = await api<SessionResponse>(path, input);
    const directoryUsers = await loadDirectoryIfAdmin(result);
    applySession(result, directoryUsers);
    return result;
  } finally { setSessionState({ pending: false }); }
}
export async function signIn(role: Role, userId: string) {
  if (LIVE_BACKEND) throw new Error("Log in with your own account.");
  await sessionAction("/test/session", { role, userId });
}
export async function signInWithCode(phone: string, code: string) {
  if (LIVE_BACKEND) throw new Error("Use the secure account login.");
  if (sessionState.pending) throw new ActionError("Please wait for the account change to finish.");
  sessionGeneration++;
  setSessionState({ pending: true });
  try {
    const result = await api<SessionResponse & { needsRegistration?: boolean }>("/test/login", { phone, code });
    if (!result.needsRegistration) applySession(result);
    return result.needsRegistration ? null : result.session;
  } finally { setSessionState({ pending: false }); }
}
export async function signOut() {
  if (sessionState.pending) return;
  sessionGeneration++;
  setSessionState({ pending: true });
  try {
    if (LIVE_BACKEND) {
      const { error } = await requireSupabase().auth.signOut();
      if (error) throw error;
      clearLiveState();
      setSessionState({ ready: true });
      window.dispatchEvent(new Event("siesie:logout"));
      return;
    }
    await api("/session/logout", {});
    window.dispatchEvent(new Event("siesie:logout"));
    applySession({ session: null, user: null, testMode: sessionState.testMode });
  } catch (error) { window.dispatchEvent(new CustomEvent("siesie:error", { detail: (error as Error).message })); }
  finally { setSessionState({ pending: false }); }
}
window.addEventListener("siesie:session-expired", () => {
  sessionGeneration++;
  if (LIVE_BACKEND) {
    clearLiveState();
    setSessionState({ ready: true, error: "Your session has ended. Please log in again." });
    void requireSupabase().auth.signOut({ scope: "local" });
    return;
  }
  applySession({ session: null, user: null, testMode: sessionState.testMode });
});

export function findAccountByPhone(d: Db, phoneDigits: string): { role: Role; id: string } | null {
  const target = normalizePhone(phoneDigits);
  if (!target) return null;
  const c = d.customers.find((x) => normalizePhone(x.phone) === target);
  if (c) return { role: "customer", id: c.id };
  const w = d.workers.find((x) => normalizePhone(x.phone) === target);
  if (w) return { role: "worker", id: w.id };
  const a = d.admins.find((x) => normalizePhone(x.phone) === target);
  if (a) return { role: "admin", id: a.id };
  return null;
}

export async function registerCustomer(input: Omit<Customer, "id" | "joinedAt">) {
  if (LIVE_BACKEND) throw new Error("Create your account using the secure sign-up form.");
  const phone = normalizePhone(input.phone);
  if (findAccountByPhone(db, phone)) throw new ActionError("This phone number already has an account. Log in instead.");
  const result = await sessionAction("/test/register", { ...input, phone, role: "customer", code: "123456" });
  return result.session!.userId;
}

export function markNoticesRead(userId: string) {
  if (LIVE_BACKEND) return remoteAction("read_notices", { userId });
  commit((d) => {
    d.notices.forEach((n) => {
      if (n.to === userId) n.read = true;
    });
  });
}

// ── Customer actions ───────────────────────────────────────────────────────

export interface BookingInput {
  customerId: string;
  workerId: string;
  service: ServiceId;
  title: string;
  scope: string;
  address: string;
  area: string;
  location?: { lat: number; lng: number; area?: string };
  preferredDate: string;
  photos: Photo[];
  schedule?: RecurringSchedule;
  autoBackupMatch?: boolean;
  repeatBooking?: boolean;
}

export function updateCustomerLocation(customerId: string, input: { area: string; lat?: number; lng?: number }) {
  if (!AREAS.includes(input.area)) throw new ActionError("Choose a supported area.");
  const location =
    typeof input.lat === "number" && typeof input.lng === "number" && isValidCoords({ lat: input.lat, lng: input.lng })
      ? { lat: Math.round(input.lat * 10000) / 10000, lng: Math.round(input.lng * 10000) / 10000, area: input.area, updatedAt: now() }
      : undefined;
  if (LIVE_BACKEND) return remoteAction("set_location", { area: input.area, ...(location ? { location } : {}) });
  commit((d) => {
    requireActor(d, "customer", customerId);
    const c = findCustomer(d, customerId);
    if (!c) throw new ActionError("Customer not found.");
    c.area = input.area;
    if (location) c.location = location;
  });
}

// ── Siesie Assistant (prototype; live accounts go through src/data/assistant.ts) ──
// Mirrors siesie_assistant_service and the job triggers in 202611160001_feedback_assistant.sql.

const firstOf = (name: string | undefined) => (name?.trim().split(/\s+/)[0]) || "there";
const PAID_STATUSES: Job["status"][] = ["in_progress", "completed", "disputed", "confirmed", "closed"];
const moneyOf = (status: Job["status"]): FeedbackContext["money"] =>
  status === "completed" ? "held" : status === "in_progress" ? "working" : status === "disputed" ? "on_hold" : "released";
function jobContext(d: Db, job: Job): FeedbackContext {
  return {
    customerFirst: firstOf(findCustomer(d, job.customerId)?.name), workerFirst: firstOf(findWorker(d, job.workerId)?.name), workerId: job.workerId,
    service: job.service, jobTitle: job.title, existingRating: job.customerReview?.rating ?? null,
    amount: job.payment?.amount ?? job.quote?.amount ?? null, money: moneyOf(job.status),
  };
}
const openCase = (d: Db, feedbackId: string) => !!d.supportCases?.some((s) => s.feedbackId === feedbackId && s.status === "open");
function sayAssistant(d: Db, customerId: string, feedbackId: string | undefined, sender: AssistantMessage["sender"], line: AssistantLine | { body: string }) {
  d.assistant ??= [];
  const sequence = (d.assistant.at(-1)?.sequence ?? 0) + 1;
  d.assistant.push({
    id: uid("am"), sequence, customerId, ...(feedbackId ? { feedbackId } : {}), sender, body: line.body,
    ...("prompt" in line && line.prompt ? { prompt: line.prompt } : {}), ...(sender === "customer" ? { readAt: now() } : {}), createdAt: now(),
  });
}
function openFeedback(d: Db, f: Feedback) {
  for (const line of openingMessages(jobContext(d, mustJob(d, f.jobId)))) sayAssistant(d, f.customerId, f.id, "assistant", line);
}
/** A job marked done starts a check-in (so does a confirmed one that never had one). One at a time: the next waits. */
function startFeedback(d: Db, job: Job) {
  d.feedback ??= [];
  if (d.feedback.some((f) => f.jobId === job.id)) return;
  const busy = d.feedback.some((f) => f.customerId === job.customerId && f.status === "open");
  const f: Feedback = { id: uid("fb"), jobId: job.id, customerId: job.customerId, workerId: job.workerId, status: busy ? "queued" : "open", step: "rating", answers: {}, createdAt: now(), updatedAt: now() };
  d.feedback.push(f);
  if (!busy) openFeedback(d, f);
}
/**
 * After a booking's status changes: a job marked done starts its check-in; releasing the
 * payment posts the stars given to the assistant; the thread hears about releases and holds.
 */
function feedbackOnJobStatus(d: Db, job: Job) {
  const f = d.feedback?.find((x) => x.jobId === job.id);
  if (!f) { if (job.status === "completed" || job.status === "confirmed") startFeedback(d, job); return; }
  let posted = false;
  if (job.status === "confirmed" && !job.customerReview && f.rating) {
    job.customerReview = { rating: f.rating, text: "", at: now() };
    log(job, "customer", "Review posted");
    notify(d, job.workerId, "Review posted", job.id);
    posted = true;
  }
  if (f.status === "queued") return;
  const w = firstOf(findWorker(d, job.workerId)?.name);
  const amount = job.payment?.amount;
  let body: string;
  if (job.status === "confirmed") {
    body = (job.autoConfirmed
      ? `The inspection window on “${job.title}” has closed, so ${w}'s payment${amount ? ` of ${cedis(amount)}` : ""} was released.`
      : `Payment released: ${amount ? cedis(amount) : "the payment"} is on its way to ${w}.`) + (posted ? ` Your stars are on ${w}'s profile.` : "");
  } else if (job.status === "disputed") {
    body = `Payment on hold. Our team will review “${job.title}” before any money moves, usually within one working day. You can add photos and follow the review on your booking page.`;
  } else return;
  sayAssistant(d, job.customerId, f.id, "assistant", { body });
}
const caseReference = () => `SC-${crypto.randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`;
function signedInCustomer(d: Db) {
  if (d.session?.role !== "customer") throw new ActionError("Log in as a customer to continue.");
  return d.session.userId;
}

/** One answer in the prototype's Siesie thread: the shared rules decide, the keyword reader reads text. */
export function answerFeedbackLocally(feedbackId: string, answer: AssistantAnswer) {
  commit((d) => {
    const f = d.feedback?.find((x) => x.id === feedbackId);
    if (!f || signedInCustomer(d) !== f.customerId) throw new ActionError("Conversation unavailable.");
    const job = mustJob(d, f.jobId);
    const ctx = jobContext(d, job);
    const state: FeedbackState = { id: f.id, jobId: f.jobId, status: f.status, step: f.step, rating: f.rating ?? null, answers: f.answers, hasCase: openCase(d, f.id) };
    const problem = validateAnswer(state, answer);
    if (problem) throw new ActionError(problem);
    const written = writtenPart(state, answer);
    const turn = nextTurn(state, ctx, answer, written ? analyzeWithRules(written) : null);
    sayAssistant(d, f.customerId, f.id, "customer", { body: turn.echo });
    for (const line of turn.messages) sayAssistant(d, f.customerId, f.id, "assistant", line);
    const hadReminder = f.answers.reminder;
    Object.assign(f, {
      step: turn.patch.step, status: turn.patch.status, answers: { ...f.answers, ...turn.patch.answers }, updatedAt: now(),
      ...(turn.patch.rating ? { rating: turn.patch.rating } : {}), ...(turn.patch.sentiment ? { sentiment: turn.patch.sentiment } : {})
    });
    // "Want a reminder to book this again?" answered: it goes on the Home Care Schedule.
    const reminder = f.answers.reminder;
    if (reminder && reminder !== "no" && reminder !== hadReminder) upsertReminder(d, f.customerId, job.service, reminder, f.workerId, job.id);
    // Stars given after the payment was released are the review straight away; before then, releasing posts them.
    if (turn.review && !job.customerReview && (job.status === "confirmed" || job.status === "closed")) {
      job.customerReview = { rating: turn.review, text: "", at: now() };
      log(job, "customer", "Review posted");
      notify(d, job.workerId, "Review posted", job.id);
    }
    if (turn.supportCase && !state.hasCase) {
      d.supportCases ??= [];
      const sc: SupportCase = { id: uid("sc"), reference: caseReference(), customerId: f.customerId, workerId: f.workerId, jobId: f.jobId, feedbackId: f.id, ...turn.supportCase, status: "open", createdAt: now() };
      d.supportCases.unshift(sc);
      sayAssistant(d, f.customerId, f.id, "assistant", {
        body: `I've opened support case ${sc.reference}. Our support team will contact you within one working day.`,
        prompt: { step: "done", kind: "actions", actions: [{ kind: "link", label: "View your booking", href: `/jobs/${f.jobId}` }] }
      });
      for (const a of d.admins) d.notices.unshift({ id: uid("n"), to: a.id, text: `${sc.urgency === "high" ? "Urgent support case" : "New support case"} ${sc.reference} (${sc.category}) on “${job.title}”.`, jobId: f.jobId, link: "/admin/insights#cases", at: now(), read: false });
    }
    if (f.status === "done") {
      const next = d.feedback?.filter((x) => x.customerId === f.customerId && x.status === "queued").sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      if (next) { next.status = "open"; next.updatedAt = now(); openFeedback(d, next); }
    }
  });
}

/** "Report an issue": reopens (or starts) a paid booking's conversation at "what went wrong?". */
export function reportProblemLocally(jobId: string) {
  commit((d) => {
    const me = signedInCustomer(d);
    const job = findJob(d, jobId);
    if (!job || job.customerId !== me || !PAID_STATUSES.includes(job.status)) throw new ActionError("Choose one of your paid bookings.");
    if (d.feedback?.some((x) => x.customerId === me && x.status === "open")) throw new ActionError("Answer the open question in your Siesie thread first.");
    d.feedback ??= [];
    let f = d.feedback.find((x) => x.jobId === jobId);
    const turn = startReport(f ? { answers: f.answers } : null, jobContext(d, job));
    if (f) Object.assign(f, { status: "open", step: "issue", answers: { ...f.answers, ...turn.patch.answers }, updatedAt: now() });
    else { f = { id: uid("fb"), jobId, customerId: me, workerId: job.workerId, status: "open", step: "issue", answers: turn.patch.answers, createdAt: now(), updatedAt: now() }; d.feedback.push(f); }
    sayAssistant(d, me, f.id, "customer", { body: turn.echo });
    for (const line of turn.messages) sayAssistant(d, me, f.id, "assistant", line);
  });
}
function inboxOf(d: Db, customerId: string): Inbox {
  return {
    customerFirst: firstOf(findCustomer(d, customerId)?.name),
    jobs: d.jobs.filter((j) => j.customerId === customerId && PAID_STATUSES.includes(j.status)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20).map((j) => ({
      id: j.id, title: j.title, status: j.status, amount: j.payment?.amount ?? null, confirmBy: j.confirmBy ?? null,
      workerFirst: firstOf(findWorker(d, j.workerId)?.name), workerId: j.workerId, service: j.service, createdAt: j.createdAt,
    })),
  };
}
/** "Check my escrow status": where each payment is. */
export function askPaymentsLocally() {
  commit((d) => {
    const me = signedInCustomer(d);
    sayAssistant(d, me, undefined, "customer", { body: "Check my escrow status" });
    sayAssistant(d, me, undefined, "assistant", paymentsSummary(inboxOf(d, me)));
  });
}
/** A free-text message: the keyword rules read what it asks for, and a template replies. */
export function messageAssistantLocally(text: string) {
  const body = text.trim();
  if (!body || body.length > 1000) throw new ActionError("Write a message (up to 1000 characters).");
  commit((d) => {
    const me = signedInCustomer(d);
    sayAssistant(d, me, undefined, "customer", { body });
    for (const line of replyTo(intentWithRules(body), inboxOf(d, me))) sayAssistant(d, me, undefined, "assistant", line);
  });
}
export function markFeedbackReadLocally(customerId: string) {
  const mine = (m: AssistantMessage) => m.sender === "assistant" && !m.readAt && m.customerId === customerId;
  if (!db.assistant?.some(mine)) return;
  commit((d) => {
    if (d.session?.userId !== customerId) return;
    for (const m of d.assistant ?? []) if (mine(m)) m.readAt = now();
  });
}

// ── Home care (prototype; live accounts go through src/data/home.ts) ──
// Mirrors siesie_home and the reminder trigger in 202611170001_home_care.sql.

const CADENCES: Cadence[] = ["2w", "1m", "3m"];
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
/** The date a reminder next falls due, one step of its cadence after `from`. */
export function addCadence(from: string, cadence: Cadence) {
  const d = new Date(`${from}T00:00:00Z`);
  if (cadence === "2w") d.setUTCDate(d.getUTCDate() + 14);
  else d.setUTCMonth(d.getUTCMonth() + (cadence === "1m" ? 1 : 3));
  return isoDate(d);
}
function upsertReminder(d: Db, customerId: string, service: ServiceId, cadence: Cadence, workerId?: string, jobId?: string) {
  d.reminders ??= [];
  const nextDue = addCadence(isoDate(new Date()), cadence);
  const existing = d.reminders.find((r) => r.customerId === customerId && r.service === service);
  if (existing) Object.assign(existing, { cadence, nextDue, ...(workerId ? { workerId } : {}), ...(jobId ? { jobId } : {}) });
  else d.reminders.push({ id: uid("rm"), customerId, service, cadence, nextDue, createdAt: now(), ...(workerId ? { workerId } : {}), ...(jobId ? { jobId } : {}) });
}
const validService = (service: string | undefined): service is ServiceId => !!service && Object.hasOwn(SERVICES, service);

export function saveProLocally(workerId: string, saved: boolean) {
  commit((d) => {
    const me = signedInCustomer(d);
    if (findWorker(d, workerId)?.verification !== "verified") throw new ActionError("Choose a verified pro.");
    d.savedPros ??= [];
    const has = d.savedPros.some((s) => s.customerId === me && s.workerId === workerId);
    if (saved && !has) {
      if (d.savedPros.filter((s) => s.customerId === me).length >= 100) throw new ActionError("You can save up to 100 pros.");
      d.savedPros.unshift({ customerId: me, workerId, createdAt: now() });
    }
    if (!saved) d.savedPros = d.savedPros.filter((s) => !(s.customerId === me && s.workerId === workerId));
  });
}
export function addTodoLocally(title: string, service?: ServiceId) {
  const text = title.trim();
  if (text.length < 2 || text.length > 120) throw new ActionError("Write what needs doing (up to 120 characters).");
  if (service && !validService(service)) throw new ActionError("Choose a service from the list.");
  commit((d) => {
    const me = signedInCustomer(d);
    d.todos ??= [];
    if (d.todos.filter((t) => t.customerId === me && t.status === "open").length >= 50) throw new ActionError("Your list is full. Tick off or remove something first.");
    d.todos.unshift({ id: uid("td"), customerId: me, title: text, ...(service ? { service } : {}), status: "open", createdAt: now() });
  });
}
export function updateTodoLocally(id: string, patch: { title?: string; service?: ServiceId | null; status?: "open" | "done" }) {
  if (patch.title !== undefined && (patch.title.trim().length < 2 || patch.title.trim().length > 120)) throw new ActionError("Write what needs doing (up to 120 characters).");
  if (patch.service && !validService(patch.service)) throw new ActionError("Choose a service from the list.");
  commit((d) => {
    const me = signedInCustomer(d);
    const todo = d.todos?.find((t) => t.id === id && t.customerId === me);
    if (!todo) throw new ActionError("That item is no longer on your list.");
    if (patch.title !== undefined) todo.title = patch.title.trim();
    if (patch.service !== undefined) { if (patch.service) todo.service = patch.service; else delete todo.service; }
    if (patch.status) { todo.status = patch.status; if (patch.status === "done") todo.doneAt ??= now(); else delete todo.doneAt; }
  });
}
export function deleteTodoLocally(id: string) {
  commit((d) => {
    const me = signedInCustomer(d);
    d.todos = (d.todos ?? []).filter((t) => !(t.id === id && t.customerId === me));
  });
}
export function setReminderLocally(service: ServiceId, cadence: Cadence | null, workerId?: string, jobId?: string) {
  if (!validService(service)) throw new ActionError("Choose a service from the list.");
  if (cadence && !CADENCES.includes(cadence)) throw new ActionError("Choose how often.");
  commit((d) => {
    const me = signedInCustomer(d);
    if (!cadence) { d.reminders = (d.reminders ?? []).filter((r) => !(r.customerId === me && r.service === service)); return; }
    const worker = workerId && findWorker(d, workerId)?.verification === "verified" ? workerId : undefined;
    const job = jobId && findJob(d, jobId)?.customerId === me ? jobId : undefined;
    upsertReminder(d, me, service, cadence, worker, job);
  });
}
/** Reminders that fell due since the customer last opened Siesie arrive in their thread, each once. */
export function deliverDueRemindersLocally() {
  const me = db.session?.role === "customer" ? db.session.userId : null;
  const today = isoDate(new Date());
  if (!me || !db.reminders?.some((r) => r.customerId === me && r.nextDue <= today)) return 0;
  let delivered = 0;
  commit((d) => {
    for (const r of (d.reminders ?? []).filter((x) => x.customerId === me && x.nextDue <= today).sort((a, b) => a.nextDue.localeCompare(b.nextDue))) {
      const label = SERVICES[r.service].label.toLowerCase();
      const worker = r.workerId ? findWorker(d, r.workerId) : undefined;
      const wFirst = worker?.verification === "verified" ? firstOf(worker.name) : null;
      sayAssistant(d, me, undefined, "assistant", {
        body: `Hi ${firstOf(findCustomer(d, me)?.name)}! Here's the reminder you asked for: it's time to book ${label} again.${wFirst ? ` ${wFirst} did it last time.` : ""}`,
        prompt: {
          step: "done", kind: "actions", actions: [
            ...(wFirst ? [{ kind: "link" as const, label: `Book ${wFirst} again`, href: `/book/${r.workerId}${r.jobId ? `?again=${r.jobId}` : ""}` }] : []),
            { kind: "link", label: "Find a worker", href: `/search?service=${r.service}` },
            { kind: "link", label: "Change reminders", href: "/account#home-care" },
          ]
        },
      });
      d.notices.unshift({ id: uid("n"), to: me, text: `Reminder: time to book ${label} again.`, link: "/messages/siesie", at: now(), read: false });
      let due = r.nextDue;
      while (due <= today) due = addCadence(due, r.cadence);
      r.nextDue = due;
      delivered++;
    }
  });
  return delivered;
}

/** Admins close a support case; the customer is told how it was resolved. */
export async function resolveSupportCase(caseId: string, resolution: string) {
  const text = resolution.trim();
  if (text.length < 10 || text.length > 1000) throw new ActionError("Say how the case was resolved (10–1,000 characters).");
  if (LIVE_BACKEND) { await rpc("siesie_assistant", { action: "resolve_case", input: { caseId, resolution: text } }); await refreshSession(); return; }
  commit((d) => {
    requireActor(d, "admin");
    const sc = d.supportCases?.find((s) => s.id === caseId);
    if (!sc || sc.status !== "open") throw new ActionError("This case is already resolved or does not exist.");
    Object.assign(sc, { status: "resolved", resolution: text, resolvedAt: now() });
    const title = sc.jobId ? findJob(d, sc.jobId)?.title : undefined;
    d.notices.unshift({ id: uid("n"), to: sc.customerId, text: `Siesie support resolved your case ${sc.reference}${title ? ` about “${title}”` : ""}: ${text.slice(0, 300)}`, jobId: sc.jobId, link: "/messages/siesie", at: now(), read: false });
  });
}

// ── Account ────────────────────────────────────────────────────────────────

/** Any field left out keeps its current value. */
export interface AccountInput {
  name?: string;
  phone?: string;
  area?: string;
  email?: string;
  /** A new photo as a data URL, or `null` to remove the photo. */
  avatar?: string | null;
}

/** The sign-in email of a live account, and an address waiting to be confirmed, if any. */
export async function liveAccountEmail(): Promise<{ email: string; pending: string | null }> {
  const { data, error } = await requireSupabase().auth.getUser();
  if (error || !data.user) throw new ActionError("Your session has ended. Please log in again.");
  return { email: data.user.email ?? "", pending: data.user.new_email ?? null };
}

/**
 * PATCH /account. Saves the customer's details and photo. Live, an email change goes
 * through Supabase's confirmation link, so `emailPending` says a link is on its way.
 */
export async function updateAccount(customerId: string, input: AccountInput): Promise<{ emailPending: boolean }> {
  const current = findCustomer(db, customerId);
  if (!current || db.session?.role !== "customer" || db.session.userId !== customerId) throw new ActionError("Log in to the account responsible for this action.");
  const patch = {
    ...(input.name !== undefined ? { name: input.name.trim().replace(/\s+/g, " ") } : {}),
    ...(input.phone !== undefined ? { phone: input.phone.replace(/\D/g, "").replace(/^233/, "0") } : {}),
    ...(input.area !== undefined ? { area: input.area } : {}),
  };
  const email = input.email?.trim();
  // Only the fields being changed are checked, so a photo can be saved on its own.
  const errors = validateAccount({ name: current.name, phone: current.phone, area: current.area, email: "", ...patch, ...(email !== undefined ? { email } : {}) }, { emailRequired: LIVE_BACKEND && email !== undefined });
  const first = [...Object.keys(patch), ...(email !== undefined ? ["email"] : [])].map((k) => errors[k as keyof typeof errors]).find(Boolean);
  if (first) throw new ActionError(first);

  if (LIVE_BACKEND) {
    const client = requireSupabase();
    const previous = storagePath(current.avatar);
    const avatar = input.avatar === undefined ? undefined : input.avatar === null ? null : await uploadImage(input.avatar, "avatar");
    await rpc("siesie_update_profile", { input: { ...patch, ...(avatar !== undefined ? { avatar } : {}) } });
    if (avatar !== undefined && previous && previous !== avatar) await removeImage(previous);
    let emailPending = false;
    if (email !== undefined) {
      const signedIn = await liveAccountEmail();
      if (![signedIn.email, signedIn.pending ?? ""].some((known) => known.toLowerCase() === email.toLowerCase())) {
        const { error } = await client.auth.updateUser({ email }, { emailRedirectTo: `${window.location.origin}/account` });
        if (error) throw new ActionError(`Your details are saved, but the email change didn't go through: ${error.message}`);
        emailPending = true;
      }
    }
    await refreshSession();
    return { emailPending };
  }
  // The test server owns sign-in by phone, so it hears about a new name, phone or area first.
  if (Object.keys(patch).length) await api("/session/profile", { name: current.name, phone: current.phone, area: current.area, ...patch });
  commit((d) => {
    const c = findCustomer(d, customerId);
    if (!c) throw new ActionError("Customer not found.");
    Object.assign(c, patch);
    if (email !== undefined) { if (email) c.email = email; else delete c.email; }
    if (input.avatar === null) delete c.avatar;
    else if (input.avatar !== undefined) c.avatar = input.avatar;
  });
  return { emailPending: false };
}

/**
 * A professional's profile photo (a data URL from ProfilePhoto), or null to remove it. Live, it
 * goes to their own folder in the public bucket, like their portfolio, and the old file is deleted.
 */
export async function updateWorkerPhoto(workerId: string, avatar: string | null) {
  const current = findWorker(db, workerId);
  if (!current || db.session?.role !== "worker" || db.session.userId !== workerId) throw new ActionError("Log in to the account responsible for this action.");
  if (LIVE_BACKEND) {
    const previous = storagePath(current.avatar);
    const path = avatar === null ? null : await uploadImage(avatar, "avatar", true);
    await rpc("siesie_update_profile", { input: { avatar: path } });
    if (previous && previous !== path) await removeImage(previous);
    await refreshSession();
    return;
  }
  commit((d) => {
    const w = findWorker(d, workerId);
    if (!w) throw new ActionError("Professional not found.");
    if (avatar === null) delete w.avatar; else w.avatar = avatar;
  });
}

/** POST /jobs */
export function requestBooking(input: BookingInput) {
  const id = `SS-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
  const cleanLocation =
    input.location && isValidCoords(input.location)
      ? {
        lat: Math.round(input.location.lat * 10000) / 10000,
        lng: Math.round(input.location.lng * 10000) / 10000,
        area: input.location.area || input.area,
      }
      : undefined;
  if (LIVE_BACKEND) return remoteAction<string>("request_booking", { ...input, ...(cleanLocation ? { location: cleanLocation } : {}), id });
  commit((d) => {
    requireActor(d, "customer", input.customerId);
    const worker = findWorker(d, input.workerId);
    if (!worker || worker.verification !== "verified") throw new ActionError("Choose a verified worker.");
    if (!worker.services.includes(input.service) || !AREAS.includes(input.area) || !workerCoversLocation(worker, input.area, cleanLocation)) {
      throw new ActionError("Choose a service and area this worker covers.");
    }
    if (input.title.trim().length < 4 || input.scope.trim().length < 20 || input.address.trim().length < 4) throw new ActionError("Add a job title, details and address.");
    if (!Number.isFinite(Date.parse(input.preferredDate)) || Date.parse(input.preferredDate) < new Date().setHours(0, 0, 0, 0)) throw new ActionError("Choose today or a later date.");
    const job: Job = {
      ...input,
      ...(cleanLocation ? { location: cleanLocation } : {}),
      id,
      status: "requested",
      createdAt: now(),
      events: [],
    };
    log(
      job,
      "customer",
      input.schedule && input.schedule.frequency !== "once"
        ? `Booking requested (${input.schedule.frequency} maintenance plan · ${input.schedule.visitsPerCycle} visits/cycle)`
        : input.repeatBooking
          ? "Repeat booking requested (Book Again loyalty perk active)"
          : "Booking requested",
    );
    d.jobs.push(job);
    const c = findCustomer(d, input.customerId)!;
    notify(d, input.workerId, `New request from ${c.name.split(" ")[0]}: ${input.title}`, id);
  });
  return id;
}

/**
 * Worker logs a daily/recurring visit on an in-progress recurring maintenance booking.
 * Each visit is stamped on the current weekly/monthly escrow cycle so the customer only has to confirm once per cycle.
 */
export function logRecurringVisit(jobId: string, note: string) {
  if (LIVE_BACKEND) return remoteAction("log_recurring_visit", { jobId, note });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "worker");
    guard(job, ["in_progress"], "log a visit");
    if (!job.schedule || job.schedule.frequency === "once") {
      throw new ActionError("This booking is a one-time job.");
    }
    const cleanNote = note.trim() || "Scheduled maintenance visit completed.";
    const visitNum = job.schedule.completedVisits.length + 1;
    const total = job.schedule.visitsPerCycle;
    job.schedule.completedVisits.push({
      id: uid("vis"),
      date: new Date().toISOString().slice(0, 10),
      note: cleanNote,
      at: now(),
      byWorkerId: job.workerId,
    });
    log(job, "worker", `Logged visit ${visitNum} of ${total} (Cycle #${job.schedule.cycleNumber}): ${cleanNote}`);
    const w = findWorker(d, job.workerId)!;
    notify(
      d,
      job.customerId,
      `${w.name.split(" ")[0]} completed visit ${visitNum} of ${total} on “${job.title}”.`,
      jobId,
    );
  });
}

/**
 * Customer skips an upcoming scheduled day on a daily/weekly maintenance plan.
 * The skipped day's visit credit automatically rolls over within the escrow cycle.
 */
export function skipRecurringVisit(jobId: string, dateIso: string) {
  if (LIVE_BACKEND) return remoteAction("skip_recurring_visit", { jobId, dateIso });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "customer");
    if (!job.schedule || job.schedule.frequency === "once") {
      throw new ActionError("This booking does not have a recurring schedule.");
    }
    if (!job.schedule.skippedDates.includes(dateIso)) {
      job.schedule.skippedDates.push(dateIso);
      log(job, "customer", `Skipped scheduled visit on ${dateIso} (escrow visit credit rolled over)`);
      notify(d, job.workerId, `Customer skipped the visit on ${dateIso} for “${job.title}”. Visit credit rolls over.`, jobId);
    }
  });
}

/** Customer pauses or resumes a recurring maintenance schedule while travelling. */
export function toggleRecurringPause(jobId: string) {
  if (LIVE_BACKEND) return remoteAction("toggle_recurring_pause", { jobId });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "customer");
    if (!job.schedule || job.schedule.frequency === "once") {
      throw new ActionError("This booking does not have a recurring schedule.");
    }
    job.schedule.paused = !job.schedule.paused;
    log(job, "customer", job.schedule.paused ? "Paused recurring maintenance schedule" : "Resumed recurring maintenance schedule");
    notify(
      d,
      job.workerId,
      job.schedule.paused
        ? `Customer paused the recurring schedule for “${job.title}”.`
        : `Customer resumed the recurring schedule for “${job.title}”.`,
      jobId,
    );
  });
}

/**
 * 1-Tap Weekly/Monthly Escrow Cycle Renewal: creates the next cycle's booking pre-quoted at the agreed cycle rate
 * so the customer can fund the next weekly escrow tranche in seconds without waiting for a new quote.
 */
export function renewRecurringCycle(jobId: string) {
  const nextId = `SS-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
  if (LIVE_BACKEND) return remoteAction<string>("renew_recurring_cycle", { jobId, nextId });
  commit((d) => {
    const prev = mustJob(d, jobId);
    jobActor(d, prev, "customer");
    if (!prev.schedule || prev.schedule.frequency === "once") {
      throw new ActionError("Only recurring maintenance plans can be renewed as a cycle.");
    }
    const nextCycleNum = prev.schedule.cycleNumber + 1;
    const nextDate = new Date(Date.now() + 86400_000).toISOString();
    const quoteAmount = prev.quote?.amount ?? prev.payment?.amount ?? 250;
    const nextSchedule: RecurringSchedule = {
      ...prev.schedule,
      cycleNumber: nextCycleNum,
      completedVisits: [],
      skippedDates: [],
      paused: false,
    };
    const nextJob: Job = {
      id: nextId,
      customerId: prev.customerId,
      workerId: prev.workerId,
      service: prev.service,
      title: `${prev.title.replace(/ · Cycle #\d+$/, "")} · Cycle #${nextCycleNum}`,
      scope: prev.scope,
      address: prev.address,
      area: prev.area,
      ...(prev.location ? { location: prev.location } : {}),
      preferredDate: nextDate,
      photos: prev.photos,
      status: "quoted",
      quote: {
        amount: quoteAmount,
        date: nextDate,
        note: `Recurring ${prev.schedule.frequency} maintenance plan (Cycle #${nextCycleNum} · ${prev.schedule.visitsPerCycle} visits). Pay to fund this cycle's escrow.`,
        at: now(),
        commissionPct: prev.quote?.commissionPct ?? d.settings.commissionPct,
      },
      schedule: nextSchedule,
      autoBackupMatch: prev.autoBackupMatch,
      repeatBooking: true,
      createdAt: now(),
      events: [],
    };
    log(nextJob, "customer", `Renewed recurring maintenance plan for Cycle #${nextCycleNum} at ${money(quoteAmount)}`);
    d.jobs.push(nextJob);
    notify(d, prev.workerId, `Customer renewed Cycle #${nextCycleNum} for “${prev.title}”.`, nextId);
  });
  return nextId;
}

/**
 * Time-to-First-Quote Fast Backup Switch: when a requested pro hasn't sent a quote yet (or is unavailable on a recurring plan),
 * the customer can switch the request in 1 tap to a verified backup pro covering the same service and area.
 */
export function switchJobToBackupWorker(jobId: string, backupWorkerId: string) {
  if (LIVE_BACKEND) return remoteAction("switch_backup_worker", { jobId, backupWorkerId });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "customer");
    guard(job, ["requested"], "switch to a backup professional");
    const nextWorker = findWorker(d, backupWorkerId);
    if (!nextWorker || nextWorker.verification !== "verified" || !nextWorker.services.includes(job.service)) {
      throw new ActionError("Choose a verified backup professional in this service.");
    }
    if (nextWorker.id === job.workerId || job.triedWorkerIds?.includes(nextWorker.id) || !workerCoversLocation(nextWorker, job.area, job.location)) {
      throw new ActionError("Choose a backup professional who covers this area and hasn't had this request.");
    }
    const oldWorker = findWorker(d, job.workerId);
    handOff(job, nextWorker);
    log(
      job,
      "customer",
      `Switched request to verified backup pro ${nextWorker.name.split(" ")[0]}${oldWorker ? ` (was waiting on ${oldWorker.name.split(" ")[0]})` : ""}`,
    );
    notify(d, nextWorker.id, `Fast-quote backup request: “${job.title}” in ${job.area}. Reply quickly to win the booking!`, jobId);
  });
}

/** POST /jobs/:id/cancel — only before money moves. */
export function cancelRequest(jobId: string) {
  if (LIVE_BACKEND) return remoteAction("cancel", { jobId });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "customer");
    guard(job, ["requested", "quoted"], "cancel");
    job.status = "cancelled";
    log(job, "customer", "Request withdrawn");
    notify(d, job.workerId, `The customer withdrew “${job.title}”.`, jobId);
  });
}

/**
 * Called after the payment provider's webhook confirms `charge.success`.
 * The frontend must never mark a job paid on its own in production.
 */
export function recordPayment(jobId: string, payment: Omit<Payment, "paidAt">) {
  if (LIVE_BACKEND) throw new Error("Payments must be confirmed by the payment provider.");
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "customer");
    requirePrice(payment.amount);
    if (Math.abs(payment.amount - round2(payment.amount)) > 1e-8) throw new ActionError("Payments must be recorded to the nearest pesewa.");
    if (!payment.reference.trim() || d.jobs.some((j) => j.payment?.reference === payment.reference)) throw new ActionError("This payment reference has already been used or is missing.");
    guard(job, ["quoted"], "record payment");
    if (!job.quote || round2(payment.amount) !== round2(job.quote.amount)) {
      throw new ActionError("Payment amount doesn't match the agreed price.");
    }
    job.payment = { ...payment, paidAt: now() };
    job.status = "in_progress";
    job.arrivalPin = job.arrivalPin ?? String(1000 + Math.floor(Math.random() * 9000));
    log(job, "customer", `Paid ${money(payment.amount)}. Funds held by platform`);
    notify(d, job.workerId, `Payment secured for “${job.title}”. You can start the job.`, jobId);
  });
}

/** POST /jobs/:id/check-in — worker confirms on-site arrival with the customer's 4-digit PIN. */
export function checkInJob(jobId: string, pin: string) {
  const cleanPin = pin.replace(/\D/g, "").slice(0, 4);
  if (cleanPin.length !== 4) throw new ActionError("Enter the 4-digit arrival PIN from the customer.");
  if (LIVE_BACKEND) return remoteAction("check_in", { jobId, pin: cleanPin });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "worker");
    guard(job, ["in_progress"], "check in");
    if (job.checkedInAt) return;
    if (!job.arrivalPin || cleanPin !== job.arrivalPin) {
      throw new ActionError("That 4-digit arrival PIN does not match. Ask the customer for the PIN on their booking screen.");
    }
    job.checkedInAt = now();
    log(job, "worker", "Worker checked in on site with arrival PIN");
    notify(d, job.customerId, `Your pro checked in on site for “${job.title}”.`, jobId);
  });
}

/** POST /jobs/:id/confirm */
export function confirmCompletion(jobId: string) {
  // The payout is sent straight away; the scheduled run retries if this nudge fails.
  if (LIVE_BACKEND) return remoteAction("confirm", { jobId }).then(() => { void triggerLivePayouts().then(refreshSession); });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "customer");
    guard(job, ["completed"], "confirm");
    job.status = "confirmed";
    job.confirmedAt = now();
    queuePayout(d, job, job.payment!.amount);
    log(job, "customer", "Confirmed the work. Payout queued");
    notify(d, job.workerId, `The customer confirmed “${job.title}”. Your payout of ${money(job.payout!.net)} is queued.`, jobId);
    feedbackOnJobStatus(d, job);
  });
}

/** POST /jobs/:id/disputes */
export function openDispute(jobId: string, reason: DisputeReason, details: string, evidence: Photo[]) {
  if (LIVE_BACKEND) return remoteAction("dispute", { jobId, reason, details, evidence });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "customer");
    if (!Object.hasOwn(DISPUTE_REASONS, reason) || details.trim().length < 15) throw new ActionError("Choose a reason and explain the problem.");
    guard(job, ["in_progress", "completed"], "raise a dispute");
    job.status = "disputed";
    job.dispute = { reason, details, evidence, openedAt: now() };
    log(job, "customer", `Raised a dispute: ${DISPUTE_REASONS[reason].toLowerCase()}`);
    notify(d, job.workerId, `The customer raised a dispute on “${job.title}”. Funds are frozen until it's resolved. Add your side.`, jobId);
    feedbackOnJobStatus(d, job);
  });
}

/** POST /jobs/:id/reviews */
export function leaveReview(
  jobId: string,
  by: "customer" | "worker",
  rating: number,
  text: string,
  options?: { tags?: ReviewTag[]; photos?: Photo[] },
) {
  const tags = options?.tags?.length ? [...new Set(options.tags)] : undefined;
  const photos = options?.photos?.length ? options.photos.slice(0, 2) : undefined;
  if (LIVE_BACKEND) {
    return remoteAction("review", {
      jobId,
      by,
      rating,
      text,
      ...(tags ? { tags } : {}),
      ...(photos ? { photos } : {}),
    });
  }
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, by);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ActionError("Choose a rating from 1 to 5.");
    guard(job, ["confirmed", "closed"], "leave a review");
    const review = {
      rating,
      text: text.trim(),
      ...(tags ? { tags } : {}),
      ...(photos ? { photos } : {}),
      at: now(),
    };
    if (by === "customer") {
      if (job.customerReview) throw new ActionError("You've already reviewed this job.");
      job.customerReview = review;
    } else {
      if (job.workerReview) throw new ActionError("You've already rated this customer.");
      job.workerReview = review;
    }
    log(job, by, `Left a ${rating}-star review`);
  });
}

// ── Worker actions ─────────────────────────────────────────────────────────

/** POST /jobs/:id/accept */
export function acceptRequest(jobId: string, amount: number, date: string, note: string) {
  if (LIVE_BACKEND) return remoteAction("accept", { jobId, amount, date, note });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "worker");
    if (findWorker(d, job.workerId)?.verification !== "verified") throw new ActionError("Your identity must be verified before accepting jobs.");
    requirePrice(amount);
    if (!Number.isFinite(Date.parse(date)) || Date.parse(date) < new Date().setHours(0, 0, 0, 0)) throw new ActionError("Choose today or a later start date.");
    guard(job, ["requested"], "accept");
    if (!(amount > 0)) throw new ActionError("Enter a price above zero.");
    job.quote = { amount: round2(amount), date, note: note.trim(), at: now(), commissionPct: d.settings.commissionPct };
    job.status = "quoted";
    log(job, "worker", `Accepted at ${money(amount)}`);
    const w = findWorker(d, job.workerId)!;
    notify(d, job.customerId, `${w.name.split(" ")[0]} accepted “${job.title}” at ${money(amount)}. Pay to confirm the booking.`, jobId);
  });
}

/** POST /jobs/:id/decline */
export function declineRequest(jobId: string, reason: string) {
  if (LIVE_BACKEND) return remoteAction("decline", { jobId, reason });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "worker");
    guard(job, ["requested"], "decline");
    job.status = "declined";
    job.declineReason = reason.trim();
    log(job, "worker", "Declined the request");
    const w = findWorker(d, job.workerId)!;
    notify(d, job.customerId, `${w.name.split(" ")[0]} can't take “${job.title}”. Try another worker.`, jobId);
  });
}

/** POST /jobs/:id/complete */
export function markComplete(jobId: string, note: string, photos: Photo[]) {
  if (LIVE_BACKEND) return remoteAction("complete", { jobId, note, photos });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "worker");
    guard(job, ["in_progress"], "mark complete");
    job.status = "completed";
    job.completedAt = now();
    job.completionNote = note.trim();
    job.completionPhotos = photos;
    job.confirmBy = new Date(Date.now() + d.settings.confirmWindowHours * 3600_000).toISOString();
    log(job, "worker", "Marked the job complete");
    notify(d, job.customerId, `“${job.title}” is marked complete. Check the work within ${d.settings.confirmWindowHours} hours.`, jobId);
    feedbackOnJobStatus(d, job);
  });
}

/** POST /jobs/:id/disputes/response */
export function respondToDispute(jobId: string, text: string, evidence: Photo[]) {
  if (LIVE_BACKEND) return remoteAction("dispute_response", { jobId, text, evidence });
  commit((d) => {
    const job = mustJob(d, jobId);
    jobActor(d, job, "worker");
    if (text.trim().length < 15) throw new ActionError("Explain your side in at least 15 characters.");
    guard(job, ["disputed"], "respond");
    job.dispute!.workerResponse = { text: text.trim(), evidence, at: now() };
    log(job, "worker", "Responded to the dispute");
  });
}

export type WorkerProfileInput = Pick<
  Worker,
  "name" | "phone" | "services" | "baseArea" | "areas" | "bio" | "pricing" | "availability" | "payout" | "yearsExperience" | "serviceRadiusKm" | "serviceCenter" | "avatar" | "locationSharing" | "availableNow"
> & { ghanaCardNumber?: string; frontPhoto?: string; selfie?: string; referralCode?: string };

/** Promotes a newly signed-up Google OAuth customer account (with no bookings) to a professional account. */
export async function claimWorkerRole(referralCode?: string) {
  const code = normalizeWorkerReferralCode(referralCode);
  if (LIVE_BACKEND) return remoteAction<string>("claim_worker_role", code ? { referralCode: code } : {});
  commit((d) => {
    if (!d.session) throw new ActionError("Log in with Google to continue.");
    d.session.role = "worker";
  });
}

type IdentityCheck = { verification: string; status: string | null; inquiryId: string | null };

function approveInPrototype(w: Worker, number?: string) {
  const at = now();
  w.verification = "verified";
  w.verificationNote = "Verified by Persona (Government ID).";
  w.ghanaCard = {
    ...(w.ghanaCard ?? {}),
    provider: "persona",
    personaInquiryId: `inq_${uid("kyc").replace(/[^A-Za-z0-9]/g, "")}`,
    personaStatus: "approved",
    documentType: "Government ID",
    number: number || w.ghanaCard?.number || "PERSONA-VERIFIED-ID",
    submittedAt: w.ghanaCard?.submittedAt ?? at,
    verifiedAt: at,
    verifiedName: w.name,
  };
}

/** Starts a Persona ID check for the signed-in professional and sends the browser to Persona. */
export async function startIdentityVerification(callbackPath = "/work?persona=1"): Promise<{ inquiryId: string; url: string; status: string } | null> {
  if (LIVE_BACKEND) {
    const callbackUrl = `${window.location.origin}${callbackPath.startsWith("/") ? callbackPath : `/${callbackPath}`}`;
    const { data, error } = await requireSupabase().functions.invoke("persona-verification", {
      body: { action: "create_session", callbackUrl },
    });
    if (error) {
      const reply = await (error as { context?: Response }).context?.json?.().catch(() => null);
      throw new ActionError(typeof reply?.error === "string" ? reply.error : "The ID check could not start. Please try again.");
    }
    const result = data as { inquiryId: string; url: string; status: string };
    await refreshSession();
    // Only ever leave for Persona's own site. Anything else is a failure to report, not a success.
    if (!result?.url || !/^https:\/\/([a-z0-9-]+\.)*withpersona\.com\//.test(result.url)) {
      throw new ActionError("Persona didn't send a verification link. Please try again in a moment.");
    }
    window.location.assign(result.url);
    return result;
  }
  commit((d) => {
    requireActor(d, "worker");
    const w = findWorker(d, d.session!.userId);
    if (!w) throw new ActionError("Worker not found.");
    approveInPrototype(w);
    notify(d, w.id, "Your ID is verified. Your profile is now live and visible to customers.");
    for (const a of d.admins) notify(d, a.id, `${w.name} passed the Persona ID check (Government ID) and is now live.`);
  });
  return null;
}

/** Asks the server for Persona's decision, for instance on coming back from Persona. */
export async function checkIdentityVerification(inquiryId?: string): Promise<IdentityCheck> {
  if (LIVE_BACKEND) {
    const { data, error } = await requireSupabase().functions.invoke("persona-verification", {
      body: { action: "check_session", ...(inquiryId ? { inquiryId } : {}) },
    });
    if (error) {
      const reply = await (error as { context?: Response }).context?.json?.().catch(() => null);
      throw new ActionError(typeof reply?.error === "string" ? reply.error : "Could not check your ID verification.");
    }
    await refreshSession();
    return data as IdentityCheck;
  }
  const w = db.session ? findWorker(db, db.session.userId) : undefined;
  return {
    verification: w?.verification ?? "not_submitted",
    status: w?.ghanaCard?.personaStatus ?? null,
    inquiryId: w?.ghanaCard?.personaInquiryId ?? null,
  };
}

/** POST /workers (registration, then the Persona ID check) */
export async function registerWorker(input: WorkerProfileInput) {
  const normalizedPhone = normalizePhone(input.phone);
  const normalizedCard = input.ghanaCardNumber ? normalizeGhanaCard(input.ghanaCardNumber) : "";
  const normalizedReferral = normalizeWorkerReferralCode(input.referralCode);
  const normalizedPayout = input.payout.type === "momo"
    ? { ...input.payout, number: normalizePhone(input.payout.number) }
    : input.payout;
  const sanitized: WorkerProfileInput = {
    ...input,
    phone: normalizedPhone,
    payout: normalizedPayout,
    ...(normalizedCard ? { ghanaCardNumber: normalizedCard } : {}),
    ...(normalizedReferral ? { referralCode: normalizedReferral } : {}),
    ...(input.serviceCenter && isValidCoords(input.serviceCenter) ? { serviceCenter: coarsenCoords(input.serviceCenter) } : {}),
  };
  const error = validateWorkerProfile(sanitized);
  if (error) throw new ActionError(error);
  const docNumber = normalizeDocNumber(normalizedCard);
  if (normalizedCard && !/^GHA-\d{9}-\d$/.test(normalizedCard)) throw new ActionError("Use the Ghana Card format GHA-123456789-0.");
  if (LIVE_BACKEND) {
    const check = await checkLiveSignup({
      phone: sanitized.phone,
      ...(docNumber ? { ghanaCardNumber: docNumber } : {}),
      payout: sanitized.payout,
    });
    if (!check.ok) throw new ActionError(check.message || "These details are already registered to another account.");
    const result = await remoteAction<string>("register_worker", { ...sanitized });
    clearPendingWorkerReferral();
    return result;
  }
  if (findAccountByPhone(db, sanitized.phone)) throw new ActionError("This phone number already has an account. Log in instead.");
  if (docNumber && db.workers.some((w) => normalizeDocNumber(w.ghanaCard?.number) === docNumber)) {
    throw new ActionError("This Ghana Card or ID number is already registered to another account.");
  }
  const payoutKey = normalizePayoutKey(sanitized.payout);
  if (payoutKey && db.workers.some((w) => normalizePayoutKey(w.payout) === payoutKey)) {
    throw new ActionError("This payout account is already linked to another professional.");
  }
  const result = await sessionAction("/test/register", { role: "worker", name: sanitized.name, phone: sanitized.phone, area: sanitized.baseArea, services: sanitized.services, code: "123456" });
  const id = result.session!.userId;
  commit((d) => {
    const { ghanaCardNumber, frontPhoto, selfie, referralCode: _dropRef, ...rest } = sanitized;
    const joinedAt = now();
    const referrer = normalizedReferral
      ? d.workers.find((other) => other.id !== id && workerReferralCode(other) === normalizedReferral)
      : undefined;
    d.workers = d.workers.filter((w) => w.id !== id);
    d.workers.push({
      ...rest,
      id,
      referralCode: workerReferralCode({ id }),
      ...(referrer ? { referredByWorkerId: referrer.id } : {}),
      avatar: rest.avatar ?? selfie,
      availableNow: rest.availableNow ?? rest.availability.online ?? true,
      locationSharing: rest.locationSharing ?? rest.availability.locationSharing ?? true,
      availability: {
        ...rest.availability,
        online: rest.availableNow ?? rest.availability.online ?? true,
        locationSharing: rest.locationSharing ?? rest.availability.locationSharing ?? true,
        ...(rest.avatar || selfie ? { avatar: rest.avatar ?? selfie } : {}),
      },
      verification: "not_submitted",
      ...(frontPhoto || selfie ? { ghanaCard: { number: normalizedCard, submittedAt: joinedAt, ...(frontPhoto ? { frontPhoto } : {}), ...(selfie ? { selfie } : {}) } } : {}),
      portfolio: [],
      joinedAt,
    });
    // The prototype has no Persona: the ID check passes at once, as an approved inquiry would.
    approveInPrototype(d.workers[d.workers.length - 1], normalizedCard);
    notify(d, id, "Your ID is verified. Your profile is now live and visible to customers.");
    if (referrer) {
      const refCount = d.workers.filter((other) => other.referredByWorkerId === referrer.id).length;
      const workerFirst = rest.name.trim().split(/\s+/)[0] || "A new worker";
      notify(
        d,
        referrer.id,
        refCount === WORKER_REFERRAL_TARGET
          ? `${workerFirst} signed up with your referral link (${refCount}/${WORKER_REFERRAL_TARGET}). Your personal Storefront QR code is now unlocked.`
          : refCount < WORKER_REFERRAL_TARGET
            ? `${workerFirst} signed up with your referral link (${refCount}/${WORKER_REFERRAL_TARGET} toward your Storefront QR code).`
            : `${workerFirst} signed up with your referral link (${refCount} workers referred).`,
      );
    }
    for (const a of d.admins) notify(d, a.id, `${rest.name} passed the Persona ID check (Government ID) and is now live.`);
    d.session = { role: "worker", userId: id };
  });
  clearPendingWorkerReferral();
  return id;
}

/** PATCH /workers/:id */
export function updateWorker(
  workerId: string,
  patch: Partial<
    Pick<
      Worker,
      "services" | "areas" | "bio" | "pricing" | "availability" | "payout" | "baseArea" | "serviceRadiusKm" | "serviceCenter" | "avatar" | "locationSharing" | "availableNow"
    >
  >,
) {
  const sanitized = {
    ...patch,
    ...(patch.payout ? { payout: patch.payout.type === "momo" ? { ...patch.payout, number: normalizePhone(patch.payout.number) } : patch.payout } : {}),
    ...(patch.serviceCenter && isValidCoords(patch.serviceCenter) ? { serviceCenter: coarsenCoords(patch.serviceCenter) } : {}),
  };
  if (LIVE_BACKEND) return remoteAction("update_worker", { workerId, ...sanitized });
  commit((d) => {
    requireActor(d, "worker", workerId);
    const w = findWorker(d, workerId);
    if (!w) throw new ActionError("Worker not found.");
    const error = validateWorkerProfile({ ...w, ...sanitized });
    if (error) throw new ActionError(error);
    if (sanitized.payout) {
      const payoutKey = normalizePayoutKey(sanitized.payout);
      if (payoutKey && d.workers.some((other) => other.id !== workerId && normalizePayoutKey(other.payout) === payoutKey)) {
        throw new ActionError("This payout account is already linked to another professional.");
      }
    }
    Object.assign(w, sanitized);
    if (sanitized.availableNow !== undefined) w.availability = { ...w.availability, online: sanitized.availableNow };
    if (sanitized.locationSharing !== undefined) w.availability = { ...w.availability, locationSharing: sanitized.locationSharing };
    if (sanitized.availability?.online !== undefined) w.availableNow = sanitized.availability.online;
    if (sanitized.availability?.locationSharing !== undefined) w.locationSharing = sanitized.availability.locationSharing;
  });
}

/**
 * Updates a worker's live availability, location sharing toggle, and/or current service coordinates
 * so the customer discovery map reflects changes immediately.
 */
export function updateWorkerLiveStatus(
  workerId: string,
  input: {
    availableNow?: boolean;
    locationSharing?: boolean;
    serviceCenter?: { lat: number; lng: number };
    baseArea?: string;
  },
) {
  const w = findWorker(db, workerId);
  if (!w) throw new ActionError("Worker not found.");
  const nextOnline = input.availableNow ?? w.availableNow ?? w.availability?.online ?? true;
  const nextSharing = input.locationSharing ?? w.locationSharing ?? w.availability?.locationSharing ?? true;
  const nextCenter = input.serviceCenter && isValidCoords(input.serviceCenter) ? coarsenCoords(input.serviceCenter) : w.serviceCenter;
  const nextBaseArea = input.baseArea && AREAS.includes(input.baseArea) ? input.baseArea : w.baseArea;
  const nextAreas = nextBaseArea && !w.areas.includes(nextBaseArea) ? [...w.areas, nextBaseArea] : w.areas;
  const nextAvailability = {
    ...w.availability,
    online: nextOnline,
    locationSharing: nextSharing,
    updatedAt: now(),
    liveOffset: { dLat: 0, dLng: 0 },
  };

  if (LIVE_BACKEND) {
    return remoteAction("update_worker", {
      workerId,
      baseArea: nextBaseArea,
      areas: nextAreas,
      serviceCenter: nextCenter,
      availability: nextAvailability,
      // The server re-checks the whole profile on every update and refuses one without payout details.
      payout: w.payout,
    });
  }

  commit((d) => {
    requireActor(d, "worker", workerId);
    const target = findWorker(d, workerId);
    if (!target) throw new ActionError("Worker not found.");
    target.availableNow = nextOnline;
    target.locationSharing = nextSharing;
    if (nextCenter) target.serviceCenter = nextCenter;
    if (nextBaseArea) {
      target.baseArea = nextBaseArea;
      target.areas = nextAreas;
    }
    target.availability = nextAvailability;
  });
}

export function addPortfolioPhoto(workerId: string, p: Photo) {
  if (LIVE_BACKEND) return remoteAction("portfolio", { workerId, photo: p });
  commit((d) => {
    requireActor(d, "worker", workerId);
    findWorker(d, workerId)!.portfolio.unshift(p);
  });
}

// ── Admin actions ──────────────────────────────────────────────────────────

/** POST /admin/workers/:id/verification */
export function reviewVerification(
  workerId: string,
  approve: boolean,
  note: string,
  options?: { ghanaCardNumber?: string; docKind?: IdentityDocKind; documentNumber?: string; documentType?: string },
) {
  const cleanNote = note.trim();
  const docKind = options?.docKind;
  const rawNumber = (options?.documentNumber ?? options?.ghanaCardNumber ?? "").trim();
  let normalizedNumber = "";
  if (rawNumber) {
    if (!docKind || docKind === "ghana_card") {
      normalizedNumber = normalizeGhanaCard(rawNumber);
      if (!/^GHA-\d{9}-\d$/.test(normalizedNumber)) {
        throw new ActionError("Use the Ghana Card format GHA-123456789-0.");
      }
    } else if (docKind === "nia_slip") {
      normalizedNumber = rawNumber.toUpperCase().slice(0, 30);
    } else {
      normalizedNumber = normalizeAltDocumentNumber(rawNumber);
      if (!/^[A-Z0-9/-]{5,24}$/.test(normalizedNumber)) {
        throw new ActionError("Enter a valid document number (5–24 letters or numbers).");
      }
    }
  }
  if (LIVE_BACKEND) {
    return remoteAction("verify_worker", {
      workerId,
      approve,
      note: cleanNote,
      ...(docKind ? { docKind } : {}),
      ...(options?.documentType ? { documentType: options.documentType } : {}),
      ...(normalizedNumber ? { documentNumber: normalizedNumber, ...(docKind === "ghana_card" || !docKind ? { ghanaCardNumber: normalizedNumber } : {}) } : {}),
    });
  }
  commit((d) => {
    requireActor(d, "admin");
    const w = findWorker(d, workerId);
    if (!w) throw new ActionError("Worker not found.");
    if (approve) {
      if (w.verification === "verified") throw new ActionError("This worker is already verified.");
      const resolvedKind = docKind ?? w.ghanaCard?.docKind ?? "ghana_card";
      const docKey = normalizeDocNumber(normalizedNumber || w.ghanaCard?.number);
      if (docKey && d.workers.some((other) => other.id !== workerId && normalizeDocNumber(other.ghanaCard?.number) === docKey)) {
        throw new ActionError("This Ghana Card or ID number is already registered to another account.");
      }
      const hasPhotos = Boolean((w.ghanaCard?.frontPhoto && w.ghanaCard?.selfie) || (resolvedKind === "nia_slip" && w.ghanaCard?.selfie));
      const providerPassed =
        (w.ghanaCard?.provider === "persona" || w.ghanaCard?.provider === "didit") &&
        /^(approved|completed|passed)$/i.test(w.ghanaCard?.personaStatus ?? w.ghanaCard?.diditStatus ?? "");
      const isSimulated = w.ghanaCard?.documentType === "Simulated ID";
      const isOverride = !hasPhotos && !providerPassed && !isSimulated;
      if (isOverride && cleanNote.length < 10) {
        throw new ActionError("Add a short note (at least 10 characters) explaining how you verified this worker.");
      }
      const verifiedAt = now();
      const docLabel =
        options?.documentType ||
        w.ghanaCard?.documentType ||
        (resolvedKind === "ghana_card" && isOverride && !normalizedNumber ? "Admin manual check" : identityDocLabel(resolvedKind));
      w.ghanaCard = {
        ...(w.ghanaCard ?? { number: "Admin Verified ID", submittedAt: verifiedAt }),
        provider: providerPassed ? w.ghanaCard!.provider : "manual",
        docKind: resolvedKind,
        number: normalizedNumber || w.ghanaCard?.number || (resolvedKind === "nia_slip" ? "NIA Slip / Team Check" : "Admin Verified ID"),
        documentType: docLabel,
        submittedAt: w.ghanaCard?.submittedAt ?? verifiedAt,
        verifiedAt,
        verifiedByAdminId: d.session?.userId,
        manualOverride: isOverride ? true : undefined,
      };
      w.verification = "verified";
      w.verificationTier = verificationTierOf(w);
      w.verificationNote = cleanNote || "Verified by a Siesie admin.";
      notify(d, workerId, "You're verified. Your profile is now visible to customers.");
    } else {
      if (w.verification === "rejected") throw new ActionError("This submission has already been declined.");
      if (cleanNote.length < 10) throw new ActionError("Explain what the worker needs to correct.");
      w.verification = "rejected";
      w.verificationNote = cleanNote;
      notify(d, workerId, `Verification wasn't approved: ${cleanNote}. Update your documents and resubmit.`);
    }
  });
}

export async function resubmitVerification(
  workerId: string,
  documentNumber: string,
  documents?: {
    docKind?: IdentityDocKind;
    frontPhoto?: string;
    selfie?: string;
    momoNameConfirmed?: boolean;
    guarantorName?: string;
    guarantorPhone?: string;
  },
) {
  const docKind: IdentityDocKind = documents?.docKind ?? "ghana_card";
  let normalizedNumber = "";
  if (docKind === "ghana_card") {
    normalizedNumber = normalizeGhanaCard(documentNumber);
    if (!/^GHA-\d{9}-\d$/.test(normalizedNumber)) throw new ActionError("Use the Ghana Card format GHA-123456789-0.");
  } else if (docKind === "nia_slip") {
    normalizedNumber = documentNumber.trim().toUpperCase().slice(0, 30) || "NIA Slip / Team Check";
    if (!documents?.momoNameConfirmed) {
      throw new ActionError("Confirm that your payout Mobile Money account is registered in your own legal name.");
    }
    if (!documents?.selfie) throw new ActionError("Add a clear selfie so our team can verify you.");
  } else {
    normalizedNumber = normalizeAltDocumentNumber(documentNumber);
    if (!/^[A-Z0-9/-]{5,24}$/.test(normalizedNumber)) {
      throw new ActionError("Enter a valid document number (5–24 letters or numbers).");
    }
    if (docKind === "voter_id" && !documents?.momoNameConfirmed) {
      throw new ActionError("Confirm that your payout Mobile Money account is registered in your own legal name.");
    }
  }
  const guarantorPhone = documents?.guarantorPhone?.trim() ? normalizePhone(documents.guarantorPhone) : undefined;
  if (guarantorPhone && !/^0[235]\d{8}$/.test(guarantorPhone)) {
    throw new ActionError("Enter a valid Ghana mobile number for your guarantor.");
  }
  const guarantorName = documents?.guarantorName?.trim().slice(0, 100) || undefined;

  if (LIVE_BACKEND) {
    if (normalizeDocNumber(normalizedNumber)) {
      const check = await checkLiveSignup({ ghanaCardNumber: normalizedNumber });
      if (!check.ok) throw new ActionError(check.message || "This Ghana Card or ID number is already registered to another account.");
    }
    return remoteAction("resubmit_verification", {
      workerId,
      docKind,
      documentNumber: normalizedNumber,
      ...(docKind === "ghana_card" ? { ghanaCardNumber: normalizedNumber } : {}),
      ...(documents?.frontPhoto ? { frontPhoto: documents.frontPhoto } : {}),
      ...(documents?.selfie ? { selfie: documents.selfie } : {}),
      ...(documents?.momoNameConfirmed ? { momoNameConfirmed: true } : {}),
      ...(guarantorName ? { guarantorName } : {}),
      ...(guarantorPhone ? { guarantorPhone } : {}),
    });
  }
  commit((d) => {
    requireActor(d, "worker", workerId);
    const w = findWorker(d, workerId)!;
    if (w.verification !== "rejected" && w.verification !== "not_submitted") throw new ActionError("This submission is already under review.");
    const docNumber = normalizeDocNumber(normalizedNumber);
    if (docNumber && d.workers.some((other) => other.id !== workerId && normalizeDocNumber(other.ghanaCard?.number) === docNumber)) {
      throw new ActionError("This Ghana Card or ID number is already registered to another account.");
    }
    w.verification = "pending";
    w.verificationNote = undefined;
    w.ghanaCard = {
      ...(w.ghanaCard ?? {}),
      provider: "manual",
      docKind,
      documentType: identityDocLabel(docKind),
      frontPhoto: documents?.frontPhoto,
      selfie: documents?.selfie,
      momoNameConfirmed: documents?.momoNameConfirmed,
      guarantorName,
      guarantorPhone,
      manualOverride: undefined,
      number: normalizedNumber,
      submittedAt: now(),
    };
  });
}

/** POST /workers/:id/credentials — worker submits a trade license, business registration, or insurance document. */
export function submitCredential(
  workerId: string,
  input: { kind: CredentialKind; title: string; issuer?: string; reference?: string; photo?: string },
) {
  const title = input.title.trim();
  if (title.length < 3) throw new ActionError("Enter the certification or license name.");
  if (LIVE_BACKEND) {
    return remoteAction("submit_credential", {
      workerId,
      kind: input.kind,
      title,
      ...(input.issuer?.trim() ? { issuer: input.issuer.trim() } : {}),
      ...(input.reference?.trim() ? { reference: input.reference.trim() } : {}),
      ...(input.photo ? { photo: input.photo } : {}),
    });
  }
  commit((d) => {
    requireActor(d, "worker", workerId);
    const w = findWorker(d, workerId)!;
    const list = w.credentials ?? [];
    if (list.length >= 6) throw new ActionError("You can list up to 6 credentials.");
    const cred: ProCredential = {
      id: uid("cred"),
      kind: input.kind,
      title,
      ...(input.issuer?.trim() ? { issuer: input.issuer.trim() } : {}),
      ...(input.reference?.trim() ? { reference: input.reference.trim() } : {}),
      ...(input.photo ? { photo: input.photo } : {}),
      status: "pending",
      submittedAt: now(),
    };
    w.credentials = [cred, ...list];
  });
}

/** POST /admin/workers/:id/credentials — admin verifies or declines a submitted worker credential. */
export function reviewCredential(workerId: string, credentialId: string, approve: boolean, note = "") {
  const cleanNote = note.trim();
  if (!approve && cleanNote.length < 5) throw new ActionError("Add a short note explaining why this credential was declined.");
  if (LIVE_BACKEND) {
    return remoteAction("review_credential", { workerId, credentialId, approve, note: cleanNote });
  }
  commit((d) => {
    requireActor(d, "admin");
    const w = findWorker(d, workerId);
    if (!w) throw new ActionError("Worker not found.");
    const cred = (w.credentials ?? []).find((c) => c.id === credentialId);
    if (!cred) throw new ActionError("Credential not found.");
    cred.status = approve ? "verified" : "rejected";
    cred.verifiedAt = approve ? now() : undefined;
    cred.note = cleanNote || undefined;
    notify(
      d,
      workerId,
      approve ? `Your credential “${cred.title}” is now verified on your profile.` : `Your credential “${cred.title}” wasn't verified: ${cleanNote}`,
    );
  });
}

/**
 * Test builds only: an admin records each release by hand. Live payouts are sent
 * automatically; admins only retry failed ones (see retryPayout), or in manual mode
 * record the ones they sent (see recordPayout).
 */
export function releasePayout(jobId: string, transferRef: string) {
  if (LIVE_BACKEND) throw new Error("Live payouts are sent automatically through Paystack.");
  commit((d) => {
    requireActor(d, "admin");
    const job = mustJob(d, jobId);
    guard(job, ["confirmed"], "release");
    if (!job.payout || job.payout.status !== "queued") throw new ActionError("No payout is queued for this job.");
    if (!transferRef.trim() || d.jobs.some((j) => j.payout?.status === "sent" && j.payout.reference === transferRef)) throw new ActionError("A unique transfer reference is required.");
    job.payout!.status = "sent";
    job.payout!.sentAt = now();
    job.payout!.reference = transferRef;
    job.status = "closed";
    log(job, "admin", `Payout of ${money(job.payout!.net)} sent to ${job.payout!.destination}`);
    notify(d, job.workerId, `${money(job.payout!.net)} sent to ${job.payout!.destination} for “${job.title}”.`, jobId);
  });
}

/** Live: sends a failed payout back to Paystack under a new transfer reference. */
export async function retryPayout(jobId: string) {
  if (!LIVE_BACKEND) throw new Error("Test payouts are released by hand.");
  await retryLivePayout(jobId);
  await refreshSession();
}

/** Live with a Paystack Starter account: admins send each payout themselves. */
export const manualPayouts = (d: Db) => LIVE_BACKEND && d.settings.payoutMode !== "paystack";

/** Live, manual mode: records a payout an admin sent by MoMo or bank, with its transaction ID. */
export async function recordPayout(jobId: string, transactionId: string) {
  if (!LIVE_BACKEND) throw new Error("Test payouts are released by hand.");
  await recordLivePayout(jobId, transactionId.trim());
  await refreshSession();
}

/** POST /admin/disputes/:jobId/resolve. Live: refunds and payouts go through Paystack. */
export async function resolveDispute(jobId: string, toWorker: number, note: string, transferRef: string) {
  if (LIVE_BACKEND) {
    await resolveLiveDispute(jobId, round2(toWorker), note.trim());
    await refreshSession();
    return;
  }
  commit((d) => {
    requireActor(d, "admin");
    const job = mustJob(d, jobId);
    guard(job, ["disputed"], "resolve");
    const total = job.payment!.amount;
    if (!Number.isFinite(toWorker) || toWorker < 0 || toWorker > total) throw new ActionError("The worker allocation must be between zero and the held amount.");
    if (note.trim().length < 15) throw new ActionError("Explain the decision in at least 15 characters.");
    if (toWorker > 0 && (!transferRef.trim() || d.jobs.some((j) => j.payout?.status === "sent" && j.payout.reference === transferRef))) throw new ActionError("A unique transfer reference is required.");
    const w = round2(Math.min(Math.max(toWorker, 0), total));
    const c = round2(total - w);
    const outcome = c === 0 ? "release" : w === 0 ? "refund" : "split";
    job.dispute!.resolution = { outcome, toWorker: w, toCustomer: c, note: note.trim(), at: now() };
    if (w > 0) {
      queuePayout(d, job, w);
      job.payout!.status = "sent";
      job.payout!.sentAt = now();
      job.payout!.reference = transferRef;
    }
    if (c > 0) {
      job.refund = { reference: reference("RFD"), amount: c, destination: job.payment!.payer, at: now() };
    }
    job.status = "closed";
    const summary = outcome === "release" ? `full release of ${money(w)}` : outcome === "refund" ? `full refund of ${money(c)}` : `split ${money(w)} to worker, ${money(c)} refunded`;
    log(job, "admin", `Dispute resolved: ${summary}`);
    notify(d, job.customerId, `Your dispute on “${job.title}” is resolved: ${summary}.`, jobId);
    notify(d, job.workerId, `The dispute on “${job.title}” is resolved: ${summary}.`, jobId);
  });
}

/** PUT /admin/settings */
export function updateSettings(s: Settings) {
  if (LIVE_BACKEND) return remoteAction("settings", { ...s });
  commit((d) => {
    requireActor(d, "admin");
    if (!Number.isFinite(s.commissionPct) || s.commissionPct < 0 || s.commissionPct > 30) throw new ActionError("Set a commission between 0% and 30%.");
    if (!Number.isInteger(s.confirmWindowHours) || s.confirmWindowHours < 24 || s.confirmWindowHours > 168) throw new ActionError("Choose an inspection window from 24 to 168 whole hours.");
    d.jobs.forEach((job) => {
      if (job.quote && job.quote.commissionPct === undefined) job.quote.commissionPct = d.settings.commissionPct;
    });
    d.settings = { ...s };
  });
}

export function clearLiveState() {
  if (!LIVE_BACKEND) return;
  sessionGeneration++;
  db = emptyLiveDb();
  clearLiveImages();
  setSessionState({ ready: false, error: "" });
  listeners.forEach((fn) => fn());
  window.dispatchEvent(new Event("siesie:account-changed"));
}
async function remoteAction<T = void>(action: string, input: Record<string, unknown>): Promise<T> {
  const result = await liveAction<T>(action, input);
  if (liveRefresh) await liveRefresh.promise;
  await refreshSession();
  if (sessionState.error) window.dispatchEvent(new CustomEvent("siesie:error", { detail: "Your change was saved, but the latest details could not be loaded. Refresh to see them." }));
  return result;
}

// Prototype data written before the assistant existed: bookings waiting for the customer's
// check, and confirmed ones never rated, get their check-in. Runs last, once every helper
// above is defined.
if (!LIVE_BACKEND) {
  db.feedback ??= []; db.supportCases ??= []; db.assistant ??= []; db.savedPros ??= []; db.todos ??= []; db.reminders ??= [];
  const due = db.jobs.filter((j) => j.status === "completed" || (j.status === "confirmed" && !j.customerReview));
  for (const job of due.sort((a, b) => (a.completedAt ?? a.createdAt).localeCompare(b.completedAt ?? b.createdAt))) startFeedback(db, job);
}
