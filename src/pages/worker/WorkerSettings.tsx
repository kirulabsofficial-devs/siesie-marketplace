import { useState } from "react";
import type { Photo } from "../../data/types";
import { useDb, findWorker, updateWorker, updateWorkerPhoto, addPortfolioPhoto, startDiditVerification, checkDiditVerification } from "../../data/store";
import { ProfilePhoto } from "../../components/ProfilePhoto";
import { SERVICES } from "../../config";
import { WorkerProfileForm } from "../../components/WorkerProfileForm";
import { Button, Gallery, LinkButton, PageHeader, Tile } from "../../components/ui";
import { PhotoPicker } from "../../components/PhotoPicker";
import { useAction, useToast } from "../../components/Toast";
import { useTitle } from "../../lib/hooks";
import { NotFound } from "../NotFound";

export function WorkerSettings() {
  useTitle("Your profile · Siesie");
  const worker = useDb((d) => findWorker(d, d.session!.userId));
  const run = useAction();
  const toast = useToast();
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [verifying, setVerifying] = useState(false);
  if (!worker) return <NotFound />;
  return <>
    <PageHeader title="Your profile" lead={`Verification: ${worker.verification === "verified" ? "Verified by Didit" : worker.verification.replace("_", " ")}. Keep your services, areas and payout details up to date.`} actions={worker.verification === "verified" && <LinkButton variant="secondary" to={`/workers/${worker.id}`}>View public profile</LinkButton>} />
    <div className="max-w-3xl">
      {worker.verification !== "verified" && (
        <Tile flat className="mb-6 p-5 ring-2 ring-brand/30">
          <h2 className="font-bold">Didit identity verification required</h2>
          <p className="mt-2 text-sm text-ink-mid">
            {worker.verificationNote ?? "Complete automated Government ID and live selfie verification with Didit so your profile goes live to customers."}
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Button
              busy={verifying}
              onClick={async () => {
                setVerifying(true);
                try {
                  await startDiditVerification("/work?didit=1");
                  toast("Identity verified via Didit!");
                } catch (e) {
                  toast((e as Error).message, "error");
                } finally {
                  setVerifying(false);
                }
              }}
            >
              Verify identity with Didit
            </Button>
            {worker.ghanaCard?.diditSessionId && (
              <Button
                variant="secondary"
                busy={verifying}
                onClick={async () => {
                  setVerifying(true);
                  try {
                    const res = await checkDiditVerification(worker.ghanaCard?.diditSessionId);
                    toast(
                      res.verification === "verified"
                        ? "Identity verified by Didit! Your profile is now live."
                        : `Didit status: ${res.diditStatus}. Complete the Didit check to go live.`,
                    );
                  } catch (e) {
                    toast((e as Error).message, "error");
                  } finally {
                    setVerifying(false);
                  }
                }}
              >
                Check verification status
              </Button>
            )}
          </div>
        </Tile>
      )}
      <WorkerProfileForm worker={worker}
        before={<ProfilePhoto person={worker} subtitle={worker.services.map((s) => SERVICES[s].label).join(" · ") || worker.baseArea}
          note="Customers see it on your profile, in search and in messages; without one they see your initials."
          save={(avatar) => updateWorkerPhoto(worker.id, avatar)} />}
        onSave={(v) => run(() => updateWorker(worker.id, { services: v.services, baseArea: v.baseArea, areas: v.areas, serviceRadiusKm: v.serviceRadiusKm, serviceCenter: v.serviceCenter, bio: v.bio, pricing: v.pricing, availability: v.availability, payout: v.payout }), "Profile saved.")} />
      <Tile flat className="mt-8 p-5 sm:p-7"><h2 className="text-xl font-bold">Photos of your work</h2><Gallery photos={worker.portfolio} className="mt-4" /><div className="mt-5"><PhotoPicker value={photos} onChange={setPhotos} max={6} /></div><Button className="mt-4" disabled={!photos.length} onClick={async () => { if (await run(async () => { for (const p of photos) await addPortfolioPhoto(worker.id, p); }, "Portfolio updated.")) setPhotos([]); }}>Add to portfolio</Button></Tile>
    </div>
  </>;
}
