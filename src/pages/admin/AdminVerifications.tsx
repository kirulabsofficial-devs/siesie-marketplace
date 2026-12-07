import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowSquareOutIcon, ClockIcon, IdentificationCardIcon, SealCheckIcon, ShieldCheckIcon, ShieldWarningIcon, WarningIcon } from "@phosphor-icons/react";
import { SERVICES } from "../../config";
import { useDb } from "../../data/store";
import type { VerificationStatus } from "../../data/types";
import { Avatar, Button, ChoiceChip, DefinitionRow, Dialog, EmptyState, LinkButton, PageHeader, Tile } from "../../components/ui";
import { dateTime, phone } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { useReveal } from "../../lib/motion";
import { findDuplicateMatches } from "./shared";

export function AdminVerifications() {
  useTitle("Didit ID verifications · Siesie");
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

  const recentDiditNotices = notices
    .filter((n) => /verified via Didit|verified by Didit/i.test(n.text))
    .slice(0, 5);

  const listRef = useReveal<HTMLDivElement>([filter, list.length]);

  const filterLabels: Array<{ id: VerificationStatus; label: string }> = [
    { id: "verified", label: "Verified by Didit" },
    { id: "pending", label: "In progress on Didit" },
    { id: "not_submitted", label: "Not submitted" },
    { id: "rejected", label: "Declined by Didit" },
  ];

  return (
    <div ref={listRef}>
      <PageHeader
        title="Didit identity verifications"
        lead="Automated ID & biometric checks powered by Didit."
      />

      <Tile flat className="mb-6 flex flex-wrap items-center justify-between gap-4 border border-celadon/35 bg-celadon-wash/50 p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <ShieldCheckIcon className="mt-0.5 size-5 shrink-0 text-celadon-deep" aria-hidden />
          <div>
            <p className="text-sm font-extrabold text-ink">Automated Didit KYC Active</p>
            <p className="mt-0.5 text-xs text-ink-mid">
              Workers go live automatically as soon as Didit approves their ID.
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-celadon/40 bg-tile px-3 py-1 text-xs font-extrabold text-celadon-deep">
          <SealCheckIcon className="size-3.5" aria-hidden />
          {workers.filter((w) => w.verification === "verified").length} verified pros live
        </span>
      </Tile>

      {recentDiditNotices.length > 0 && (
        <Tile flat className="mb-6 p-4 sm:p-5">
          <h2 className="display-narrow text-base text-ink">Recent Didit verification notifications</h2>
          <ul className="mt-3 divide-y divide-grout text-sm">
            {recentDiditNotices.map((n) => (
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
          title={`No ${filter === "verified" ? "verified professionals" : filter === "pending" ? "in-progress Didit sessions" : filter === "not_submitted" ? "incomplete professional sign-ups" : "declined verifications"}.`}
          body={filter === "not_submitted" ? "Professionals who signed up without completing their profile or Didit check appear here." : "Professionals appear here automatically as they complete their Didit KYC verification."}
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
                      Verified by Didit
                    </span>
                  ) : w.verification === "pending" ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line-strong bg-grout px-2.5 py-1 text-xs font-bold text-ink-mid">
                      <ClockIcon className="size-3.5" aria-hidden />
                      Didit in progress
                    </span>
                  ) : w.verification === "not_submitted" ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line-strong bg-grout px-2.5 py-1 text-xs font-bold text-ink-soft">
                      <ClockIcon className="size-3.5" aria-hidden />
                      Not submitted
                    </span>
                  ) : (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-kiln/35 bg-kiln-wash px-2.5 py-1 text-xs font-bold text-kiln-deep">
                      <ShieldWarningIcon className="size-3.5" aria-hidden />
                      Didit declined
                    </span>
                  )}
                </div>

                <p className="mt-4 line-clamp-2 text-ink-mid">{w.bio || "Signed up as a professional · waiting for profile and Didit ID verification."}</p>

                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-grout px-3.5 py-2.5 text-xs text-ink-mid">
                  <span className="inline-flex items-center gap-1.5 font-bold text-ink">
                    <IdentificationCardIcon className="size-3.5 text-brand" aria-hidden />
                    {w.ghanaCard?.documentType ?? "Government ID"}: <span className="figure">{w.ghanaCard?.number ?? "Not submitted"}</span>
                  </span>
                  {verifiedTime && (
                    <span className="text-ink-soft">
                      {w.verification === "verified" ? "Verified" : w.verification === "not_submitted" ? "Joined" : "Updated"} {dateTime(verifiedTime)}
                    </span>
                  )}
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2">
                  <Button variant="secondary" onClick={() => setSelected(w.id)}>
                    View verification record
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

      <Dialog open={!!worker} onClose={closeDialog} title={worker ? `${worker.name} · Didit KYC record` : "Verification record"} wide>
        {worker && (
          <>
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
                <strong className="capitalize">{worker.verification === "verified" ? "Verified automatically by Didit" : worker.verification.replace("_", " ")}</strong>
              </DefinitionRow>
              <DefinitionRow term="Verification provider">Didit Automated KYC (Biometric Liveness + ID OCR)</DefinitionRow>
              <DefinitionRow term="Phone">{worker.phone ? phone(worker.phone) : "Not provided"}</DefinitionRow>
              {worker.email && <DefinitionRow term="Email">{worker.email}</DefinitionRow>}
              <DefinitionRow term="Document type">{worker.ghanaCard?.documentType ?? "Government ID"}</DefinitionRow>
              <DefinitionRow term="ID / Document number">{worker.ghanaCard?.number ?? (worker.verification === "verified" ? "Verified via Didit" : "Not submitted")}</DefinitionRow>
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
                Identity verification is managed automatically by Didit. Manual approval and rejection have been retired.
              </p>
              {worker.verification === "verified" && (
                <LinkButton variant="secondary" to={`/workers/${worker.id}`}>
                  Open live profile
                </LinkButton>
              )}
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
}
