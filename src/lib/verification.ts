import type { Tone } from "../components/Toast";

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
  ? "Our ID check is in test mode, so Persona's page will say it's a test. Have your phone ready, but don't use your real ID: any photo works. Our team then confirms who you are before your profile goes live."
  : "Persona checks your Ghana Card or passport and a selfie. It takes about three minutes; have your phone ready.";
