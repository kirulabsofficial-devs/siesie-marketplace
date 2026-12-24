import type { IdentityDocKind, ProCredential, VerificationTier, Worker } from "../data/types";

export const IDENTITY_DOC_OPTIONS: Array<{
  kind: IdentityDocKind;
  label: string;
  numberLabel: string;
  placeholder: string;
  needsFrontPhoto: boolean;
  hint: string;
}> = [
    {
      kind: "ghana_card",
      label: "Ghana Card (Citizen or Non-Citizen)",
      numberLabel: "Ghana Card number",
      placeholder: "GHA-123456789-0",
      needsFrontPhoto: true,
      hint: "Format: GHA-123456789-0. You'll take a photo of the front of the card.",
    },
    {
      kind: "passport",
      label: "Passport (Ghanaian or resident ECOWAS/foreign)",
      numberLabel: "Passport number",
      placeholder: "e.g. G1234567",
      needsFrontPhoto: true,
      hint: "You'll take a photo of the page with your picture on it.",
    },
    {
      kind: "drivers_license",
      label: "Driver's License (DVLA)",
      numberLabel: "License number",
      placeholder: "e.g. DL-12345678",
      needsFrontPhoto: true,
      hint: "You'll take a photo of the front of your DVLA license.",
    },
    {
      kind: "voter_id",
      label: "Voter ID (with registered MoMo match)",
      numberLabel: "Voter ID number",
      placeholder: "10-digit Voter ID",
      needsFrontPhoto: true,
      hint: "You'll take a photo of your Voter ID and confirm your payout MoMo is in your own name.",
    },
    {
      kind: "nia_slip",
      label: "NIA Slip / No card yet (Team video check)",
      numberLabel: "NIA Slip / PIN reference (optional)",
      placeholder: "Optional slip number",
      needsFrontPhoto: false,
      hint: "Add a photo of your NIA slip if you have one. Our team confirms your MoMo name and does a 2-minute WhatsApp video check.",
    },
  ];

export function identityDocLabel(kind?: IdentityDocKind): string {
  return IDENTITY_DOC_OPTIONS.find((o) => o.kind === kind)?.label.split(" (")[0] ?? "Government ID";
}

/** Resolves the honest public verification tier for any verified worker. */
export function verificationTierOf(worker: Pick<Worker, "verification" | "verificationTier" | "ghanaCard">): VerificationTier {
  if (worker.verificationTier) return worker.verificationTier;
  const doc = worker.ghanaCard;
  if (!doc) return "ghana_card";
  const docType = (doc.documentType ?? "").toLowerCase();
  if (doc.docKind === "nia_slip" || doc.manualOverride || ["nia slip / team check", "admin manual check", "team video check"].includes(docType)) {
    return "vetted";
  }
  if (doc.docKind === "passport" || doc.docKind === "drivers_license" || doc.docKind === "voter_id" || /(passport|driver|voter)/.test(docType)) {
    return "id";
  }
  return "ghana_card";
}

/** Honest user-facing badge copy matching how the worker was actually checked. */
export function verificationBadgeLabel(worker?: Pick<Worker, "verification" | "verificationTier" | "ghanaCard"> | null): string {
  if (!worker || worker.verification !== "verified") return "Verified";
  const tier = verificationTierOf(worker);
  if (tier === "vetted") return "Vetted by Siesie";
  if (tier === "id") return "ID verified";
  return "Ghana Card verified";
}

export function verifiedCredentials(worker?: Pick<Worker, "credentials"> | null): ProCredential[] {
  return (worker?.credentials ?? []).filter((c) => c.status === "verified");
}

export function isCertifiedPro(worker?: Pick<Worker, "credentials"> | null): boolean {
  return verifiedCredentials(worker).length > 0;
}

/**
 * Whether a worker can send Siesie's ID check now: before their first check, after one was declined, or
 * while a Persona check they started before Siesie had its own was never finished. The server holds the same rule.
 */
type IdentityCard = { provider?: string; personaStatus?: string; diditStatus?: string; frontPhoto?: string; selfie?: string; docKind?: string; liveness?: { method?: string } };

/** Can this worker send their ID now? Yes if they never have, were sent back, or signed up and haven't sent it yet. */
export function canSendIdentity(w: { verification: string; ghanaCard?: IdentityCard }) {
  if (w.verification === "not_submitted" || w.verification === "rejected") return true;
  const card = w.ghanaCard;
  return w.verification === "pending" && !identityWithTeam(w)
    && !/^(completed|needs_review|approved|passed)$/i.test(card?.personaStatus ?? card?.diditStatus ?? "");
}

/** A Persona check from before Siesie had its own, finished and waiting for an admin to decide. */
export function awaitingReview(worker: { verification: string; ghanaCard?: { personaStatus?: string } }) {
  return worker.verification === "pending" && /^(needs_review|completed)$/.test(worker.ghanaCard?.personaStatus ?? "");
}

/** A Persona test check that passed: nobody's ID was read, so an admin has to confirm who this is. */
export function simulatedCheckWaiting(worker: { verification: string; ghanaCard?: { personaStatus?: string; documentType?: string } }) {
  return awaitingReview(worker) && worker.ghanaCard?.documentType === "Simulated ID";
}

/** Sent for review and waiting: the photos are with Siesie's team. Every way of sending includes a selfie. */
export function identityWithTeam(w: { verification: string; ghanaCard?: IdentityCard }) {
  return w.verification === "pending" && Boolean(w.ghanaCard?.selfie);
}

/**
 * Nobody did the face check on the phone (a video call instead, an NIA slip, or an older ID-and-selfie
 * submission), so an admin video-calls them first and says when in the note. The server has the same rule.
 */
export function needsVideoCall(w: { ghanaCard?: IdentityCard }) {
  const card = w.ghanaCard;
  return Boolean(card?.selfie) && (card?.docKind === "nia_slip" || card?.liveness?.method !== "camera");
}

export const VIDEO_CALL_NOTE = "Say when you did the WhatsApp video call, in a short note (at least 10 characters).";

/** One line, said before anyone starts, so nobody is caught without their ID or a phone camera. */
export const ID_CHECK_NOTE = "Have your ID with you. You'll take a photo of it, then do a quick face check with your phone's camera.";
