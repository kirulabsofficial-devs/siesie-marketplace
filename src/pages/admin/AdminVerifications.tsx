import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowSquareOutIcon, ClockIcon, IdentificationCardIcon, SealCheckIcon, ShieldCheckIcon, ShieldWarningIcon, WarningIcon } from "@phosphor-icons/react";
import { CREDENTIAL_KINDS, SERVICES } from "../../config";
import { reviewCredential, reviewVerification, useDb } from "../../data/store";
import type { IdentityDocKind, VerificationStatus, Worker } from "../../data/types";
import { Avatar, Button, ChoiceChip, DefinitionRow, Dialog, EmptyState, Field, LinkButton, PageHeader, Tile } from "../../components/ui";
import { useAction } from "../../components/Toast";
import { dateTime, phone } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { useReveal } from "../../lib/motion";
import { IDENTITY_DOC_OPTIONS, identityDocLabel, PERSONA_SIMULATED, simulatedCheckWaiting, verificationBadgeLabel } from "../../lib/verification";
import { findDuplicateMatches } from "./shared";

export function AdminVerifications() {
  useTitle("ID verifications · Siesie");
  const db = useDb((d) => d);
  const workers = db.workers;
  const notices = db.notices;
  const [searchParams, setSearchParams] = useSearchParams();
  const [filter, setFilter] = useState<VerificationStatus>("verified");
  const [selected, setSelected] = useState<string | null>(null);
  const paramWorker = searchParams.get("worker");
  const activeId = selected ?? paramWorker;
  const worker = workers.find((w) => w.id === activeId);
  const duplicateWarnings = worker ? findDuplicateMatches(db, worker.id) : [];

  function closeDialog() {
    setSelected(null);
    if (paramWorker) {
      const next = new URLSearchParams(searchParams);
      next.delete("worker");
      setSearchParams(next, { replace: true });
    }
  }

  const list = [...workers]
    .filter((w) => w.verification === filter)
    .sort((a, b) => {
      const aTime = a.ghanaCard?.verifiedAt ?? a.ghanaCard?.submittedAt ?? a.joinedAt ?? "";
      const bTime = b.ghanaCard?.verifiedAt ?? b.ghanaCard?.submittedAt ?? b.joinedAt ?? "";
      return bTime.localeCompare(aTime);
    });

  const recentIdNotices = notices
    .filter((n) => /passed the Persona ID check|verified via Didit|verified by Didit/i.test(n.text))
    .slice(0, 5);

  const listRef = useReveal<HTMLDivElement>([filter, list.length]);

  const filterLabels: Array<{ id: VerificationStatus; label: string }> = [
    { id: "verified", label: "Verified" },
    { id: "pending", label: "In progress or waiting for review" },
    { id: "not_submitted", label: "Not submitted" },
    { id: "rejected", label: "Declined" },
  ];

  return (
    <div ref={listRef}>
      <PageHeader
        title="Identity verifications"
        lead={PERSONA_SIMULATED ? "Persona is in test mode: it doesn't read anyone's ID, so you decide who is verified." : "Persona runs automatic checks, and admins can manually verify workers when Persona does not go through."}
      />

      <Tile flat className="mb-6 flex flex-wrap items-center justify-between gap-4 border border-celadon/35 bg-celadon-wash/50 p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <ShieldCheckIcon className="mt-0.5 size-5 shrink-0 text-celadon-deep" aria-hidden />
          <div>
            <p className="text-sm font-extrabold text-ink">{PERSONA_SIMULATED ? "Persona ID checks are simulated" : "Persona ID checks + admin override"}</p>
            <p className="mt-0.5 text-xs text-ink-mid">
              {PERSONA_SIMULATED ? "After the test check, pros wait here until an admin approves them." : "Pros go live automatically when Persona approves, or you can manually verify any pro if Persona fails or times out."}
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-celadon/40 bg-tile px-3 py-1 text-xs font-extrabold text-celadon-deep">
          <SealCheckIcon className="size-3.5" aria-hidden />
          {workers.filter((w) => w.verification === "verified").length} verified pros live
        </span>
      </Tile>

      {recentIdNotices.length > 0 && (
        <Tile flat className="mb-6 p-4 sm:p-5">
          <h2 className="display-narrow text-base text-ink">Recent ID verifications</h2>
          <ul className="mt-3 divide-y divide-grout text-sm">
            {recentIdNotices.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                <span className="inline-flex items-center gap-2 font-semibold text-ink">
                  <SealCheckIcon className="size-4 shrink-0 text-celadon-deep" aria-hidden />
                  {n.text}
                </span>
                <span className="text-xs text-ink-faint">{dateTime(n.at)}</span>
              </li>
            ))}
          </ul>
        </Tile>
      )}

      <div className="mb-6 flex flex-wrap gap-2">
        {filterLabels.map((f) => (
          <ChoiceChip key={f.id} type="radio" name="verification" checked={filter === f.id} onChange={() => setFilter(f.id)}>
            {f.label} · {workers.filter((w) => w.verification === f.id).length}
          </ChoiceChip>
        ))}
      </div>

      {!list.length ? (
        <EmptyState
          title={`No ${filter === "verified" ? "verified professionals" : filter === "pending" ? "ID checks in progress" : filter === "not_submitted" ? "incomplete professional sign-ups" : "declined verifications"}.`}
          body={filter === "not_submitted" ? "Professionals who signed up without finishing their profile or ID check appear here." : "Professionals appear here as they go through their ID check."}
        />
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {list.map((w, i) => {
            const verifiedTime = w.ghanaCard?.verifiedAt ?? w.ghanaCard?.submittedAt ?? w.joinedAt;
            return (
              <Tile key={w.id} data-reveal="pop" style={{ ["--i" as string]: Math.min(i, 8) }} className="flex flex-col p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <Avatar name={w.name} src={w.avatar} id={w.id} size="lg" />
                    <div className="min-w-0">
                      <h2 className="display-narrow text-lg">{w.name}</h2>
                      <p className="text-sm text-ink-soft">{w.services.length ? w.services.map((s) => SERVICES[s]?.label ?? s).join(" · ") : "Profile not submitted yet"}</p>
                      <p className="text-sm text-ink-soft">{w.baseArea || "No area yet"} · {w.yearsExperience} years of experience</p>
                    </div>
                  </div>
                  {w.verification === "verified" ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-celadon/40 bg-celadon-wash px-2.5 py-1 text-xs font-extrabold text-celadon-deep">
                      <SealCheckIcon className="size-3.5" aria-hidden />
                      Verified
                    </span>
                  ) : w.verification === "pending" ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line-strong bg-grout px-2.5 py-1 text-xs font-bold text-ink-mid">
                      <ClockIcon className="size-3.5" aria-hidden />
                      {isManualSubmission(w) ? "Manual check waiting" : simulatedCheckWaiting(w) ? "Waiting for your approval" : "ID check in progress"}
                    </span>
                  ) : w.verification === "not_submitted" ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line-strong bg-grout px-2.5 py-1 text-xs font-bold text-ink-soft">
                      <ClockIcon className="size-3.5" aria-hidden />
                      Not submitted
                    </span>
                  ) : (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-kiln/35 bg-kiln-wash px-2.5 py-1 text-xs font-bold text-kiln-deep">
                      <ShieldWarningIcon className="size-3.5" aria-hidden />
                      Declined
                    </span>
                  )}
                </div>

                <p className="mt-4 line-clamp-2 text-ink-mid">{w.bio || "Signed up as a professional · waiting for profile and ID check."}</p>

                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-grout px-3.5 py-2.5 text-xs text-ink-mid">
                  <span className="inline-flex items-center gap-1.5 font-bold text-ink">
                    <IdentificationCardIcon className="size-3.5 text-brand" aria-hidden />
                    {w.ghanaCard?.documentType ?? "Government ID"}: <span className="figure">{w.ghanaCard?.number ?? "Not submitted"}</span>
                  </span>
                  {(w.credentials ?? []).some((c) => c.status === "pending") && (
                    <span className="rounded-full bg-ochre/25 px-2 py-0.5 text-[11px] font-bold text-ink">
                      Credential pending
                    </span>
                  )}
                  {verifiedTime && (
                    <span className="text-ink-soft">
                      {w.verification === "verified" ? "Verified" : w.verification === "not_submitted" ? "Joined" : "Updated"} {dateTime(verifiedTime)}
                    </span>
                  )}
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2">
                  <Button variant={w.verification !== "verified" ? "primary" : "secondary"} onClick={() => setSelected(w.id)}>
                    {w.verification === "verified"
                      ? "View verification record"
                      : isManualSubmission(w)
                        ? "Review ID photos"
                        : simulatedCheckWaiting(w)
                          ? "Approve or send back"
                          : "Review & verify"}
                  </Button>
                  {w.verification === "verified" && (
                    <Link
                      to={`/workers/${w.id}`}
                      className="press inline-flex min-h-10 items-center gap-1.5 rounded-full px-3 text-xs font-bold text-brand hover:bg-brand-wash"
                    >
                      Public profile
                      <ArrowSquareOutIcon className="size-3.5" aria-hidden />
                    </Link>
                  )}
                </div>
              </Tile>
            );
          })}
        </div>
      )}

      <Dialog open={!!worker} onClose={closeDialog} title={worker ? `${worker.name} · ID check record` : "Verification record"} wide>
        {worker && (
          <>
            {worker.verification !== "verified" && <ManualReview worker={worker} onDone={closeDialog} />}
            {duplicateWarnings.length > 0 && (
              <div role="alert" className="mb-4 flex items-start gap-2.5 rounded-[var(--radius-tile)] border border-kiln/30 bg-kiln-wash p-3.5 text-sm text-kiln-deep">
                <WarningIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                <div>
                  <p className="font-bold">Possible duplicate details detected</p>
                  <ul className="mt-1 list-disc pl-4">
                    {duplicateWarnings.map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                </div>
              </div>
            )}
            <dl className="divide-y divide-grout">
              <DefinitionRow term="Verification status">
                <strong className="capitalize">{worker.verification === "verified" ? `Verified by ${provider(worker)}` : worker.verification.replace("_", " ")}</strong>
              </DefinitionRow>
              <DefinitionRow term="Verification provider">{worker.ghanaCard?.manualOverride || worker.ghanaCard?.provider === "manual" || isManualSubmission(worker) ? "Manual check by a Siesie admin" : worker.ghanaCard?.provider === "didit" ? "Didit (before the move to Persona)" : "Persona (government ID and selfie)"}</DefinitionRow>
              <DefinitionRow term="Phone">{worker.phone ? phone(worker.phone) : "Not provided"}</DefinitionRow>
              {worker.email && <DefinitionRow term="Email">{worker.email}</DefinitionRow>}
              <DefinitionRow term="Document type">{worker.ghanaCard?.documentType ?? "Government ID"}</DefinitionRow>
              <DefinitionRow term="ID / Document number">{worker.ghanaCard?.number ?? (worker.verification === "verified" ? "Verified" : "Not submitted")}</DefinitionRow>
              {worker.verification === "verified" && (
                <DefinitionRow term="Public badge">{verificationBadgeLabel(worker)}</DefinitionRow>
              )}
              {worker.ghanaCard?.momoNameConfirmed && (
                <DefinitionRow term="MoMo name check">
                  Confirmed legal name match{worker.payout?.name ? ` (${worker.payout.name})` : ""}
                </DefinitionRow>
              )}
              {(worker.ghanaCard?.guarantorName || worker.ghanaCard?.guarantorPhone) && (
                <DefinitionRow term="Guarantor / voucher">
                  {[worker.ghanaCard.guarantorName, worker.ghanaCard.guarantorPhone ? phone(worker.ghanaCard.guarantorPhone) : ""].filter(Boolean).join(" · ")}
                </DefinitionRow>
              )}
              {worker.ghanaCard?.personaInquiryId && (
                <DefinitionRow term="Persona inquiry">
                  <a className="reference text-xs text-brand underline underline-offset-4" href={`https://app.withpersona.com/dashboard/inquiries/${encodeURIComponent(worker.ghanaCard.personaInquiryId)}`} target="_blank" rel="noreferrer">
                    {worker.ghanaCard.personaInquiryId}
                  </a>
                  {worker.ghanaCard.personaStatus && <span className="ml-2 text-xs text-ink-soft">{worker.ghanaCard.personaStatus.replace("_", " ")}</span>}
                </DefinitionRow>
              )}
              {worker.ghanaCard?.diditSessionId && (
                <DefinitionRow term="Didit Session ID">
                  <span className="reference text-xs">{worker.ghanaCard.diditSessionId}</span>
                </DefinitionRow>
              )}
              <DefinitionRow term="Joined">{dateTime(worker.joinedAt)}</DefinitionRow>
              <DefinitionRow term={worker.verification === "verified" ? "Verified at" : "Submitted at"}>
                {worker.ghanaCard?.verifiedAt
                  ? dateTime(worker.ghanaCard.verifiedAt)
                  : worker.ghanaCard?.submittedAt
                    ? dateTime(worker.ghanaCard.submittedAt)
                    : "Not submitted"}
              </DefinitionRow>
              {worker.verificationNote && <DefinitionRow term="Audit note">{worker.verificationNote}</DefinitionRow>}
            </dl>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-grout pt-4">
              <p className="text-xs text-ink-soft">
                {PERSONA_SIMULATED ? "Persona's checks are simulated for now, so an admin approves each pro here." : "Admins can manually verify a pro here whenever Persona fails, expires, or cannot run."}
              </p>
              {worker.verification === "verified" && (
                <LinkButton variant="secondary" to={`/workers/${worker.id}`}>
                  Open live profile
                </LinkButton>
              )}
            </div>
            {worker.verification === "verified" && <RevokeVerification worker={worker} onDone={closeDialog} />}
            {(worker.credentials?.length ?? 0) > 0 && <AdminCredentialsReview worker={worker} />}
          </>
        )}
      </Dialog>
    </div>
  );
}

function provider(w: Worker) {
  return w.ghanaCard?.provider === "didit"
    ? "Didit"
    : w.ghanaCard?.provider === "manual" || w.ghanaCard?.manualOverride || w.ghanaCard?.documentType === "Simulated ID"
      ? "a Siesie admin"
      : "Persona";
}

/** A pro's own ID/selfie submission (Ghana Card, Passport, Driver's License, Voter ID, or NIA Slip). */
function isManualSubmission(w: Worker) {
  return (
    w.verification === "pending" &&
    Boolean((w.ghanaCard?.frontPhoto && w.ghanaCard?.selfie) || (w.ghanaCard?.docKind === "nia_slip" && w.ghanaCard?.selfie))
  );
}

function ManualReview({ worker, onDone }: { worker: Worker; onDone: () => void }) {
  const run = useAction();
  const [note, setNote] = useState("");
  const [docKind, setDocKind] = useState<IdentityDocKind>(worker.ghanaCard?.docKind ?? "ghana_card");
  const [docNumber, setDocNumber] = useState(
    worker.ghanaCard?.number && !/^(Persona|Didit|Admin|NIA Slip)/i.test(worker.ghanaCard.number) ? worker.ghanaCard.number : "",
  );
  const [busy, setBusy] = useState(false);
  const card = worker.ghanaCard;
  const hasManualPhotos = isManualSubmission(worker);
  const simulated = simulatedCheckWaiting(worker);
  const requiresOverrideNote = !hasManualPhotos && !simulated;
  const lastAnswer = card?.personaStatus ?? card?.diditStatus ?? "";
  const declinedBefore = worker.verification === "rejected" || /declined|failed|expired|abandoned/i.test(lastAnswer);
  const canApprove = !requiresOverrideNote || note.trim().length >= 10;
  const canDecline = worker.verification !== "rejected" && note.trim().length >= 10;
  const docOption = IDENTITY_DOC_OPTIONS.find((o) => o.kind === docKind) ?? IDENTITY_DOC_OPTIONS[0];

  async function decide(approve: boolean) {
    if (approve && !canApprove) return;
    if (!approve && !canDecline) return;
    setBusy(true);
    const ok = await run(
      () =>
        reviewVerification(worker.id, approve, note, {
          docKind,
          documentType: identityDocLabel(docKind),
          ...(docNumber.trim() ? { documentNumber: docNumber.trim() } : {}),
        }),
      approve ? `${worker.name} is verified.` : "Sent back with your note.",
    );
    setBusy(false);
    if (ok) onDone();
  }

  return (
    <section className="mb-6 border-b border-grout pb-6" aria-labelledby="manual-review-title">
      <h3 id="manual-review-title" className="display-narrow text-lg">
        {hasManualPhotos ? `Manual ID check (${card?.documentType ?? "Government ID"})` : simulated ? "Confirm who this is" : "Manual admin verification"}
      </h3>
      {hasManualPhotos ? (
        <p className="mt-1 text-sm text-ink-soft">
          {card?.docKind === "nia_slip"
            ? `Check the selfie, confirm their payout MoMo name${worker.payout?.name ? ` (${worker.payout.name})` : ""}, and complete a quick WhatsApp video check before approving.`
            : `Check that the ${card?.documentType ?? "ID"} is genuine, matches ${card?.number ?? "the submitted number"}, and shows the same person as the selfie.`}
        </p>
      ) : simulated ? (
        <p className="mt-1 text-sm text-ink-soft">
          This pro finished Persona's test check, which passes for anyone and reads no ID. Before you approve, call them{worker.phone ? ` on ${phone(worker.phone)}` : ""} and confirm their ID yourself.
        </p>
      ) : (
        <p className="mt-1 text-sm text-ink-soft">
          Persona verification did not go through for this worker. If you have checked their identity directly{worker.phone ? ` (phone: ${phone(worker.phone)})` : ""}, select the ID type you verified, add a short audit note, and approve them manually.
        </p>
      )}
      {declinedBefore && (
        <p role="alert" className="mt-3 flex items-start gap-2 text-sm font-bold text-kiln-deep">
          <WarningIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          {lastAnswer
            ? `Persona's last status for this worker was "${lastAnswer}". Confirm their ID directly before overriding.`
            : "This worker's previous verification was declined. Confirm their ID directly before approving."}
        </p>
      )}
      {hasManualPhotos && card && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {card.frontPhoto && (
            <figure>
              <img src={card.frontPhoto} alt={`ID sent by ${worker.name}`} className="aspect-[3/2] w-full rounded-[var(--radius-tile)] border border-grout object-contain" />
              <figcaption className="mt-1.5 text-xs text-ink-soft">{card.documentType ?? "ID photo"}</figcaption>
            </figure>
          )}
          <figure>
            {card.selfie ? <img src={card.selfie} alt={`Selfie sent by ${worker.name}`} className="aspect-[3/2] w-full rounded-[var(--radius-tile)] border border-grout object-contain" /> : <p className="text-sm text-ink-soft">The selfie couldn't be loaded.</p>}
            <figcaption className="mt-1.5 text-xs text-ink-soft">Selfie</figcaption>
          </figure>
        </div>
      )}
      {requiresOverrideNote && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="ID type checked">
            {(p) => (
              <select {...p} className="field" value={docKind} onChange={(e) => setDocKind(e.target.value as IdentityDocKind)}>
                {IDENTITY_DOC_OPTIONS.map((o) => (
                  <option key={o.kind} value={o.kind}>
                    {o.label.split(" (")[0]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={docOption.numberLabel} optional>
            {(p) => (
              <input
                {...p}
                className="field figure uppercase"
                placeholder={docOption.placeholder}
                maxLength={24}
                value={docNumber}
                onChange={(e) => setDocNumber(e.target.value.toUpperCase())}
              />
            )}
          </Field>
        </div>
      )}
      <Field
        label={requiresOverrideNote ? "Verification note" : "Note to the pro"}
        optional={!requiresOverrideNote}
        hint={
          requiresOverrideNote
            ? "Required (at least 10 characters): explain how you verified this worker or why they are being declined."
            : "Needed to send it back: say what to fix, in at least 10 characters."
        }
        className="mt-4"
      >
        {(p) => (
          <textarea
            {...p}
            className="field"
            rows={2}
            maxLength={500}
            placeholder={requiresOverrideNote ? "e.g., Checked Ghana Card in person and confirmed phone number" : undefined}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Field>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button busy={busy} disabled={!canApprove} onClick={() => decide(true)}>
          {requiresOverrideNote ? "Verify worker" : "Approve"}
        </Button>
        {worker.verification !== "rejected" && (
          <Button variant="danger" busy={busy} disabled={!canDecline} onClick={() => decide(false)}>
            Send back
          </Button>
        )}
      </div>
    </section>
  );
}

function RevokeVerification({ worker, onDone }: { worker: Worker; onDone: () => void }) {
  const run = useAction();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function revoke() {
    if (note.trim().length < 10) return;
    setBusy(true);
    const ok = await run(() => reviewVerification(worker.id, false, note), `${worker.name} is no longer verified.`);
    setBusy(false);
    if (ok) onDone();
  }

  return (
    <div className="mt-4 border-t border-grout pt-4">
      {!open ? (
        <button type="button" onClick={() => setOpen(true)} className="text-xs font-bold text-kiln-deep hover:underline">
          Revoke verification
        </button>
      ) : (
        <div className="space-y-3">
          <Field label="Reason for revoking verification" hint="At least 10 characters. Shown to the worker.">
            {(p) => <textarea {...p} className="field" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" size="sm" busy={busy} disabled={note.trim().length < 10} onClick={revoke}>
              Confirm revoke
            </Button>
            <Button variant="ghost" size="sm" onClick={() => { setOpen(false); setNote(""); }}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function AdminCredentialsReview({ worker }: { worker: Worker }) {
  const run = useAction();
  const [declineNotes, setDeclineNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const creds = worker.credentials ?? [];

  return (
    <section className="mt-6 border-t border-grout pt-5" aria-label="Submitted commercial credentials">
      <h3 className="display-narrow text-base">Trade licenses &amp; commercial credentials</h3>
      <ul className="mt-3 space-y-3">
        {creds.map((c) => {
          const note = declineNotes[c.id] ?? "";
          return (
            <li key={c.id} className="rounded-[var(--radius-tile)] border border-line bg-tile-dim p-3.5 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-bold text-ink">{c.title}</p>
                  <p className="text-xs text-ink-soft">
                    {CREDENTIAL_KINDS[c.kind]?.label ?? c.kind}
                    {c.issuer ? ` · ${c.issuer}` : ""}
                    {c.reference ? ` · Ref: ${c.reference}` : ""}
                  </p>
                </div>
                <span className="rounded-full bg-tile px-2.5 py-0.5 text-xs font-bold capitalize text-ink-mid">
                  {c.status}
                </span>
              </div>
              {c.photo && (
                <img
                  src={c.photo}
                  alt={`${c.title} document`}
                  className="mt-3 max-h-48 rounded-[var(--radius-tile)] border border-grout object-contain"
                />
              )}
              {c.status !== "verified" && (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <Button
                    size="sm"
                    busy={busyId === c.id}
                    onClick={async () => {
                      setBusyId(c.id);
                      await run(() => reviewCredential(worker.id, c.id, true, ""), "Credential verified.");
                      setBusyId(null);
                    }}
                  >
                    Verify credential
                  </Button>
                  <input
                    className="field !min-h-9 flex-1 text-xs"
                    placeholder="Reason to decline (min 5 chars)"
                    value={note}
                    onChange={(e) => setDeclineNotes((prev) => ({ ...prev, [c.id]: e.target.value }))}
                  />
                  <Button
                    size="sm"
                    variant="danger"
                    busy={busyId === c.id}
                    disabled={note.trim().length < 5}
                    onClick={async () => {
                      setBusyId(c.id);
                      await run(() => reviewCredential(worker.id, c.id, false, note), "Credential declined.");
                      setBusyId(null);
                    }}
                  >
                    Decline
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
