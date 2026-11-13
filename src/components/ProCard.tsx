import { Link } from "react-router";
import { ArrowUpRight, BadgeCheck, MapPin, Star } from "lucide-react";
import type { Worker } from "../data/types";
import { SERVICES } from "../config";
import { SERVICE_PHOTOS } from "../data/serviceData";
import { formatDistance, useGeoState, workerDistanceKm } from "../lib/geo";
import { priceFrom } from "../lib/pricing";
import { Avatar, FavoriteButton } from "./ui";

export function ProCard({
  worker,
  rating,
  reviews,
  distanceKm,
  selectedOnMap,
  onLocateOnMap,
}: {
  worker: Worker;
  rating: number | null;
  reviews: number;
  distanceKm?: number | null;
  selectedOnMap?: boolean;
  onLocateOnMap?: () => void;
}) {
  const { location } = useGeoState();
  const service = worker.services[0];
  const photo = worker.portfolio[0]?.src || SERVICE_PHOTOS[worker.portfolio[0]?.id] || SERVICE_PHOTOS[`svc-${service}`];
  const resolvedDistance = distanceKm !== undefined ? distanceKm : location ? workerDistanceKm(worker, location) : null;
  const distText = formatDistance(resolvedDistance);
  return (
    <article className={`pro-card${selectedOnMap ? " ring-2 ring-cobalt-bright" : ""}`}>
      <div className="pro-card-photo">
        <img src={photo} alt={`${SERVICES[service].label} portfolio from ${worker.name}`} loading="lazy" decoding="async" />
        <span className="pro-card-verified"><BadgeCheck size={14} aria-hidden /> Verified pro</span>
        <div className="pro-card-favorite"><FavoriteButton id={worker.id} size="md" /></div>
      </div>
      <div className="pro-card-body">
        <div className="pro-card-meta"><span>{SERVICES[service].label}</span><span className="pro-card-rating"><Star size={13} aria-hidden />{rating === null ? "New pro" : <>{rating.toFixed(1)} <span>({reviews})</span></>}</span></div>
        <div className="pro-card-person"><Avatar name={worker.name} id={worker.id} size="sm" /><div><h3><Link to={`/workers/${worker.id}`}>{worker.name}</Link></h3><p>{onLocateOnMap ? <button type="button" onClick={onLocateOnMap} className="inline-flex cursor-pointer items-center gap-1 text-left hover:text-cobalt hover:underline" aria-label={`Show ${worker.name} on map`}><MapPin size={12} aria-hidden />{worker.baseArea}{distText ? ` · ${distText}` : ""}</button> : <><MapPin size={12} aria-hidden />{worker.baseArea}{distText ? ` · ${distText}` : ""}</>}</p></div></div>
        <p className="pro-card-bio">{worker.bio}</p>
        <div className="pro-card-bottom"><p><span>Starting from</span><strong>{priceFrom(worker)}</strong><small className="pro-price-unit"> {worker.pricing.unit}</small></p><Link to={`/workers/${worker.id}`} aria-label={`View ${worker.name}'s profile`} className="pro-card-link"><ArrowUpRight size={20} aria-hidden /></Link></div>
      </div>
    </article>
  );
}
