import { useState } from "react";
import type { Photo } from "../../data/types";
import { useDb, findWorker, updateWorker, updateWorkerPhoto, addPortfolioPhoto } from "../../data/store";
import { ProfilePhoto } from "../../components/ProfilePhoto";
import { SERVICES } from "../../config";
import { WorkerProfileForm } from "../../components/WorkerProfileForm";
import { Button, Gallery, LinkButton, PageHeader, Tile } from "../../components/ui";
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
    </div>
  </>;
}
