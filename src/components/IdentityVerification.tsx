import type { Worker } from "../data/types";
import { awaitingReview, canSendIdentity, ID_CHECK_NOTE, identityWithTeam } from "../lib/verification";
import { BRAND } from "../config";
import { LinkButton } from "./ui";

/**
 * Where the worker's ID check stands, on every page that shows it. Siesie's own check happens at
 * /verify-id: a photo of their ID and a face check on their phone, then a Siesie admin decides.
 */
export function IdentityVerification({ worker }: { worker: Worker }) {
  if (worker.verification === "verified") return null;

  if (identityWithTeam(worker)) {
    const call = worker.ghanaCard?.liveness?.method === "video_call" || worker.ghanaCard?.docKind === "nia_slip";
    return (
      <section className="animate-rise mb-8 border-l-2 border-ochre pl-4">
        <p className="font-bold text-ink">Your ID is with our team</p>
        <p className="mt-1 text-sm text-ink-mid">
          {call ? `We'll message you on WhatsApp for a short video call, usually within one working day.` : "We check it within one working day."} Customers can find you once you're verified.
        </p>
      </section>
    );
  }

  // A Persona check from before Siesie had its own, finished and waiting for an admin.
  if (awaitingReview(worker) || !canSendIdentity(worker)) {
    return (
      <section className="animate-rise mb-8 border-l-2 border-ochre pl-4">
        <p className="font-bold text-ink">Your ID check is being reviewed</p>
        <p className="mt-1 text-sm text-ink-mid">We'll let you know when it's done. Questions? WhatsApp us at {BRAND.supportWhatsApp}.</p>
      </section>
    );
  }

  const declined = worker.verification === "rejected";
  return (
    <section className={`animate-rise mb-8 flex flex-col justify-between gap-4 border-l-2 pl-4 sm:flex-row sm:items-center ${declined ? "border-kiln" : "border-ochre"}`}>
      <div>
        <p className="font-bold text-ink">{declined ? "Your ID check wasn't approved" : "Verify your ID to go live"}</p>
        <p className="mt-1 text-sm text-ink-mid">{declined ? worker.verificationNote || "Try again with a clear photo of your ID." : ID_CHECK_NOTE}</p>
      </div>
      <LinkButton className="shrink-0" to="/verify-id">{declined ? "Try again" : "Verify my ID"}</LinkButton>
    </section>
  );
}
