import { useState } from "react";
import { SealCheckIcon } from "@phosphor-icons/react";
import type { CredentialKind, Photo, Worker } from "../../data/types";
import { useDb, findWorker, updateWorker, updateWorkerPhoto, addPortfolioPhoto, submitCredential } from "../../data/store";
import { ProfilePhoto } from "../../components/ProfilePhoto";
import { CREDENTIAL_KINDS, SERVICES } from "../../config";
import { WorkerProfileForm } from "../../components/WorkerProfileForm";
import { Button, Field, Gallery, LinkButton, PageHeader, Tile } from "../../components/ui";
import { PhotoPicker } from "../../components/PhotoPicker";
import { useAction } from "../../components/Toast";
import { IdentityVerification } from "../../components/IdentityVerification";
import { WorkerReferralCard } from "../../components/WorkerReferralCard";
import { useTitle } from "../../lib/hooks";
import { NotFound } from "../NotFound";

export function WorkerSettings() {
  useTitle("Your profile · Siesie");
  const worker = useDb((d) => findWorker(d, d.session!.userId));
  const run = useAction();
  const [photos, setPhotos] = useState<Photo[]>([]);
  if (!worker) return <NotFound />;
  return <>
    <PageHeader title="Your profile" lead={`Verification: ${worker.verification === "verified" ? "verified" : worker.verification === "pending" ? "in progress" : worker.verification === "rejected" ? "not approved" : "not started"}.`} actions={worker.verification === "verified" && <LinkButton variant="secondary" to={`/workers/${worker.id}`}>View public profile</LinkButton>} />
    <div className="max-w-3xl">
      <IdentityVerification worker={worker} />
      <WorkerReferralCard worker={worker} className="mb-6" />
      <WorkerProfileForm worker={worker}
        before={<ProfilePhoto person={worker} subtitle={worker.services.map((s) => SERVICES[s].label).join(" · ") || worker.baseArea}
          note="Customers see it on your profile, in search and in messages; without one they see your initials."
          save={(avatar) => updateWorkerPhoto(worker.id, avatar)} />}
        onSave={(v) => run(() => updateWorker(worker.id, { services: v.services, baseArea: v.baseArea, areas: v.areas, serviceRadiusKm: v.serviceRadiusKm, serviceCenter: v.serviceCenter, bio: v.bio, pricing: v.pricing, availability: v.availability, payout: v.payout }), "Profile saved.")} />
      <Tile flat className="mt-8 p-5 sm:p-7"><h2 className="text-xl font-bold">Photos of your work</h2><Gallery photos={worker.portfolio} className="mt-4" /><div className="mt-5"><PhotoPicker value={photos} onChange={setPhotos} max={6} /></div><Button className="mt-4" disabled={!photos.length} onClick={async () => { if (await run(async () => { for (const p of photos) await addPortfolioPhoto(worker.id, p); }, "Portfolio updated.")) setPhotos([]); }}>Add to portfolio</Button></Tile>
      <WorkerCredentialsSection worker={worker} />
    </div>
  </>;
}

function WorkerCredentialsSection({ worker }: { worker: Worker }) {
  const run = useAction();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<CredentialKind>("energy_commission");
  const [title, setTitle] = useState("");
  const [issuer, setIssuer] = useState("");
  const [reference, setReference] = useState("");
  const [docPhotos, setDocPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);

  const list = worker.credentials ?? [];
  const meta = CREDENTIAL_KINDS[kind];

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const ok = await run(
      () => submitCredential(worker.id, { kind, title, issuer, reference, photo: docPhotos[0]?.src }),
      "Credential submitted for verification.",
    );
    setBusy(false);
    if (ok) {
      setTitle("");
      setIssuer("");
      setReference("");
      setDocPhotos([]);
      setOpen(false);
    }
  }

  return (
    <Tile flat className="mt-8 p-5 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">Licenses &amp; commercial credentials</h2>
          <p className="mt-1 text-sm text-ink-soft">
            Optional. Upload trade licenses, business registration, or liability insurance to earn the Certified / Commercial badge.
          </p>
        </div>
        {!open && list.length < 6 && (
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
            Add credential
          </Button>
        )}
      </div>

      {list.length > 0 && (
        <ul className="mt-4 divide-y divide-grout border-t border-grout">
          {list.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
              <div className="min-w-0">
                <p className="font-bold text-ink">{c.title}</p>
                <p className="text-xs text-ink-soft">
                  {CREDENTIAL_KINDS[c.kind]?.label ?? c.kind}
                  {c.issuer ? ` · ${c.issuer}` : ""}
                  {c.reference ? ` · Ref: ${c.reference}` : ""}
                </p>
                {c.note && <p className="mt-1 text-xs text-kiln-deep">{c.note}</p>}
              </div>
              <span
                className={
                  c.status === "verified"
                    ? "inline-flex items-center gap-1 rounded-full bg-celadon-wash px-2.5 py-0.5 text-xs font-bold text-celadon-deep"
                    : c.status === "rejected"
                      ? "rounded-full bg-kiln-wash px-2.5 py-0.5 text-xs font-bold text-kiln-deep"
                      : "rounded-full bg-grout px-2.5 py-0.5 text-xs font-bold text-ink-mid"
                }
              >
                {c.status === "verified" && <SealCheckIcon className="size-3.5" aria-hidden />}
                {c.status === "verified" ? "Verified" : c.status === "rejected" ? "Declined" : "Under review"}
              </span>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <form onSubmit={save} className="mt-5 flex flex-col gap-4 border-t border-grout pt-5">
          <Field label="Credential type">
            {(p) => (
              <select {...p} className="field" value={kind} onChange={(e) => setKind(e.target.value as CredentialKind)}>
                {(Object.keys(CREDENTIAL_KINDS) as CredentialKind[]).map((k) => (
                  <option key={k} value={k}>
                    {CREDENTIAL_KINDS[k].label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Certificate or license name">
            {(p) => <input {...p} className="field" required maxLength={120} placeholder={meta.placeholder} value={title} onChange={(e) => setTitle(e.target.value)} />}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Issuing body" optional>
              {(p) => <input {...p} className="field" maxLength={100} placeholder={meta.issuerPlaceholder} value={issuer} onChange={(e) => setIssuer(e.target.value)} />}
            </Field>
            <Field label="License / policy number" optional>
              {(p) => <input {...p} className="field figure" maxLength={60} placeholder="e.g. EC-2026-0412" value={reference} onChange={(e) => setReference(e.target.value)} />}
            </Field>
          </div>
          <div>
            <p className="mb-2 text-sm font-bold text-ink">Document photo <span className="font-normal text-ink-soft">(kept private for admin check)</span></p>
            <PhotoPicker value={docPhotos} onChange={setDocPhotos} max={1} label="Document photo" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" busy={busy} disabled={title.trim().length < 3}>Submit for review</Button>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </Tile>
  );
}
