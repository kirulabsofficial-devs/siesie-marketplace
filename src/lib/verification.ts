import type { Tone } from "../components/Toast";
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
      hint: "Format: GHA-123456789-0. Upload a clear front photo and a selfie.",
    },
    {
      kind: "passport",
      label: "Passport (Ghanaian or resident ECOWAS/foreign)",
      numberLabel: "Passport number",
      placeholder: "e.g. G1234567",
      needsFrontPhoto: true,
      hint: "Upload the photo page of your valid passport and a selfie.",
    },
    {
      kind: "drivers_license",
      label: "Driver's License (DVLA)",
      numberLabel: "License number",
      placeholder: "e.g. DL-12345678",
      needsFrontPhoto: true,
      hint: "Upload the front of your valid DVLA license and a selfie.",
    },
    {
      kind: "voter_id",
      label: "Voter ID (with registered MoMo match)",
      numberLabel: "Voter ID number",
      placeholder: "10-digit Voter ID",
      needsFrontPhoto: true,
      hint: "Upload your Voter ID, a selfie, and confirm your payout MoMo matches your legal name.",
    },
    {
      kind: "nia_slip",
      label: "NIA Slip / No card yet (Team video check)",
      numberLabel: "NIA Slip / PIN reference (optional)",
      placeholder: "Optional slip number",
      needsFrontPhoto: false,
      hint: "Upload a selfie (plus NIA slip if you have it). Our team confirms your registered MoMo name and runs a 2-minute WhatsApp video check.",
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
 * What to tell a professional after the server has checked their Persona inquiry.
 *
 * Only the server's answer counts: "verified" is shown when, and only when, the server has
 * fetched the inquiry from Persona and marked the account verified. Starting a check, or coming
 * back from Persona, is never reported as success on its own.
 */
export function verificationMessage(result: { verification: string; status?: string | null }): { text: string; tone: Tone } {
  if (result.verification === "verified") return { text: "You're verified. Your profile is now live for customers.", tone: "success" };
  const status = (result.status ?? "").trim().toLowerCase();
  if (status === "expired") return { text: "That ID check expired before it was finished. Start a new one.", tone: "error" };
  if (result.verification === "rejected" || status === "declined" || status === "failed") {
    return { text: "Your ID couldn't be verified. Try again with a clear photo of your ID and a well-lit selfie.", tone: "error" };
  }
  if (status === "completed" || status === "needs_review" || status === "approved") {
    return { text: "Thanks. Your ID is being reviewed, and we'll let you know when it's done.", tone: "info" };
  }
  if (status === "pending") return { text: "Your ID check isn't finished yet. Complete it, then check again.", tone: "info" };
  return { text: "You haven't finished your ID check yet. Tap Verify to pick it up.", tone: "info" };
}

/**
 * Persona decides a few seconds after someone finishes ("completed", then "approved" or "declined"),
 * often just after they land back on Siesie. Asks again for a short while before calling it a review.
 */
export async function settledCheck<T extends { verification: string; status?: string | null }>(
  check: () => Promise<T>,
  { tries = 6, waitMs = 2000 }: { tries?: number; waitMs?: number } = {},
): Promise<T> {
  let result = await check();
  for (let i = 1; i < tries && result.verification === "pending" && result.status === "completed"; i++) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    result = await check();
  }
  return result;
}

/** True while the server uses a Persona sandbox key. Set to false together with the live key. */
export const PERSONA_SIMULATED = true;

/** Finished on Persona's side, and waiting for someone to decide. */
export function awaitingReview(worker: { verification: string; ghanaCard?: { personaStatus?: string } }) {
  return worker.verification === "pending" && /^(needs_review|completed)$/.test(worker.ghanaCard?.personaStatus ?? "");
}

/** A simulated check that passed: nobody's ID was read, so an admin has to confirm who this is. */
export function simulatedCheckWaiting(worker: { verification: string; ghanaCard?: { personaStatus?: string; documentType?: string } }) {
  return awaitingReview(worker) && worker.ghanaCard?.documentType === "Simulated ID";
}

/** One line, said before anyone starts, so nobody is caught without a phone camera. */
export const ID_CHECK_NOTE = PERSONA_SIMULATED
  ? "Our ID check is in test mode, so Persona's page will say it's a test. Have your phone ready, or use a Passport, Driver's License, Voter ID, or team check below."
  : "Persona checks your Ghana Card or passport and a selfie in ~3 minutes — have your phone ready, or use an alternate ID below.";
