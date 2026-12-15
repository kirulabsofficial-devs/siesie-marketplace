import type { PayoutAccount, Worker } from "../data/types";
import { AREAS, BANKS, MOMO_NETWORKS, SERVICE_IDS } from "../config";
import { isValidCoords, isValidWorkingHours } from "./geo";
import { isValidGhanaMobile } from "../payments/paystack";

/** Stand-in numbers stored while an ID check runs or when an admin verifies manually: never a real document number. */
const ID_PLACEHOLDERS = new Set([
  "DIDITKYC",
  "DIDITVERIFIEDID",
  "PERSONAKYC",
  "PERSONAVERIFIEDID",
  "ADMINVERIFIEDID",
  "NIASLIPTEAMCHECK",
  "TEAMVIDEOCHECK",
]);

export function normalizePhone(raw?: string | null): string {
  const digits = (raw ?? "").replace(/\D/g, "");
  if (/^00233\d{9}$/.test(digits)) return `0${digits.slice(5)}`;
  if (/^233\d{9}$/.test(digits)) return `0${digits.slice(3)}`;
  return digits;
}

export function normalizeGhanaCard(raw?: string | null): string {
  return (raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, "")
    .replace(/^GHA-?(\d{9})-?(\d)$/, "GHA-$1-$2");
}

export function normalizeAltDocumentNumber(raw?: string | null): string {
  return (raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, "");
}

export function normalizeDocNumber(raw?: string | null): string {
  const norm = (raw ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  return !norm || ID_PLACEHOLDERS.has(norm) ? "" : norm;
}

export function normalizeEmail(raw?: string | null): string {
  return (raw ?? "").trim().toLowerCase();
}

export function normalizeName(raw?: string | null): string {
  return (raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function normalizePayoutKey(payout?: Partial<PayoutAccount> | null): string {
  if (!payout || typeof payout !== "object" || typeof payout.number !== "string") return "";
  if (payout.type === "momo") {
    const phone = normalizePhone(payout.number);
    return phone ? `momo:${phone}` : "";
  }
  if (payout.type === "bank") {
    const digits = payout.number.replace(/\D/g, "");
    return digits ? `bank:${(payout.bank ?? "").trim().toLowerCase()}:${digits}` : "";
  }
  return "";
}

export interface AccountFields { name: string; phone: string; email: string; area: string }
export type AccountErrors = Partial<Record<keyof AccountFields, string>>;

/** Profile photos: what the picker accepts, and the private bucket's own limit. */
export const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

/** One message per field, worded so the person knows what to type. The database checks the same rules. */
export function validateAccount(a: AccountFields, { emailRequired = false } = {}): AccountErrors {
  const errors: AccountErrors = {};
  const name = a.name.trim();
  if (name.length < 2 || name.length > 100) errors.name = "Enter your full name (2–100 characters).";
  if (!isValidGhanaMobile(a.phone)) errors.phone = "Enter a Ghana mobile number, like 024 123 4567.";
  const email = a.email.trim();
  if ((emailRequired || email) && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = "Enter an email address, like ama@example.com.";
  if (!AREAS.includes(a.area)) errors.area = "Choose your neighbourhood.";
  return errors;
}

export type ProfileFields = Pick<Worker, "name" | "phone" | "services" | "baseArea" | "areas" | "bio" | "pricing" | "availability" | "payout" | "yearsExperience" | "serviceRadiusKm" | "serviceCenter">;

export function validateWorkerProfile(p: ProfileFields): string | null {
  if (p.name.trim().length < 2) return "Add your full name.";
  if (!isValidGhanaMobile(p.phone)) return "Enter a valid Ghana mobile number.";
  if (!p.services.length || p.services.some((s) => !SERVICE_IDS.includes(s))) return "Choose at least one service.";
  if (p.services.length > 5) return "Choose up to 5 services.";
  if (!AREAS.includes(p.baseArea) || !p.areas.includes(p.baseArea) || p.areas.some((a) => !AREAS.includes(a))) return "Choose your base area and include it in your service areas.";
  if (p.serviceRadiusKm !== undefined && (!Number.isFinite(p.serviceRadiusKm) || p.serviceRadiusKm < 1 || p.serviceRadiusKm > 100)) return "Choose an operating radius between 1 km and 100 km.";
  if (p.serviceCenter !== undefined && !isValidCoords(p.serviceCenter)) return "Choose a valid service location.";
  if (p.bio.trim().length < 20) return "Describe your work in at least 20 characters.";
  if (!Number.isInteger(p.yearsExperience) || p.yearsExperience < 0 || p.yearsExperience > 60) return "Enter experience between 0 and 60 years.";
  if (![p.pricing.from, p.pricing.to].every((v) => Number.isFinite(v) && v >= 0.01 && v <= 1_000_000) || p.pricing.to < p.pricing.from) return "Set a valid price range with the upper price at least the starting price.";
  if (!p.pricing.unit.trim()) return "Add a pricing unit, such as per job or per m².";
  if (!p.availability.days.length || p.availability.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return "Choose at least one working day.";
  if (p.availability.hours !== undefined && !isValidWorkingHours(p.availability.hours)) return "Set working hours with the finish time after the start time.";
  if (p.payout.name.trim().length < 2) return "Add the payout account holder's name.";
  if (p.payout.type === "momo") {
    if (!Object.hasOwn(MOMO_NETWORKS, p.payout.network) || !isValidGhanaMobile(p.payout.number)) return "Choose a mobile money network and valid payout number.";
  } else if (!BANKS.includes(p.payout.bank) || !/^\d{6,20}$/.test(p.payout.number)) return "Choose a bank and enter a 6–20 digit account number.";
  return null;
}
