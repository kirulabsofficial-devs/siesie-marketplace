import { useState } from "react";
import { Link } from "react-router";
import { ArrowRightIcon, LightningIcon, MapPinIcon, SealCheckIcon, StarIcon } from "@phosphor-icons/react";
import type { ServiceId, Worker } from "../data/types";
import { SERVICES } from "../config";
import { SERVICE_PHOTOS } from "../data/serviceData";
import { formatDistance, isFastReplier, isWorkerAvailableNow, useGeoState, workerDistanceKm } from "../lib/geo";
import { useDb, workerReplyStats } from "../data/store";
import { priceFrom } from "../lib/pricing";
import { isCertifiedPro, verificationBadgeLabel } from "../lib/verification";
import { cn } from "../lib/cn";
import { Avatar } from "./ui";
import { FavoriteButton } from "./HomeCare";
import { ServiceIcon } from "./ServiceRail";

/**
 * Intentional stand-in for a missing photo: the service's icon on a quiet tiled
 * ground, with a line saying why. Never a broken-image icon or an empty box.
 */
export function PhotoPlaceholder({ service, label = "Portfolio photos coming soon", className }: { service: ServiceId; label?: string; className?: string }) {
  return (
    <div className={cn("photo-placeholder", className)} role="img" aria-label={`${SERVICES[service].label}: ${label}`}>
      <ServiceIcon service={service} size={64} className="photo-placeholder-icon" />
      <span className="photo-placeholder-label">{label}</span>
    </div>
  );
}

/** The photo that best represents a pro: their own portfolio first, then their service's photo. */
export function workerCoverPhoto(worker: Worker): string | undefined {
  const first = worker.portfolio[0];
  return first?.src || (first ? SERVICE_PHOTOS[first.id] : undefined) || SERVICE_PHOTOS[`svc-${worker.services[0]}`];
}

/**
 * A pro in search results. `service` is the trade the search matched (shown instead of their
 * main one) and `need` the customer's words: both travel to the profile and on into the request.
 */
/** A pro's profile, carrying the matched service and the customer's words on into the request. */
export function proProfileHref(worker: Pick<Worker, "id" | "services">, service: ServiceId, need?: string) {
  const context = new URLSearchParams({ ...(service !== worker.services[0] || need ? { service } : {}), ...(need ? { need } : {}) });
  return `/workers/${worker.id}${context.size ? `?${context}` : ""}`;
}

export function ProCard({ worker, rating, reviews, distanceKm, service: matched, need }: { worker: Worker; rating: number | null; reviews: number; distanceKm?: number | null; service?: ServiceId | null; need?: string }) {
  const { location } = useGeoState();
  const replyStats = useDb((d) => workerReplyStats(d, worker.id));
  const fast = isFastReplier(replyStats);
  const availableNow = isWorkerAvailableNow(worker);
  const service = matched && worker.services.includes(matched) ? matched : worker.services[0];
  const [photoFailed, setPhotoFailed] = useState(false);
  const photo = photoFailed ? undefined : workerCoverPhoto(worker);
  const resolvedDistance = distanceKm !== undefined ? distanceKm : location ? workerDistanceKm(worker, location) : null;
  const distText = formatDistance(resolvedDistance);
  const profile = proProfileHref(worker, service, need);
  return (
    <article className="pro-card">
      <div className="pro-card-photo">
        {photo ? <img src={photo} alt={`${SERVICES[service].label} work by ${worker.name}`} loading="lazy" decoding="async" onError={() => setPhotoFailed(true)} /> : <PhotoPlaceholder service={service} />}
        {worker.verification === "verified" && (
          <span className="pro-card-verified">
            <SealCheckIcon size={14} aria-hidden /> {verificationBadgeLabel(worker)}
            {isCertifiedPro(worker) && " · Certified"}
          </span>
        )}
        <div className="pro-card-favorite"><FavoriteButton id={worker.id} name={worker.name} size="md" /></div>
      </div>
      <div className="pro-card-body">
        <div className="pro-card-person">
          <Avatar name={worker.name} id={worker.id} size="md" />
          <div>
            <h3><Link to={profile} className="pro-card-name">{worker.name}</Link></h3>
            <p className="pro-card-service">{SERVICES[service].worker}{worker.yearsExperience ? ` · ${worker.yearsExperience} yrs` : ""}</p>
          </div>
        </div>
        <p className="pro-card-meta">
          <span><MapPinIcon size={14} aria-hidden />{worker.baseArea}{distText ? ` · ${distText}` : ""}</span>
          <span className="pro-card-rating">
            {rating === null ? <span className="pro-card-new">New on Siesie</span> : <><StarIcon size={14} aria-hidden /><strong>{rating.toFixed(1)}</strong><span>({reviews})<span className="sr-only"> reviews</span></span></>}
          </span>
        </p>
        {(availableNow || fast) && (
          <p className="pro-card-signals">
            {availableNow && <span className="pro-card-available"><span className="pro-card-dot" aria-hidden />Available now</span>}
            {fast && <span title={`Median first reply over the last ${replyStats!.count} requests`}><LightningIcon size={14} aria-hidden />Usually replies in {replyStats!.medianMins < 5 ? "under 5" : replyStats!.medianMins} min</span>}
          </p>
        )}
        <p className="pro-card-bio">{worker.bio || "This pro hasn't written an introduction yet."}</p>
        <div className="pro-card-bottom">
          <p><span>Starting from</span><strong className="figure">{priceFrom(worker)}</strong> <small>{worker.pricing.unit}</small></p>
          <span className="pro-card-link" aria-hidden>View<ArrowRightIcon size={16} /></span>
        </div>
      </div>
    </article>
  );
}
