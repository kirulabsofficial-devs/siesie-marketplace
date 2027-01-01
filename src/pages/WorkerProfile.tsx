import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ArrowLeftIcon, ArrowRightIcon, CalendarBlankIcon, ChatCircleIcon, CheckCircleIcon, CheckIcon, ClockIcon, ImagesIcon, MapPinIcon, ReceiptIcon, SealCheckIcon, ShieldCheckIcon, StarIcon, ToolboxIcon, type Icon as PhosphorIcon, type IconWeight } from "@phosphor-icons/react";
import { BRAND, CREDENTIAL_KINDS, REVIEW_TAGS, SERVICES, WEEKDAYS } from "../config";
import { findCustomer, findWorker, useDb, useSessionState, workerStats } from "../data/store";
import { MessageLink } from "../components/MessageLink";
import { Avatar, Button, EmptyState, Gallery, IconButton, Segmented, Stars, Tile } from "../components/ui";
import { FavoriteButton, ShareProAndReferralCard } from "../components/HomeCare";
import { PhotoPlaceholder, workerCoverPhoto } from "../components/ProCard";
import { PortfolioGallery } from "../components/Lightbox";
import { PortfolioEditor } from "../components/PortfolioEditor";
import { SERVICE_TIERS, type ServiceTier } from "../data/serviceData";
import { DEFAULT_SERVICE_RADIUS_KM, formatDistance, useGeoState, workerDistanceKm } from "../lib/geo";
import { priceFrom } from "../lib/pricing";
import { date, firstName, money } from "../lib/format";
import { cn } from "../lib/cn";
import { useTitle } from "../lib/hooks";
import { titleFrom } from "../lib/serviceSearch";
import type { Photo, ReviewTag, ServiceId } from "../data/types";
import { useReveal } from "../lib/motion";
import { isCertifiedPro, verificationBadgeLabel, verifiedCredentials } from "../lib/verification";
import { NotFound } from "./NotFound";

/** What every booking includes. */
const PROMISES: { icon: PhosphorIcon; label: string; weight?: IconWeight }[] = [
  { icon: ShieldCheckIcon, label: "MoMo escrow · 48h to inspect" },
  { icon: ToolboxIcon, label: "Brings professional tools" },
  { icon: CheckIcon, label: "Site cleaned afterwards", weight: "bold" },
];

export function WorkerProfile() {
  const { ready, error } = useSessionState();
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const worker = useDb((d) => findWorker(d, id));
  const stats = useDb((d) => workerStats(d, id));
  const reviews = useDb((d) => {
    const fromJobs: Array<{
      id: string;
      rating: number;
      text: string;
      tags: ReviewTag[];
      photos: Photo[];
      at: string;
      reviewerName: string;
      meta: string;
    }> = d.jobs
      .filter((j) => j.workerId === id && j.customerReview)
      .map((j) => {
        const c = findCustomer(d, j.customerId);
        return {
          id: j.id,
          rating: j.customerReview!.rating,
          text: j.customerReview!.text,
          tags: j.customerReview!.tags ?? [],
          photos: j.customerReview!.photos ?? [],
          at: j.customerReview!.at,
          reviewerName: c ? firstName(c.name) : "Verified customer",
          meta: [j.area, j.title].filter(Boolean).join(" · "),
        };
      });
    const seen = new Set(fromJobs.map((r) => `${r.at}|${r.rating}|${r.text}`));
    const fromPublic = (d.reviews ?? [])
      .filter((r) => r.workerId === id && !seen.has(`${r.at}|${r.rating}|${r.text ?? ""}`))
      .map((r, i) => ({
        id: `pub-${i}-${r.at}`,
        rating: r.rating,
        text: r.text ?? "",
        tags: r.tags ?? [],
        photos: [] as Photo[],
        at: r.at,
        reviewerName: r.name || "Verified customer",
        meta: r.service && SERVICES[r.service] ? SERVICES[r.service].label : "Verified booking",
      }));
    return [...fromJobs, ...fromPublic].sort((a, b) => b.at.localeCompare(a.at));
  });
  const tagCounts = Object.entries(
    reviews.reduce<Partial<Record<ReviewTag, number>>>((acc, r) => {
      for (const tag of r.tags) acc[tag] = (acc[tag] ?? 0) + 1;
      return acc;
    }, {}),
  )
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    .slice(0, 4) as Array<[ReviewTag, number]>;
  const certs = verifiedCredentials(worker);
  const certified = isCertifiedPro(worker);
  const isCustomer = useDb((d) => d.session?.role === "customer");
  const isOwnProfile = useDb((d) => d.session?.role === "worker" && d.session.userId === id);
  const [editingPortfolio, setEditingPortfolio] = useState(false);
  const { location } = useGeoState();
  const distanceText = worker && location ? formatDistance(workerDistanceKm(worker, location)) : "";

  // Arriving from a search: the service it matched and the customer's words carry on into the request.
  const [params] = useSearchParams();
  const fromSearch = params.get("service") as ServiceId | null;
  const need = titleFrom(params.get("need") ?? "");
  const primary = fromSearch && worker?.services.includes(fromSearch) ? fromSearch : worker?.services[0] ?? "tiling";
  const tiers = SERVICE_TIERS[primary] || SERVICE_TIERS.tiling;
  const [selectedTierId, setSelectedTierId] = useState<ServiceTier["id"]>(tiers[0].id);
  const selectedTier = tiers.find((t) => t.id === selectedTierId) ?? tiers[0];
  const [coverFailed, setCoverFailed] = useState(false);

  const ref = useReveal<HTMLDivElement>([ready, worker?.id]);

  useTitle(worker ? `${worker.name} · ${SERVICES[primary].label} · ${BRAND.name}` : BRAND.name);

  if (!ready) return <div className="session-loading" role="status">Loading this worker…</div>;
  if (error && !worker) return <div className="session-loading" role="alert">{error}</div>;
  if (!worker || worker.verification !== "verified") return <NotFound />;

  const fn = firstName(worker.name);
  const cover = coverFailed ? undefined : workerCoverPhoto(worker);
  const tierPrice = Math.round(worker.pricing.from * selectedTier.priceMultiplier);
  const target = `/book/${worker.id}?service=${primary}&tier=${selectedTier.id}&title=${encodeURIComponent(need || `${selectedTier.label} ${SERVICES[primary].label} Package`)}`;
  const requestQuote = () => navigate(isCustomer ? target : `/login?as=customer&next=${encodeURIComponent(target)}`);
  const otherServices = worker.services.slice(1);

  return (
    // Bottom padding clears the fixed quote bar on phones, which replaces the tab bar here.
    <div ref={ref} className="profile-page">
      <div className="profile-topbar">
        <IconButton label="Go back" onClick={() => navigate(-1)}>
          <ArrowLeftIcon className="size-5" aria-hidden />
        </IconButton>
        <nav aria-label="Breadcrumb" className="profile-crumbs">
          <Link to="/search">Find a worker</Link>
          <span aria-hidden>/</span>
          <Link to={`/search?service=${primary}`}>{SERVICES[primary].label}</Link>
        </nav>
        <FavoriteButton id={worker.id} name={worker.name} size="lg" />
      </div>

      <div className="profile-cover" data-reveal="fade">
        {cover ? <img src={cover} alt={`Work by ${worker.name}`} onError={() => setCoverFailed(true)} /> : <PhotoPlaceholder service={primary} />}
      </div>

      <div className="profile-layout">
        <div className="profile-main">
          <header className="profile-identity" data-reveal>
            <Avatar name={worker.name} id={worker.id} src={worker.avatar} size="xl" className="profile-avatar" />
            <div className="min-w-0">
              <p className="profile-badges">
                <span className="profile-verified"><SealCheckIcon size={15} aria-hidden /> {verificationBadgeLabel(worker)}</span>
                {certified && <span className="profile-verified"><ShieldCheckIcon size={15} aria-hidden /> Certified / Commercial</span>}
                {worker.availableNow && <span className="profile-available"><span aria-hidden /> Available now</span>}
              </p>
              <h1>{worker.name}</h1>
              <p className="profile-role">{SERVICES[primary].worker} · {worker.yearsExperience} {worker.yearsExperience === 1 ? "year" : "years"} experience</p>
              <p className="profile-facts">
                <span><MapPinIcon size={16} aria-hidden />{worker.baseArea}{distanceText ? ` · ${distanceText}` : ""}</span>
                <span><Stars value={stats.rating} count={stats.reviews} size="md" /></span>
              </p>
            </div>
          </header>

          <Tile data-reveal className="profile-block">
            <h2>About {fn}</h2>
            <p className="profile-bio">{worker.bio || `${fn} hasn't written an introduction yet.`}</p>
            {otherServices.length > 0 && (
              <p className="profile-also">Also offers: {otherServices.map((s) => SERVICES[s].label).join(", ")}</p>
            )}
            <ul className="profile-promises">
              {PROMISES.map(({ icon: Icon, label, weight }) => (
                <li key={label}><Icon size={16} weight={weight} aria-hidden />{label}</li>
              ))}
            </ul>
            {certs.length > 0 && (
              <div className="mt-4 border-t border-line pt-4">
                <p className="eyebrow text-ink-soft">Verified credentials</p>
                <ul className="mt-2 flex flex-wrap gap-2">
                  {certs.map((c) => (
                    <li
                      key={c.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-celadon/35 bg-celadon-wash/70 px-3 py-1 text-xs font-bold text-celadon-deep"
                      title={c.issuer ? `${CREDENTIAL_KINDS[c.kind]?.label ?? c.kind} · ${c.issuer}` : CREDENTIAL_KINDS[c.kind]?.label}
                    >
                      <SealCheckIcon size={14} weight="fill" aria-hidden />
                      {c.title}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <MessageLink peerId={worker.id} className="mt-5 lg:hidden">{`Message ${fn}`}</MessageLink>
          </Tile>

          <Tile data-reveal className="profile-block">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2>Service packages</h2>
              <span className="text-sm text-ink-soft">Your final quote is agreed before you pay</span>
            </div>
            <Segmented className="mt-4" label="Choose a package" value={selectedTierId} onChange={setSelectedTierId} options={tiers.map((t) => ({ id: t.id, label: t.label, sub: t.badge }))} />
            {/* Keyed on the tier so switching replays the entry: new content arriving, not text silently swapping. */}
            <div key={selectedTier.id} className="profile-package animate-rise">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <h3>{selectedTier.label} package</h3>
                  <p>{selectedTier.summary}</p>
                </div>
                <div className="shrink-0 text-right">
                  <span className="block text-sm text-ink-soft">From</span>
                  <span className="figure text-xl font-bold text-ink sm:text-2xl">{money(tierPrice, { whole: true })}</span>
                </div>
              </div>
              <p className="profile-duration"><ClockIcon size={16} aria-hidden /> Usually takes {selectedTier.duration}</p>
              <p className="eyebrow mt-5 mb-2.5 text-ink-soft">What's included</p>
              <ul className="profile-includes">
                {selectedTier.includes.map((item) => (
                  <li key={item}><CheckCircleIcon size={20} weight="fill" />{item}</li>
                ))}
              </ul>
            </div>
          </Tile>

          <section data-reveal className="profile-section">
            {(!isOwnProfile || worker.portfolio.length > 0) && (
              <div className="profile-section-head">
                <h2>Past work</h2>
                <div className="flex items-center gap-3">
                  {worker.portfolio.length > 0 && <span className="text-sm text-ink-soft">{worker.portfolio.length} {worker.portfolio.length === 1 ? "photo" : "photos"}</span>}
                  {isOwnProfile && worker.portfolio.length > 0 && (
                    <Button type="button" variant="secondary" size="sm" onClick={() => setEditingPortfolio((v) => !v)}>
                      {editingPortfolio ? "Done" : "Edit photos"}
                    </Button>
                  )}
                </div>
              </div>
            )}
            {isOwnProfile && (worker.portfolio.length === 0 || editingPortfolio) && (
              <PortfolioEditor worker={worker} className={worker.portfolio.length > 0 ? "mb-4" : undefined} />
            )}
            {worker.portfolio.length > 0
              ? <PortfolioGallery photos={worker.portfolio} owner={worker.name} />
              : !isOwnProfile && <EmptyState icon={<ImagesIcon size={32} weight="duotone" />} title={`${fn} hasn't added photos yet`} body="Ask for photos of similar jobs in a message before you book." />}
          </section>

          <Tile data-reveal className="profile-block">
            <h2>Availability and coverage</h2>
            <ul className="profile-days">
              {WEEKDAYS.map((d, i) => {
                const on = worker.availability.days.includes(i);
                return (
                  <li key={d} className={cn(on ? "is-on" : "is-off")}>
                    <span aria-hidden>{d.slice(0, 2)}</span>
                    <span className="sr-only">{d}: {on ? "available" : "not available"}</span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 inline-flex items-center gap-2 text-[0.9375rem] text-ink-mid"><CalendarBlankIcon size={18} className="shrink-0 text-icon-soft" aria-hidden />{worker.availability.note || "Ask for a date that suits you."}</p>
            <div className="mt-5 border-t border-line pt-4">
              <p className="text-[0.9375rem] font-bold text-ink">Works up to {worker.serviceRadiusKm ?? DEFAULT_SERVICE_RADIUS_KM} km around {worker.baseArea}</p>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {worker.areas.map((a) => <span key={a} className="rounded-full bg-grout px-3 py-1.5 text-sm font-semibold text-ink-mid">{a}</span>)}
              </div>
            </div>
          </Tile>

          <ShareProAndReferralCard workerId={worker.id} workerName={worker.name} serviceLabel={SERVICES[primary].label} />

          <section data-reveal className="profile-section">
            <div className="profile-section-head">
              <div>
                <h2>Customer reviews</h2>
                <p className="mt-1 text-sm text-ink-soft">Only customers who booked {fn} through Siesie can leave a review.</p>
              </div>
              {stats.rating !== null && <span className="profile-score"><StarIcon size={18} weight="fill" aria-hidden /><strong className="figure">{stats.rating.toFixed(1)}</strong><span>· {stats.reviews} {stats.reviews === 1 ? "review" : "reviews"}</span></span>}
            </div>
            {tagCounts.length > 0 && (
              <div className="mb-4 flex flex-wrap gap-1.5" aria-label="Customer highlights">
                {tagCounts.map(([tag, count]) => (
                  <span key={tag} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-tile px-3 py-1 text-xs font-bold text-ink-mid">
                    <CheckIcon size={12} weight="bold" className="text-celadon-deep" aria-hidden />
                    {REVIEW_TAGS[tag]}
                    <span className="text-ink-faint">({count})</span>
                  </span>
                ))}
              </div>
            )}
            {reviews.length === 0 ? (
              <EmptyState icon={<StarIcon size={32} weight="duotone" />} title="No reviews yet" body={`${fn} is newly verified on Siesie. Reviews appear here after completed bookings.`} />
            ) : (
              <ul className="profile-reviews">
                {reviews.map((rev) => (
                  <li key={rev.id}>
                    <div className="flex items-center justify-between gap-3">
                      <Stars value={rev.rating} />
                      <time className="text-sm text-ink-faint" dateTime={rev.at}>{date(rev.at, true)}</time>
                    </div>
                    {rev.tags.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {rev.tags.map((t) => (
                          <span key={t} className="rounded-full bg-grout px-2.5 py-0.5 text-xs font-semibold text-ink-mid">
                            {REVIEW_TAGS[t]}
                          </span>
                        ))}
                      </div>
                    )}
                    {rev.text && <p className="mt-2.5 text-[0.9375rem] leading-relaxed text-ink-mid">“{rev.text}”</p>}
                    {rev.photos.length > 0 && <Gallery photos={rev.photos} className="mt-3" />}
                    <p className="mt-3 flex items-center gap-2 text-sm font-semibold text-ink-soft">
                      <Avatar name={rev.reviewerName} size="sm" className="!size-7 !text-[11px]" />
                      {rev.reviewerName}{rev.meta ? ` · ${rev.meta}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Desktop: a sticky quote panel beside the profile. Phones get the fixed bar below. */}
        <aside className="profile-aside" aria-label={`Request a quote from ${fn}`}>
          <div className="profile-quote-card">
            {need && <p className="profile-quote-need"><span>Your request</span>“{need}” · {SERVICES[primary].label}</p>}
            <p className="text-sm text-ink-soft">Starting from</p>
            <p className="mt-0.5"><span className="figure text-3xl font-bold tracking-tight text-ink">{priceFrom(worker)}</span> <span className="text-[0.9375rem] text-ink-soft">{worker.pricing.unit}</span></p>
            <div className="profile-quote-pick">
              <span>{selectedTier.label} package</span>
              <strong className="figure">{money(tierPrice, { whole: true })}</strong>
            </div>
            <button type="button" onClick={requestQuote} className="profile-cta">Request a quote <ArrowRightIcon size={18} aria-hidden /></button>
            <MessageLink peerId={worker.id} className="mt-2 w-full">{`Message ${fn}`}</MessageLink>
            <ul className="profile-quote-notes">
              <li><SealCheckIcon size={16} aria-hidden />{verificationBadgeLabel(worker)} by Siesie</li>
              <li><ShieldCheckIcon size={16} aria-hidden />MoMo &amp; card held in escrow until you approve</li>
              <li><ReceiptIcon size={16} aria-hidden />100% refund if your worker doesn't show</li>
              <li><ChatCircleIcon size={16} aria-hidden />Scope, date and quote kept together</li>
            </ul>
          </div>
        </aside>
      </div>

      {/* Quote bar for phones. The tab bar hides itself on /workers/*, so the two fixed bars never stack. */}
      <div className="profile-bar pb-safe">
        <div>
          <span className="block text-sm text-ink-soft">{selectedTier.label} package</span>
          <span className="figure text-lg font-bold text-ink">{money(tierPrice, { whole: true })}</span>
        </div>
        <button type="button" onClick={requestQuote} className="profile-cta">
          Request a quote
          <span className="sr-only"> from {worker.name}, {selectedTier.label} package from {money(tierPrice, { whole: true })}</span>
        </button>
      </div>
    </div>
  );
}
