import type { Db, ReferredWorkerSummary, Worker } from "../data/types";

export const WORKER_REFERRAL_TARGET = 3;

const PENDING_WORKER_REF_KEY = "siesie.worker.ref.v1";

/** Tidies an invite code: a pro's (PRO-XXXXXX) or a Partner Manager's (PM-XXXXXX). Empty if it's neither. */
export function normalizeWorkerReferralCode(raw: string | null | undefined): string {
  const cleaned = String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "");
  if (/^PRO-[A-Z0-9]{4,12}$/.test(cleaned)) return cleaned;
  const compact = cleaned.match(/^PRO([A-Z0-9]{4,12})$/);
  if (compact) return `PRO-${compact[1]}`;
  const partner = cleaned.replaceAll("-", "").match(/^PM([A-Z0-9]{6})$/);
  if (partner) return `PM-${partner[1]}`;
  return "";
}

/** Whether an invite code belongs to a Partner Manager rather than another pro. */
export const isPartnerCode = (code: string) => code.startsWith("PM-");

/** A Partner Manager's invite link: the same sign-up page, with their code. */
export const partnerInviteUrl = (code: string) => appUrl(`/join?ref=${encodeURIComponent(code)}`);

export function partnerInviteWhatsAppUrl(code: string, businessName: string): string {
  const message = `Find more work on Siesie, the app for home services in Ghana. Customers book you, and your pay goes straight to your MoMo or bank. It is free to join. Sign up with this link: ${partnerInviteUrl(code)} (${businessName}, Siesie Partner Manager, code ${code})`;
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

/** Deterministic worker referral code fallback for prototype accounts without a server-assigned code. */
export function workerReferralCode(worker: Pick<Worker, "id" | "referralCode">): string {
  const existing = normalizeWorkerReferralCode(worker.referralCode);
  if (existing) return existing;
  const core = worker.id
    .replace(/^w_/i, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase();
  const padded = (core + "SIESIE").slice(0, 6);
  return `PRO-${padded}`;
}

export function isHashRouterMode(): boolean {
  return import.meta.env.VITE_HASH_ROUTER === "1";
}

function appUrl(path: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "https://siesie.app";
  const base = import.meta.env.BASE_URL && import.meta.env.BASE_URL !== "/" ? import.meta.env.BASE_URL.replace(/\/$/, "") : "";
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return isHashRouterMode() ? `${origin}${base}/#${cleanPath}` : `${origin}${base}${cleanPath}`;
}

/** Public storefront URL encoded into the worker's personal QR code. */
export function workerStorefrontUrl(workerId: string): string {
  return appUrl(`/workers/${encodeURIComponent(workerId)}`);
}

/** Worker referral invite URL for bringing other workers onto Siesie. */
export function workerInviteUrl(worker: Pick<Worker, "id" | "referralCode">): string {
  return appUrl(`/join?ref=${encodeURIComponent(workerReferralCode(worker))}`);
}

/** Persists a `?ref=` worker invite code so it survives OAuth or email confirmation redirects. */
export function savePendingWorkerReferral(raw: string | null | undefined): string {
  const code = normalizeWorkerReferralCode(raw);
  if (!code) return "";
  try {
    window.localStorage.setItem(PENDING_WORKER_REF_KEY, code);
  } catch {
    // Ignore storage errors in restricted browsing contexts.
  }
  return code;
}

/** Reads the pending worker referral code from URL search params or localStorage. */
export function getPendingWorkerReferral(search?: string | URLSearchParams): string {
  if (search) {
    const params = typeof search === "string" ? new URLSearchParams(search) : search;
    const fromUrl = normalizeWorkerReferralCode(params.get("ref"));
    if (fromUrl) {
      savePendingWorkerReferral(fromUrl);
      return fromUrl;
    }
  }
  try {
    return normalizeWorkerReferralCode(window.localStorage.getItem(PENDING_WORKER_REF_KEY));
  } catch {
    return "";
  }
}

export function clearPendingWorkerReferral(): void {
  try {
    window.localStorage.removeItem(PENDING_WORKER_REF_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export interface WorkerReferralStatus {
  code: string;
  inviteUrl: string;
  storefrontUrl: string;
  count: number;
  target: number;
  remaining: number;
  unlocked: boolean;
  referredWorkers: ReferredWorkerSummary[];
}

/** Computes a worker's referral progress from server-provided fields (live) or local workers list (prototype). */
export function getWorkerReferralStatus(worker: Worker, db?: Db): WorkerReferralStatus {
  const code = workerReferralCode(worker);
  const localReferred: ReferredWorkerSummary[] = db
    ? db.workers
        .filter((other) => other.id !== worker.id && other.referredByWorkerId === worker.id)
        .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt))
        .map((other) => ({
          id: other.id,
          name: other.name,
          joinedAt: other.joinedAt,
          verification: other.verification,
        }))
    : [];

  const referredWorkers = worker.referredWorkers ?? localReferred;
  const count = typeof worker.referralCount === "number" ? worker.referralCount : referredWorkers.length;
  const remaining = Math.max(0, WORKER_REFERRAL_TARGET - count);

  return {
    code,
    inviteUrl: workerInviteUrl(worker),
    storefrontUrl: workerStorefrontUrl(worker.id),
    count,
    target: WORKER_REFERRAL_TARGET,
    remaining,
    unlocked: count >= WORKER_REFERRAL_TARGET,
    referredWorkers,
  };
}

export function workerInviteWhatsAppUrl(worker: Pick<Worker, "id" | "name" | "referralCode">): string {
  const link = workerInviteUrl(worker);
  const code = workerReferralCode(worker);
  const message = `Join me on Siesie to get verified home-service jobs and direct payouts. Sign up as a worker with my link: ${link} (Code: ${code})`;
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

export function workerStorefrontWhatsAppUrl(worker: Pick<Worker, "id" | "name">, primaryServiceLabel: string): string {
  const link = workerStorefrontUrl(worker.id);
  const trade = primaryServiceLabel ? ` (${primaryServiceLabel})` : "";
  const message = `Book me directly on Siesie — ${worker.name}${trade}: ${link}`;
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}
