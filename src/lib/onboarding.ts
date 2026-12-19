import { AREAS, BANKS, CREDENTIAL_KINDS, MOMO_NETWORKS, SERVICES } from "../config";
import { LIVE_BACKEND } from "../data/runtime";
import type { CredentialKind, MomoNetwork, PayoutAccount, ServiceId } from "../data/types";
import { isValidGhanaMobile } from "../payments/paystack";
import { areaCoords, areasWithinRadius, DEFAULT_SERVICE_RADIUS_KM, type GeoPoint } from "./geo";
import { normalizePhone, type ProfileFields } from "./validation";

/*
 * Signing up as a worker, one question at a time (/join). This file holds what each step
 * asks, when it is answered, and the draft kept on the device so leaving half-way loses
 * nothing. The screens are in pages/worker/WorkerOnboarding.tsx; the server checks it all again.
 */

/** "you" is asked only when the account doesn't already have a name and a phone number. */
export const STEPS = ["you", "work", "area", "experience", "price", "certificates", "payout", "review"] as const;
export type StepId = (typeof STEPS)[number];

export const MAX_SERVICES = 5;
export const MIN_BIO = 20;
export const MAX_CERTIFICATES = 3;

/** Numbers are kept as typed, so an empty box stays empty instead of turning into a 0 nobody chose. */
export interface Draft {
  name: string;
  phone: string;
  services: ServiceId[];
  baseArea: string;
  serviceCenter?: GeoPoint;
  radiusKm: number;
  years: string;
  bio: string;
  priceMode: "quote" | "fixed";
  from: string;
  to: string;
  payoutType: "momo" | "bank";
  /** Left undefined until the person changes them: they follow the phone number and name given earlier. */
  network?: MomoNetwork;
  momoNumber?: string;
  payoutName?: string;
  bank: string;
  accountNumber: string;
  referralCode: string;
  /** Steps finished with Next. */
  done: StepId[];
  /** A certificate photo was added before the page was closed, and has to be added again. */
  photosGone?: boolean;
}

export interface Certificate { id: string; photo: string; kind: CredentialKind; title: string }
export type StepErrors = Partial<Record<"name" | "phone" | "services" | "baseArea" | "years" | "bio" | "from" | "to" | "number" | "payoutName", string>>;

export const emptyDraft = (start: Partial<Draft>): Draft => ({
  name: "", phone: "", services: [], baseArea: "", radiusKm: DEFAULT_SERVICE_RADIUS_KM, years: "", bio: "",
  priceMode: "quote", from: "", to: "", payoutType: "momo", bank: BANKS[0], accountNumber: "", referralCode: "", done: [],
  ...start,
});

export const knowsPerson = (p: Pick<Draft, "name" | "phone">) => p.name.trim().length >= 2 && isValidGhanaMobile(p.phone);

const networkOf = (number: string) =>
  (Object.keys(MOMO_NETWORKS) as MomoNetwork[]).find((id) => MOMO_NETWORKS[id].prefixes.includes(normalizePhone(number).slice(0, 3))) ?? "mtn";

/** Where the money goes, filled in from the phone number and name until the person says otherwise. */
export function payoutOf(d: Draft): PayoutAccount {
  const name = d.payoutName ?? d.name;
  if (d.payoutType === "bank") return { type: "bank", bank: d.bank, number: d.accountNumber, name };
  const number = d.momoNumber ?? d.phone;
  return { type: "momo", network: d.network ?? networkOf(number), number, name };
}

/** A worker covers their base and every area within the distance they'll travel. */
export function areasCovered(d: Pick<Draft, "baseArea" | "serviceCenter" | "radiusKm">): string[] {
  const center = d.serviceCenter ?? areaCoords(d.baseArea);
  return [...new Set([d.baseArea, ...(center ? areasWithinRadius(center, d.radiusKm) : [])])].filter(Boolean);
}

/** What still needs fixing on one step, worded so the person knows what to do. */
export function stepErrors(step: StepId, d: Draft): StepErrors {
  const e: StepErrors = {};
  if (step === "you") {
    if (d.name.trim().length < 2) e.name = "Add your full name.";
    if (!isValidGhanaMobile(d.phone)) e.phone = "Enter a Ghana mobile number, like 024 123 4567.";
  } else if (step === "work") {
    if (!d.services.length) e.services = "Choose at least one service.";
  } else if (step === "area") {
    if (!AREAS.includes(d.baseArea)) e.baseArea = "Choose the area you work from.";
  } else if (step === "experience") {
    if (!/^\d{1,2}$/.test(d.years) || Number(d.years) > 60) e.years = "Enter your years of experience, from 0 to 60.";
    if (d.bio.trim().length < MIN_BIO) e.bio = `Write a little more: at least ${MIN_BIO} characters.`;
  } else if (step === "price") {
    const from = Number(d.from), to = Number(d.to);
    const ok = (text: string, n: number) => text.trim() !== "" && Number.isFinite(n) && n >= 1 && n <= 1_000_000;
    if (!ok(d.from, from)) e.from = d.priceMode === "fixed" ? "Enter your rate in cedis." : "Enter your lowest price in cedis.";
    if (d.priceMode === "quote") {
      if (!ok(d.to, to)) e.to = "Enter your highest price in cedis.";
      else if (!e.from && to < from) e.to = "This should be more than your lowest price.";
    }
  } else if (step === "payout") {
    const p = payoutOf(d);
    if (p.type === "momo" && !isValidGhanaMobile(p.number)) e.number = "Enter a mobile money number, like 024 123 4567.";
    if (p.type === "bank" && !/^\d{6,20}$/.test(p.number)) e.number = "Enter an account number of 6 to 20 digits.";
    if (p.name.trim().length < 2) e.payoutName = "Add the name on the account.";
  }
  return e;
}
export const stepReady = (step: StepId, d: Draft) => d.done.includes(step) && !Object.keys(stepErrors(step, d)).length;

/** The answers in the shape the server takes. The rest (working days, map settings) starts with sensible defaults, changed later under Your profile. */
export function toProfile(d: Draft): ProfileFields {
  const payout = payoutOf(d);
  const from = Number(d.from);
  return {
    name: d.name.trim(),
    phone: normalizePhone(d.phone),
    services: d.services,
    baseArea: d.baseArea,
    areas: areasCovered(d),
    serviceRadiusKm: d.radiusKm,
    ...(d.serviceCenter ? { serviceCenter: d.serviceCenter } : {}),
    bio: d.bio.trim(),
    yearsExperience: Number(d.years),
    pricing: { mode: d.priceMode, from, to: d.priceMode === "fixed" ? from : Number(d.to), unit: "per job" },
    availability: { days: [1, 2, 3, 4, 5], note: "", online: true, locationSharing: true },
    payout: payout.type === "momo" ? { ...payout, number: normalizePhone(payout.number), name: payout.name.trim() } : { ...payout, name: payout.name.trim() },
  };
}

const article = (word: string) => (/^[aeiou]/i.test(word) ? "an" : "a");
const midSentence = (label: string) => (/^[A-Z]{2}/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1));

/** A first line about themselves, made only of what they have already told us, for them to change. */
export function firstLine(d: Draft): string {
  const [main, ...others] = d.services;
  if (!main) return "";
  const trade = midSentence(SERVICES[main].worker);
  const years = Number(d.years);
  const also = others.map((s) => midSentence(SERVICES[s].label));
  const list = also.length > 1 ? `${also.slice(0, -1).join(", ")} and ${also.at(-1)}` : also[0];
  return `I'm ${article(trade)} ${trade}${d.baseArea && d.baseArea !== "Other" ? ` based in ${d.baseArea}` : ""}${years > 0 ? ` with ${years} ${years === 1 ? "year" : "years"} of experience` : ""}.${list ? ` I also do ${list}.` : ""}`;
}

/** The certificate this trade most often has. Only a starting choice. */
export const likelyCertificate = (d: Draft): CredentialKind => (d.services[0] === "electrical" ? "energy_commission" : "nvti_cotvet");
export const certificateTitle = (c: Certificate) => (c.title.trim().length >= 3 ? c.title.trim() : CREDENTIAL_KINDS[c.kind].label);

// ── The draft kept on this device ──────────────────────────────────────────

const KEY = "siesie.join.v1";
const KEEP_FOR = 14 * 24 * 3600_000;

/**
 * Saved after every change, for this account only, and dropped after two weeks. Payment
 * numbers and certificate photos are never written to the device; nor is the phone number
 * in the live app, where the account already has it.
 */
export function saveDraft(owner: string, d: Draft, hasPhotos: boolean) {
  const { momoNumber: _m, accountNumber: _a, phone, ...answers } = d;
  // With photos added, coming back reopens the certificate step instead of quietly losing them.
  const rest = hasPhotos ? { ...answers, done: d.done.filter((s) => s !== "certificates"), photosGone: true } : answers;
  try { localStorage.setItem(KEY, JSON.stringify({ owner, at: Date.now(), draft: { ...rest, ...(LIVE_BACKEND ? {} : { phone }) } })); }
  catch { /* storage may be off: the answers still hold while the page is open */ }
}
export function loadDraft(owner: string): Partial<Draft> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { owner: string; at: number; draft: Partial<Draft> } | null;
    if (!saved || saved.owner !== owner || Date.now() - saved.at > KEEP_FOR) return {};
    const d = saved.draft;
    return {
      ...d,
      services: (d.services ?? []).filter((s) => s in SERVICES).slice(0, MAX_SERVICES),
      done: (d.done ?? []).filter((s) => STEPS.includes(s)),
    };
  } catch { return {}; }
}
export function clearDraft() {
  try { localStorage.removeItem(KEY); } catch { /* nothing was stored */ }
}
