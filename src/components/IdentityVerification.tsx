import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { ClockIcon, IdentificationCardIcon, ShieldWarningIcon } from "@phosphor-icons/react";
import type { Photo, Worker } from "../data/types";
import { checkDiditVerification, findWorker, getDb, resubmitVerification, startDiditVerification } from "../data/store";
import { LIVE_BACKEND } from "../data/runtime";
import { DIDIT_BEFORE_YOU_START, verificationMessage } from "../lib/verification";
import { BRAND } from "../config";
import { Button, Field } from "./ui";
import { PhotoPicker } from "./PhotoPicker";
import { useToast } from "./Toast";

/**
 * The professional's identity check, in one place for every page that shows it.
 *
 * Success is only ever reported from the server's own record: starting a Didit session sends
 * the browser to Didit and says so, and "verified" appears once the server has fetched
 * Didit's decision. If Didit can't be reached, or declined the person, they can send their
 * Ghana Card and a selfie for a manual check by the Siesie team instead.
 */
export function IdentityVerification({ worker }: { worker: Worker }) {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const checkedReturn = useRef(false);

  // Back from Didit: ask the server what Didit decided, and say exactly that.
  const diditReturn = params.get("didit") === "1" || Boolean(params.get("verificationSessionId")) || Boolean(params.get("session_id"));
  const returnSessionId = params.get("verificationSessionId") || params.get("session_id") || worker.ghanaCard?.diditSessionId;
  useEffect(() => {
    if (!diditReturn || checkedReturn.current) return;
    checkedReturn.current = true;
    void (async () => {
      setBusy(true);
      try {
        const result = await checkDiditVerification(returnSessionId);
        const message = verificationMessage(result);
        toast(message.text, message.tone);
      } catch (e) {
        toast((e as Error).message, "error");
      } finally {
        setBusy(false);
        const next = new URLSearchParams(params);
        for (const key of ["didit", "verificationSessionId", "session_id", "status"]) next.delete(key);
        setParams(next, { replace: true });
      }
    })();
  }, [diditReturn, returnSessionId, params, setParams, toast]);

  if (worker.verification === "verified") return null;

  const card = worker.ghanaCard;
  const sentManually = worker.verification === "pending" && Boolean(card?.frontPhoto && card?.selfie);
  // The server takes a manual submission only from someone not yet in a Didit check, or declined.
  const canSendManually = worker.verification === "not_submitted" || worker.verification === "rejected";

  async function start() {
    setBusy(true);
    setStartError(null);
    try {
      await startDiditVerification("/work?didit=1");
      if (LIVE_BACKEND) {
        // The browser is on its way to Didit. Nothing is verified yet.
        toast("Opening Didit…", "info");
        return;
      }
      const me = findWorker(getDb(), worker.id);
      const message = verificationMessage({ verification: me?.verification ?? "pending", diditStatus: me?.ghanaCard?.diditStatus });
      toast(message.text, message.tone);
    } catch (e) {
      const text = (e as Error).message;
      setStartError(text);
      toast(text, "error");
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    setBusy(true);
    try {
      const message = verificationMessage(await checkDiditVerification(card?.diditSessionId));
      toast(message.text, message.tone);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  if (sentManually) {
    return (
      <div className="animate-rise mb-8 flex items-start gap-3 rounded-[var(--radius-card)] border border-ochre/40 bg-ochre-wash p-5">
        <ClockIcon className="mt-0.5 size-5 shrink-0 text-ochre-deep" aria-hidden />
        <div>
          <p className="font-bold text-ink">Your ID is with our team</p>
          <p className="mt-1 text-sm text-ink-mid">We check manual submissions within one working day and will let you know. Customers can find you once you're verified.</p>
        </div>
      </div>
    );
  }

  const inProgress = worker.verification === "pending";
  const declined = worker.verification === "rejected";

  return (
    <div className={`animate-rise mb-8 rounded-[var(--radius-card)] border p-5 ${inProgress ? "border-ochre/40 bg-ochre-wash" : "border-kiln/35 bg-kiln-wash"}`}>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="flex items-start gap-3">
          {inProgress
            ? <IdentificationCardIcon className="mt-0.5 size-5 shrink-0 text-ochre-deep" aria-hidden />
            : <ShieldWarningIcon className="mt-0.5 size-5 shrink-0 text-kiln-deep" aria-hidden />}
          <div>
            <p className="font-bold text-ink">{inProgress ? "Finish your Didit ID check" : declined ? "Your ID check wasn't approved" : "Verify your ID to go live"}</p>
            <p className="mt-1 text-sm text-ink-mid">
              {declined
                ? worker.verificationNote || "Didit couldn't verify your ID. Try again with a clear photo of your ID and a well-lit selfie."
                : "Customers can only find and book verified pros."}
            </p>
            <p className="mt-1 text-sm text-ink-mid">{DIDIT_BEFORE_YOU_START}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button onClick={start} busy={busy}>
            {inProgress ? "Continue verification" : "Start Didit ID check"}
          </Button>
          {inProgress && card?.diditSessionId && (
            <Button variant="secondary" onClick={check} busy={busy}>
              Check status
            </Button>
          )}
        </div>
      </div>

      {canSendManually && (startError || declined) && !manualOpen && (
        <p className="mt-4 border-t border-grout pt-4 text-sm text-ink-mid">
          {startError ? "Didit isn't available right now. Try again later, or " : "If Didit can't read your Ghana Card, "}
          <button type="button" className="font-bold text-brand underline underline-offset-4" onClick={() => setManualOpen(true)}>
            send it to our team for a manual check
          </button>.
        </p>
      )}
      {canSendManually && manualOpen && <ManualSubmission worker={worker} onDone={() => setManualOpen(false)} />}
      {inProgress && startError && (
        <p className="mt-4 border-t border-grout pt-4 text-sm text-ink-mid">
          Still stuck? Message us on WhatsApp at {BRAND.supportWhatsApp} and we'll help you finish.
        </p>
      )}
    </div>
  );
}

/** Ghana Card number, a photo of the card and a selfie, reviewed by an admin. */
function ManualSubmission({ worker, onDone }: { worker: Worker; onDone: () => void }) {
  const toast = useToast();
  const [number, setNumber] = useState(worker.ghanaCard?.number && /^GHA-/.test(worker.ghanaCard.number) ? worker.ghanaCard.number : "");
  const [front, setFront] = useState<Photo[]>([]);
  const [selfie, setSelfie] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (!front[0]?.src || !selfie[0]?.src) { setError("Add a photo of the front of your Ghana Card and a selfie."); return; }
    setBusy(true);
    try {
      await resubmitVerification(worker.id, number, { frontPhoto: front[0].src, selfie: selfie[0].src });
      toast("Sent. Our team will check your ID within one working day.", "info");
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-4 border-t border-grout pt-4">
      <p className="text-sm text-ink-mid">A Siesie admin compares your card with your selfie. Photos stay private: only you and our admins can see them.</p>
      <Field label="Ghana Card number">
        {(p) => <input {...p} className="field figure" required placeholder="GHA-123456789-0" value={number} onChange={(e) => setNumber(e.target.value.toUpperCase())} />}
      </Field>
      <div className="flex flex-wrap gap-6">
        <div>
          <p className="mb-2 text-sm font-bold text-ink">Front of your card</p>
          <PhotoPicker value={front} onChange={setFront} max={1} label="Card photo" />
        </div>
        <div>
          <p className="mb-2 text-sm font-bold text-ink">Selfie</p>
          <PhotoPicker value={selfie} onChange={setSelfie} max={1} label="Selfie" />
        </div>
      </div>
      {error && <p role="alert" className="text-sm font-bold text-kiln-deep">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={busy}>Send for review</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
