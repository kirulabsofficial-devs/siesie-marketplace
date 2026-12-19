import { BRAND } from "../config";
import type { PartnerApplicationInput } from "../data/partners";
import { normalizePhone } from "./validation";

/*
 * Applying as a Partner Manager, one question at a time (/partner/apply). What each step asks,
 * when it is answered, and the draft. The screens are in pages/partner/PartnerApply.tsx; the
 * database checks it all again (siesie_apply_partner).
 */

export const APPLY_STEPS = ["you", "business", "place", "workers", "send"] as const;
export type ApplyStep = (typeof APPLY_STEPS)[number];
export type ApplyErrors = Partial<Record<keyof PartnerApplicationInput, string>>;

export interface ApplyDraft extends PartnerApplicationInput {
  /** One key per application: a resend after a dropped connection is recognised, never doubled. */
  clientId: string;
  /** Steps finished with Next. */
  done: ApplyStep[];
}

export const emptyApplication = (start: Partial<ApplyDraft> = {}): ApplyDraft => ({
  name: "", email: "", phone: "", businessName: "", registered: true, registrationNo: "", city: "Accra", area: "", workersKnown: "", note: "",
  hasOffice: false, hasSmartphone: false, freeForWorkers: false, clientId: crypto.randomUUID(), done: [], ...start,
});

/** What still needs fixing on one step: the checks the database makes, worded for the field they belong to. */
export function applyErrors(step: ApplyStep, d: PartnerApplicationInput): ApplyErrors {
  const e: ApplyErrors = {};
  if (step === "you") {
    if (d.name.trim().length < 2) e.name = "Add your full name.";
    if (!/^0[2-9]\d{8}$/.test(normalizePhone(d.phone))) e.phone = "Enter a Ghana phone number, like 024 123 4567.";
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(d.email.trim())) e.email = "Enter a valid email address, like ama@example.com.";
  } else if (step === "business") {
    if (d.businessName.trim().length < 2) e.businessName = "Add the name of your business or shop.";
    if (!d.registered) return e;
    const reg = d.registrationNo.replace(/[^A-Za-z0-9/-]/g, "");
    if (reg.length < 6 || reg.length > 30 || !/\d/.test(reg)) e.registrationNo = "Enter your business TIN or registration number.";
  } else if (step === "place") {
    if (d.area.trim().length < 2) e.area = "Add the area or district you would cover.";
    if (!d.hasOffice) e.hasOffice = "Partner Managers need an office or shop in their area.";
  } else if (step === "send") {
    if (!d.hasSmartphone) e.hasSmartphone = "Partner Managers need a smartphone with internet.";
    if (!d.freeForWorkers) e.freeForWorkers = "Please agree to this before you send.";
  }
  return e;
}
export const applyReady = (step: ApplyStep, d: ApplyDraft) => d.done.includes(step) && !Object.keys(applyErrors(step, d)).length;

/** The answers alone, as the database takes them. */
export function toApplication({ clientId: _c, done: _d, ...input }: ApplyDraft): PartnerApplicationInput {
  return input.registered ? input : { ...input, registrationNo: "" };
}

/** A WhatsApp chat with this number, with the first message written. Takes 024… and +233… alike. */
export const whatsAppChat = (number: string, message: string) =>
  `https://wa.me/${number.replace(/\D/g, "").replace(/^0/, "233")}?text=${encodeURIComponent(message)}`;

/** An applicant asking Siesie to verify them. */
export const verifyMeUrl = (who?: { name: string; phone: string; registered: boolean }) => whatsAppChat(BRAND.supportWhatsApp, who
  ? `Hello Siesie, I have applied to be a Partner Manager. My name is ${who.name} and my phone number is ${who.phone}.${who.registered ? "" : " I don't have a business certificate."} Please verify me here.`
  : "Hello Siesie, I have applied to be a Partner Manager. Please verify me here.");

// ── The draft ──────────────────────────────────────────────────────────────

const KEY = "siesie.partner-apply.v1";

/**
 * Kept in this tab only, because it names a person and their business: a reload, or looking up the
 * TIN in another app, loses nothing, and closing the tab removes it from a shared phone.
 */
export function saveApplication(d: ApplyDraft) {
  try { sessionStorage.setItem(KEY, JSON.stringify(d)); } catch { /* the answers still hold while the page is open */ }
}
export function loadApplication(): Partial<ApplyDraft> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Partial<ApplyDraft> | null;
    return saved ? { ...saved, done: (saved.done ?? []).filter((s) => APPLY_STEPS.includes(s)) } : {};
  } catch { return {}; }
}
export function clearApplication() {
  try { sessionStorage.removeItem(KEY); } catch { /* nothing was stored */ }
}
