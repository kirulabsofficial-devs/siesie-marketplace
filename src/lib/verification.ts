import type { Tone } from "../components/Toast";

/**
 * What to tell a professional after the server has checked their Didit session.
 *
 * Only the server's answer counts: "verified" is shown when, and only when, the server has
 * fetched Didit's decision and marked the account verified. Starting a session, or coming
 * back from Didit, is never reported as success on its own.
 */
export function verificationMessage(result: { verification: string; diditStatus?: string | null }): { text: string; tone: Tone } {
  if (result.verification === "verified") return { text: "You're verified. Your profile is now live for customers.", tone: "success" };
  const status = (result.diditStatus ?? "").trim().toLowerCase();
  if (result.verification === "rejected" || status === "declined") {
    return { text: "Didit couldn't verify your ID. Start a new check with a clear photo of your ID and a well-lit selfie.", tone: "error" };
  }
  if (status === "expired" || status === "abandoned") return { text: "That Didit check expired before it was finished. Start a new one.", tone: "error" };
  if (status === "in review") return { text: "Didit is reviewing your ID. This usually takes a few minutes. We'll let you know when it's done.", tone: "info" };
  if (status === "in progress") return { text: "Your Didit check isn't finished yet. Complete it on your phone, then check again.", tone: "info" };
  if (status === "not started" || !status) return { text: "You haven't finished the Didit check yet. Tap Continue verification to pick it up.", tone: "info" };
  return { text: `Didit says: ${result.diditStatus}. Finish the check, then try again.`, tone: "info" };
}

/** Said before anyone starts, so a desktop user isn't surprised by Didit's QR code. */
export const DIDIT_BEFORE_YOU_START =
  "Didit asks for a photo of your Ghana Card or passport and a live selfie, and takes about three minutes. On a computer, Didit shows a QR code: scan it to finish on your phone, which needs a camera.";
