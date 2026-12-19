import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { IdentityDocKind, Photo, Worker } from "../data/types";
import { checkIdentityVerification, findWorker, getDb, resubmitVerification, startIdentityVerification } from "../data/store";
import { LIVE_BACKEND } from "../data/runtime";
import { awaitingReview, ID_CHECK_NOTE, IDENTITY_DOC_OPTIONS, settledCheck, verificationMessage } from "../lib/verification";
import { BRAND } from "../config";
import { Button, Field } from "./ui";
import { PhotoPicker } from "./PhotoPicker";
import { useToast } from "./Toast";

const RETURN_KEYS = ["persona", "inquiry-id", "reference-id", "status", "fields"];

/**
 * The professional's identity check, in one place for every page that shows it.
 *
 * Success is only ever reported from the server's own record: "Verify" sends the browser to
 * Persona, and "verified" appears once the server has fetched Persona's decision. If Persona
 * can't be reached, or declined the person, they can send their Ghana Card and a selfie for a
 * manual check by the Siesie team instead.
 */
export function IdentityVerification({ worker }: { worker: Worker }) {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const checkedReturn = useRef(false);

  // Back from Persona: ask the server what Persona decided, and say exactly that.
  const personaReturn = params.get("persona") === "1" || Boolean(params.get("inquiry-id"));
  const returnInquiryId = params.get("inquiry-id") || undefined;
  useEffect(() => {
    if (!personaReturn || checkedReturn.current) return;
    checkedReturn.current = true;
    void (async () => {
      setBusy(true);
      try {
        const message = verificationMessage(await settledCheck(() => checkIdentityVerification(returnInquiryId)));
        toast(message.text, message.tone);
      } catch (e) {
        toast((e as Error).message, "error");
      } finally {
        setBusy(false);
        const next = new URLSearchParams(params);
        for (const key of RETURN_KEYS) next.delete(key);
        setParams(next, { replace: true });
      }
    })();
  }, [personaReturn, returnInquiryId, params, setParams, toast]);

  if (worker.verification === "verified") return null;

  const card = worker.ghanaCard;
  const sentManually =
    worker.verification === "pending" &&
    Boolean((card?.frontPhoto && card?.selfie) || (card?.docKind === "nia_slip" && card?.selfie));
  // The server takes a manual submission only from someone not yet in an ID check, or declined.
  const canSendManually = worker.verification === "not_submitted" || worker.verification === "rejected";
  const inProgress = worker.verification === "pending";
  const declined = worker.verification === "rejected";

  async function start() {
    setBusy(true);
    setStartError(null);
    try {
      await startIdentityVerification("/work?persona=1");
      if (LIVE_BACKEND) return; // On the way to Persona. Nothing is verified yet.
      const me = findWorker(getDb(), worker.id);
      const message = verificationMessage({ verification: me?.verification ?? "pending", status: me?.ghanaCard?.personaStatus });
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
      const message = verificationMessage(await checkIdentityVerification());
      toast(message.text, message.tone);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  if (sentManually) {
    return (
      <section className="animate-rise mb-8 border-l-2 border-ochre pl-4">
        <p className="font-bold text-ink">Your ID is with our team</p>
        <p className="mt-1 text-sm text-ink-mid">We check manual submissions within one working day. Customers can find you once you're verified.</p>
      </section>
    );
  }

  if (awaitingReview(worker)) {
    return (
      <section className="animate-rise mb-8 flex flex-col justify-between gap-4 border-l-2 border-ochre pl-4 sm:flex-row sm:items-center">
        <div>
          <p className="font-bold text-ink">Your ID check is being reviewed</p>
          <p className="mt-1 text-sm text-ink-mid">We'll let you know when it's done. Customers can find you once you're verified.</p>
        </div>
        <Button className="shrink-0" variant="secondary" onClick={check} busy={busy}>Check status</Button>
      </section>
    );
  }

  return (
    <section className={`animate-rise mb-8 border-l-2 pl-4 ${declined ? "border-kiln" : "border-ochre"}`}>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <p className="font-bold text-ink">{inProgress ? "Finish verifying your ID" : declined ? "Your ID check wasn't approved" : "Verify your ID to go live"}</p>
          <p className="mt-1 text-sm text-ink-mid">{declined ? worker.verificationNote || "Try again with a clear photo of your ID and a well-lit selfie." : ID_CHECK_NOTE}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button onClick={start} busy={busy}>Verify</Button>
          {inProgress && card?.personaInquiryId && (
            <Button variant="secondary" onClick={check} busy={busy}>Check status</Button>
          )}
        </div>
      </div>

      {canSendManually && !manualOpen && (
        <p className="mt-4 text-sm text-ink-mid">
          {startError
            ? "Persona isn't available right now, or don't have a Ghana Card? "
            : declined
              ? "If Persona couldn't read your ID — or you don't have a Ghana Card — "
              : "Don't have a Ghana Card? "}
          <button type="button" className="font-bold text-brand underline underline-offset-4" onClick={() => setManualOpen(true)}>
            Verify with Passport, Driver's License, Voter ID, or team check
          </button>.
        </p>
      )}
      {canSendManually && manualOpen && <ManualSubmission worker={worker} onDone={() => setManualOpen(false)} />}
      {inProgress && startError && (
        <p className="mt-4 text-sm text-ink-mid">Still stuck? Message us on WhatsApp at {BRAND.supportWhatsApp}.</p>
      )}
    </section>
  );
}

/** Manual ID check: Ghana Card, Passport, Driver's License, Voter ID, or NIA Slip / Team video check. */
function ManualSubmission({ worker, onDone }: { worker: Worker; onDone: () => void }) {
  const toast = useToast();
  const [docKind, setDocKind] = useState<IdentityDocKind>(worker.ghanaCard?.docKind ?? "ghana_card");
  const [number, setNumber] = useState(
    worker.ghanaCard?.number && !/^(Persona|Didit|Admin|NIA Slip)/i.test(worker.ghanaCard.number) ? worker.ghanaCard.number : "",
  );
  const [front, setFront] = useState<Photo[]>([]);
  const [selfie, setSelfie] = useState<Photo[]>([]);
  const [momoNameConfirmed, setMomoNameConfirmed] = useState(Boolean(worker.ghanaCard?.momoNameConfirmed));
  const [guarantorName, setGuarantorName] = useState(worker.ghanaCard?.guarantorName ?? "");
  const [guarantorPhone, setGuarantorPhone] = useState(worker.ghanaCard?.guarantorPhone ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const option = IDENTITY_DOC_OPTIONS.find((o) => o.kind === docKind) ?? IDENTITY_DOC_OPTIONS[0];
  const needsMomoCheck = docKind === "voter_id" || docKind === "nia_slip";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (option.needsFrontPhoto && !front[0]?.src) {
      setError(`Add a clear photo of your ${option.label.split(" (")[0]}.`);
      return;
    }
    if (!selfie[0]?.src) {
      setError("Add a clear selfie so our team can verify you.");
      return;
    }
    if (needsMomoCheck && !momoNameConfirmed) {
      setError("Confirm that your payout Mobile Money account is registered in your own legal name.");
      return;
    }
    setBusy(true);
    try {
      await resubmitVerification(worker.id, number, {
        docKind,
        frontPhoto: front[0]?.src,
        selfie: selfie[0].src,
        momoNameConfirmed,
        guarantorName: docKind === "nia_slip" ? guarantorName : undefined,
        guarantorPhone: docKind === "nia_slip" ? guarantorPhone : undefined,
      });
      toast(
        docKind === "nia_slip"
          ? "Sent. Our team will reach out on WhatsApp for a quick 2-minute video check."
          : "Sent. Our team will check your ID within one working day.",
        "info",
      );
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-4 border-t border-grout pt-4">
      <p className="text-sm text-ink-mid">
        A Siesie admin checks your ID and selfie privately. Photos stay encrypted and are never shown to customers.
      </p>
      <Field label="ID type" hint={option.hint}>
        {(p) => (
          <select
            {...p}
            className="field"
            value={docKind}
            onChange={(e) => {
              setDocKind(e.target.value as IdentityDocKind);
              setError(null);
            }}
          >
            {IDENTITY_DOC_OPTIONS.map((o) => (
              <option key={o.kind} value={o.kind}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={option.numberLabel} optional={!option.needsFrontPhoto}>
        {(p) => (
          <input
            {...p}
            className="field figure"
            required={option.needsFrontPhoto}
            placeholder={option.placeholder}
            maxLength={30}
            value={number}
            onChange={(e) => setNumber(e.target.value.toUpperCase())}
          />
        )}
      </Field>
      <div className="flex flex-wrap gap-6">
        <div>
          <p className="mb-2 text-sm font-bold text-ink">
            {docKind === "nia_slip" ? "NIA slip photo (optional)" : `Front of your ${option.label.split(" (")[0]}`}
          </p>
          <PhotoPicker value={front} onChange={setFront} max={1} label={docKind === "nia_slip" ? "Slip photo" : "ID photo"} />
        </div>
        <div>
          <p className="mb-2 text-sm font-bold text-ink">Selfie</p>
          <PhotoPicker value={selfie} onChange={setSelfie} max={1} label="Selfie" />
        </div>
      </div>
      <label className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-tile)] bg-tile-dim p-3 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-4 accent-[var(--color-brand)]"
          checked={momoNameConfirmed}
          onChange={(e) => setMomoNameConfirmed(e.target.checked)}
        />
        <span className="text-ink-mid">
          <strong className="text-ink">My payout MoMo wallet is registered in my own legal name</strong>
          {worker.payout?.name ? ` (${worker.payout.name})` : ""}
          {needsMomoCheck ? " — required for this check." : " (helps speed up review)."}
        </span>
      </label>
      {docKind === "nia_slip" && (
        <div className="grid gap-3 rounded-[var(--radius-tile)] border border-line bg-tile-dim p-3.5 sm:grid-cols-2">
          <p className="text-xs font-semibold text-ink-soft sm:col-span-2">
            Optional voucher or guarantor (a verified Siesie worker or relative with a Ghana Card speeds up approval):
          </p>
          <Field label="Guarantor name" optional>
            {(p) => <input {...p} className="field" maxLength={100} placeholder="e.g. Kwame Boateng" value={guarantorName} onChange={(e) => setGuarantorName(e.target.value)} />}
          </Field>
          <Field label="Guarantor phone" optional>
            {(p) => <input {...p} className="field figure" maxLength={16} placeholder="024 123 4567" value={guarantorPhone} onChange={(e) => setGuarantorPhone(e.target.value)} />}
          </Field>
        </div>
      )}
      {error && <p role="alert" className="text-sm font-bold text-kiln-deep">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={busy}>Send for review</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
