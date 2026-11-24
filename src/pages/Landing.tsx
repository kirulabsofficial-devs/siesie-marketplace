import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowRightIcon, ArrowUpRightIcon, CaretDownIcon, CheckIcon, CopyIcon, CrosshairIcon, GiftIcon, LockKeyIcon, MagnifyingGlassIcon, MapPinIcon, SealCheckIcon, ShareNetworkIcon, ShieldCheckIcon } from "@phosphor-icons/react";
import { ServiceIcon } from "../components/ServiceRail";
import { AREAS, BRAND, SERVICES, SERVICE_IDS } from "../config";
import type { EscrowState, ServiceId } from "../data/types";
import { findCustomer, useDb, workerStats } from "../data/store";
import { SERVICE_PHOTOS } from "../data/serviceData";
import { Button, FilterChip, LinkButton } from "../components/ui";
import { ProCard } from "../components/ProCard";
import { MoneyTrack } from "../components/MoneyTrack";
import { KenteBand } from "../components/Kente";
import { useToast } from "../components/Toast";
import { customerReferralCode } from "../lib/loyaltyPolicy";
import { detectLocation, setManualLocation, useGeoState, workerCoversLocation, workerDistanceKm } from "../lib/geo";
import { useTitle } from "../lib/hooks";
import { readQuery } from "../lib/serviceSearch";
import { pluralWorker } from "../components/SearchMatch";
import { SearchCombobox } from "../components/SearchCombobox";
import { useReveal } from "../lib/motion";
import { LIVE_BACKEND } from "../data/runtime";

/** The six everyday services the storefront leads with. All twenty live in search. */
const CATEGORIES: { label: string; service: ServiceId }[] = [
  { label: "Home cleaning", service: "cleaning" },
  { label: "Tiling & finishes", service: "tiling" },
  { label: "Plumbing", service: "plumbing" },
  { label: "Electrical", service: "electrical" },
  { label: "Carpentry", service: "carpentry" },
  { label: "Repairs & maintenance", service: "maintenance" },
];

export function Landing() {
  useTitle(`${BRAND.name} · Your home. Sorted.`);
  const ref = useReveal();
  return (
    <div className="storefront" ref={ref}>
      <HomeHero />
      <SiesieStandard />
      <section className="sf-section" id="services" aria-labelledby="services-title">
        <SectionHeading eyebrow="A little help goes a long way" title="One home. Every service." id="services-title" link={{ to: "/search", label: `All ${SERVICE_IDS.length} services` }} />
        <div className="category-grid">
          {CATEGORIES.map(({ label, service }, i) => (
            <Link key={service} className="category-tile group" to={`/search?service=${service}`} data-reveal style={{ "--i": i } as React.CSSProperties}>
              {/* The PNGs keep at least a 4.4% transparent margin, so 105% at rest and 110% on hover never clip. */}
              <span className="category-icon">
                <ServiceIcon service={service} fill eager className="scale-105 transition-transform duration-200 ease-out group-hover:scale-110 motion-reduce:transition-none motion-reduce:group-hover:scale-105" />
              </span>
              <strong className="category-title">{label}</strong>
              <ArrowUpRightIcon className="category-arrow" size={16} weight="bold" aria-hidden />
            </Link>
          ))}
        </div>
      </section>
      <FeaturedServices />
      <FeaturedPros />
      <HowItWorks />
      {!LIVE_BACKEND && <PaymentProtection />}
      <ForPros />
      <Faq />
    </div>
  );
}

function SectionHeading({ eyebrow, title, id, lead, link }: { eyebrow: string; title: string; id?: string; lead?: string; link?: { to: string; label: string } }) {
  return (
    <div className="sf-heading">
      <div>
        <p className="sf-eyebrow">{eyebrow}</p>
        <h2 id={id}>{title}</h2>
        {lead && <p className="sf-lead">{lead}</p>}
      </div>
      {link && <Link className="sf-text-link" to={link.to}>{link.label}<ArrowRightIcon size={16} aria-hidden /></Link>}
    </div>
  );
}

function HomeHero() {
  const navigate = useNavigate();
  const { location, status, error: geoError } = useGeoState();
  // What needs doing, in the customer's own words: "leaking pipes", "sparking socket".
  const [need, setNeed] = useState("");
  const reading = useMemo(() => readQuery(need), [need]);
  const hint = reading.service ?? (reading.candidates.length === 1 ? reading.candidates[0].service : null);
  const [area, setArea] = useState(() => location?.area ?? "");
  useEffect(() => {
    if (location?.area && !area) setArea(location.area);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location?.area]);
  const go = (text: string, service: ServiceId | null = null) => {
    const params = new URLSearchParams();
    if (text.trim()) params.set("q", text.trim());
    if (service) params.set("service", service);
    if (area) params.set("area", area);
    navigate(`/search${params.size ? `?${params}` : ""}`);
  };
  const search = (event: React.FormEvent) => { event.preventDefault(); go(need); };
  const locate = async () => {
    const loc = await detectLocation();
    if (loc) setArea(loc.area);
  };
  return (
    <section className="home-hero" aria-label="Find help for your home">
      <div className="hero-stage hero-brand on-brand">
        <div className="hero-copy">
          {/* <p className="hero-eyebrow"><span>Local hands.</span> <span>Good work.</span></p> */}
          <h1>Your home.<br /><span>Sorted.</span></h1>
          <p className="hero-intro"><span></span></p>
        </div>
        <div className="hero-visual">
          <div className="hero-photo-frame">
            <img src={SERVICE_PHOTOS["svc-cleaning"]} alt="A home professional adding the finishing touches to a freshly cleaned room" width={560} height={640} fetchPriority="high" />
          </div>
          <p className="hero-proof"><SealCheckIcon size={16} aria-hidden /><span><strong>Ghana Card checked</strong><small>Every pro on Siesie</small></span></p>
        </div>

        <form className="hero-search" onSubmit={search} role="search" aria-label="Find a worker">
          <SearchCombobox id="home-need" label="What needs doing?" value={need} onChange={setNeed} area={area || null}
            placeholder="Leaking pipe, sparking socket, overgrown grass…" onSearch={(text) => go(text)} onService={(s, text) => go(text, s)}
            field={(input) => (
              <div className="hero-field">
                <span className="hero-field-row">
                  <label className="hero-field-label" htmlFor="home-need">What needs doing?</label>
                  {/* The trade the words point to, as they're typed. */}
                  <span className="hero-match" aria-hidden>
                    {hint ? <><ServiceIcon service={hint} size={18} />{pluralWorker(hint)}</> : reading.ambiguous ? `${reading.candidates.length} trades fit` : ""}
                  </span>
                </span>
                <span className="hero-field-control">
                  <MagnifyingGlassIcon size={20} aria-hidden />
                  {input}
                </span>
              </div>
            )} />
          <div className="hero-field">
            <span className="hero-field-row">
              <label className="hero-field-label" htmlFor="home-area">Neighbourhood</label>
              <button type="button" className="hero-locate tap-target" onClick={locate} disabled={status === "locating"}>
                <CrosshairIcon size={16} aria-hidden />
                {status === "locating" ? "Locating…" : location?.source === "gps" ? `Near ${location.area}` : "Use my location"}
              </button>
            </span>
            <span className="hero-field-control">
              <MapPinIcon size={20} aria-hidden />
              <select id="home-area" value={area} onChange={(e) => { const val = e.target.value; setArea(val); if (val) setManualLocation(val); }}>
                <option value="">Choose your area</option>
                {AREAS.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
              <CaretDownIcon size={16} aria-hidden />
            </span>
          </div>
          <button type="submit" className="hero-submit">Find a worker <ArrowRightIcon size={20} aria-hidden /></button>
        </form>
        {geoError && <p role="status" className="hero-geo-error">{geoError}</p>}

        <div className="hero-popular">
          <span>Popular:</span>
          <Link to="/search?service=cleaning">Deep cleaning</Link>
          <Link to="/search?service=tiling">Bathroom tiling</Link>
          <Link to="/search?service=plumbing">Plumbing</Link>
        </div>
      </div>
    </section>
  );
}

function SiesieStandard() {
  const toast = useToast();
  const customer = useDb((d) => (d.session?.role === "customer" ? findCustomer(d, d.session.userId) : undefined));
  const code = customer ? customerReferralCode(customer) : "SIESIE25";
  const shareUrl = `${typeof window !== "undefined" ? window.location.origin : "https://siesie.app"}/?ref=${encodeURIComponent(code)}`;
  const whatsappText = `Book a verified plumber, cleaner, tiler or electrician on Siesie and get GH₵ 25 off your first booking with my link: ${shareUrl}`;
  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(whatsappText)}`;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast(`Referral link copied! Share it to give GH₵ 25 and get GH₵ 25.`);
    } catch {
      toast(`Use code ${code} for GH₵ 25 off.`);
    }
  };

  return (
    <section className="sf-standard" aria-labelledby="loyalty-ad-title">
      <div className="sf-section">
        <div
          data-reveal
          className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-card)] border border-brand-edge bg-brand-wash/75 p-4 sm:p-5"
        >
          <div className="flex items-start gap-3.5">
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-brand-fill text-on-brand">
              <GiftIcon size={22} weight="fill" aria-hidden />
            </span>
            <div>
              <p className="text-xs font-extrabold uppercase tracking-wider text-brand">
                Siesie Loyalty &amp; Referral
              </p>
              <h2 id="loyalty-ad-title" className="font-display text-lg font-bold leading-snug text-ink sm:text-xl">
                Get <span className="figure">GH₵ 25</span> off when you refer a friend or book again.
              </h2>
              <p className="mt-1 text-sm text-ink-mid">
                Refer a friend to give them <span className="figure font-bold">GH₵ 25</span> off their first booking and get <span className="figure font-bold">GH₵ 25</span> off yours—or book twice to get <span className="figure font-bold">GH₵ 25</span> off your next job.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="press inline-flex min-h-10 items-center gap-1.5 rounded-full bg-brand-fill px-4 text-sm font-bold text-on-brand hover:bg-brand-hover"
            >
              <ShareNetworkIcon size={16} weight="bold" aria-hidden />
              Refer &amp; get GH₵ 25
            </a>
            <button
              type="button"
              onClick={() => void copyLink()}
              className="press inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line-strong bg-tile px-3.5 text-sm font-bold text-ink hover:bg-grout"
            >
              <CopyIcon size={15} aria-hidden />
              Copy link
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function FeaturedServices() {
  const items = [
    { service: "cleaning", label: "A fresh start", detail: "Home cleaning", photo: "svc-cleaning", alt: "A professional cleaning a bright living room" },
    { service: "tiling", label: "A finer finish", detail: "Tiling & finishes", photo: "svc-tiling", alt: "A bathroom finished with carefully laid tiles" },
    { service: "maintenance", label: "Back to brilliant", detail: "Repairs & maintenance", photo: "svc-maintenance", alt: "A tradesperson repairing a home electrical installation" },
  ];
  return (
    <section className="sf-section featured-services" aria-labelledby="featured-title">
      <SectionHeading eyebrow="Make room for better" title="Little upgrades. Big smiles." id="featured-title" link={{ to: "/search", label: "Explore services" }} />
      <div className="featured-grid">
        {items.map((s, i) => (
          <Link className="featured-card" key={s.service} to={`/search?service=${s.service}`} data-reveal style={{ "--i": i } as React.CSSProperties}>
            <span className="featured-photo"><img src={SERVICE_PHOTOS[s.photo]} alt={s.alt} loading="lazy" decoding="async" /></span>
            <span className="featured-copy"><small>{s.detail}</small><strong>{s.label}</strong></span>
            <span className="featured-go" aria-hidden><ArrowUpRightIcon size={18} /></span>
          </Link>
        ))}
      </div>
    </section>
  );
}

const PRO_FILTERS: { id: ServiceId | "all"; label: string }[] = [
  { id: "all", label: "All services" },
  { id: "tiling", label: "Tiling" },
  { id: "cleaning", label: "Cleaning" },
  { id: "maintenance", label: "Home maintenance" },
  { id: "plumbing", label: "Plumbing" },
  { id: "electrical", label: "Electrical" },
];

function FeaturedPros() {
  const [filter, setFilter] = useState<ServiceId | "all">("all");
  const { location } = useGeoState();
  const workers = useDb((d) => d.workers.filter((w) => w.verification === "verified").map((w) => ({
    w,
    stats: workerStats(d, w.id),
    distanceKm: location ? workerDistanceKm(w, location) : null,
    covers: location ? workerCoversLocation(w, location.area, location) : true,
  })).sort((a, b) => {
    if (location) {
      if (a.covers !== b.covers) return a.covers ? -1 : 1;
      if (a.distanceKm !== null && b.distanceKm !== null && a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    }
    return (b.stats.rating ?? 0) - (a.stats.rating ?? 0) || b.stats.reviews - a.stats.reviews;
  }));
  const filtered = workers.filter(({ w }) => filter === "all" || w.services.includes(filter)).slice(0, 4);
  return (
    <section className="sf-band" aria-labelledby="pros-title">
      <div className="sf-section">
        <SectionHeading
          eyebrow="Meet your next helping hand"
          title="Good people. Great work."
          id="pros-title"
          lead={location ? `Verified professionals near ${location.area}, and across Ghana.` : "Get to know the professionals behind a job well done."}
          link={{ to: "/search", label: "Meet all professionals" }}
        />
        <div className="pro-filters" role="group" aria-label="Filter professionals by service">
          {PRO_FILTERS.map((f) => <FilterChip key={f.id} active={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</FilterChip>)}
        </div>
        <div className="pro-grid pro-rail" aria-live="polite">
          {filtered.map(({ w, stats, distanceKm }) => <ProCard key={w.id} worker={w} rating={stats.rating} reviews={stats.reviews} distanceKm={distanceKm} />)}
        </div>
        {!filtered.length && (
          <div className="sf-empty">
            <p><strong>No verified {filter === "all" ? "professionals" : `${SERVICES[filter].label.toLowerCase()} pros`} yet.</strong> New pros are verified every week.</p>
            <button type="button" onClick={() => setFilter("all")}>Show all services</button>
          </div>
        )}
        {!LIVE_BACKEND && <p className="sf-note">These are sample profiles in this preview.</p>}
      </div>
    </section>
  );
}

function HowItWorks() {
  const steps = [
    { title: "Find your person", text: "Explore services, compare profiles and read reviews from real customers. Choose a pro who fits your home." },
    LIVE_BACKEND
      ? { title: "Make a plan", text: "Tell them what you need and when. Your pro reviews the request and sends a clear quote." }
      : { title: "Make a plan", text: "Tell them what you need and when, agree a quote, then secure the booking with Mobile Money or card." },
    LIVE_BACKEND
      ? { title: "Stay in touch", text: "Message your pro, ask questions and keep the scope, date and quote together in one place." }
      : { title: "Enjoy the result", text: "Your pro gets to work. Check the finished job, then confirm so their payment is released." },
  ];
  return (
    <section className="sf-section how-section" id="how-it-works" aria-labelledby="how-title">
      <SectionHeading eyebrow="Less organising. More living." title="A better home, in three steps." id="how-title" />
      <ol className="how-grid">
        {steps.map((step, i) => (
          <li key={step.title} data-reveal style={{ "--i": i } as React.CSSProperties}>
            <span className="step-number" aria-hidden>0{i + 1}</span>
            <h3>{step.title}</h3>
            <p>{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

type PaymentStep = "unpaid" | "working" | "check" | "released" | "disputed" | "settled";
const DEMO: Record<PaymentStep, { state: EscrowState; title: string; copy: string }> = {
  unpaid: { state: "unpaid", title: "A price you both agree on", copy: "Kwame quoted GH₵ 1,850 for bathroom tiling. Nothing has been paid yet." },
  working: { state: "held", title: "Held safely while work happens", copy: "Your payment is held by Siesie. Kwame can see the funds are secured before he starts." },
  check: { state: "held", title: "Your turn to check the work", copy: "The job is complete. Inspect the result and confirm, or report an issue within the inspection window." },
  released: { state: "released", title: "Great work. Payment released.", copy: "After you confirm, the money goes to your professional." },
  disputed: { state: "disputed", title: "An issue? The payment stays put.", copy: "The funds stay frozen while the issue is reviewed and a resolution is agreed." },
  settled: { state: "split", title: "A fair resolution", copy: "In this example, GH₵ 370 returns to you and the rest covers the work and platform fee." },
};

function PaymentProtection() {
  const [step, setStep] = useState<PaymentStep>("unpaid");
  const hours = useDb((d) => d.settings.confirmWindowHours);
  const demo = DEMO[step];
  const actions: Record<PaymentStep, { label: string; to: PaymentStep; variant?: "primary" | "secondary" | "danger" }[]> = {
    unpaid: [{ label: "Try a demo payment", to: "working" }], working: [{ label: "Kwame finishes the work", to: "check" }], check: [{ label: "Job looks good", to: "released" }, { label: "Report an issue", to: "disputed", variant: "danger" }], released: [{ label: "Start over", to: "unpaid", variant: "secondary" }], disputed: [{ label: "See the resolution", to: "settled", variant: "secondary" }], settled: [{ label: "Start over", to: "unpaid", variant: "secondary" }],
  };
  return (
    <section className="sf-section protection-section" id="how-payment-works" aria-labelledby="protection-title">
      <div className="protection-panel hero-brand on-brand">
        <div className="protection-copy">
          <p className="hero-eyebrow"><LockKeyIcon size={14} aria-hidden /> Siesie escrow protection</p>
          <h2 id="protection-title">Money that only moves when the work is done.</h2>
          <p>Your payment is held securely while the work happens, so you can check the result before your pro is paid.</p>
          <ul>
            <li><CheckIcon size={18} weight="bold" aria-hidden /> Pay with Mobile Money or card</li>
            <li><CheckIcon size={18} weight="bold" aria-hidden /> {hours} hours to inspect the finished work</li>
            <li><CheckIcon size={18} weight="bold" aria-hidden /> Dispute support if something isn't right</li>
          </ul>
        </div>
        <div className="protection-demo">
          <div className="demo-heading"><span><ShieldCheckIcon size={18} aria-hidden /> Your payment journey</span><small>Interactive demo</small></div>
          <div className="demo-job"><small>Bathroom retiling</small><strong>Kwame Asante</strong><p>East Legon · Agreed quote <span className="figure">GH₵ 1,850</span></p></div>
          <MoneyTrack state={demo.state} amount={1850} workerName="Kwame" size="md" split={step === "settled" ? { toWorker: 1480, toCustomer: 370 } : undefined} />
          <div className="demo-explanation" aria-live="polite"><h3>{demo.title}</h3><p>{demo.copy}</p></div>
          <div className="demo-actions">{actions[step].map((a) => <Button key={a.label} size="sm" variant={a.variant ?? "primary"} onClick={() => setStep(a.to)}>{a.label}</Button>)}</div>
          <p className="demo-footnote"><LockKeyIcon size={13} aria-hidden /> A walkthrough only. No money moves.</p>
        </div>
      </div>
    </section>
  );
}

function ForPros() {
  return (
    <section className="sf-section" aria-labelledby="pros-invite-title">
      <div className="worker-invite">
        <div className="worker-invite-photo">
          <img src={SERVICE_PHOTOS["svc-maintenance"]} alt="A tradesperson working on a home electrical installation" loading="lazy" decoding="async" />
          <KenteBand className="worker-kente" />
        </div>
        <div className="worker-invite-copy">
          <p className="sf-eyebrow">For service pros</p>
          <h2 id="pros-invite-title">Good work deserves to be found.</h2>
          <p>{LIVE_BACKEND ? "Join with your Ghana Card, build a profile that shows your craft, and send quotes to customers in your area." : "Join with your Ghana Card, build a profile that shows your craft, and see that payment is secured before work begins."}</p>
          <ul>
            <li><CheckIcon size={17} weight="bold" aria-hidden /> Free to join</li>
            <li><CheckIcon size={17} weight="bold" aria-hidden /> Customers near your base area</li>
            <li><CheckIcon size={17} weight="bold" aria-hidden /> Manage jobs from your phone</li>
          </ul>
          <div className="worker-invite-actions">
            <LinkButton to="/join" size="lg">Join with Ghana Card <ArrowRightIcon size={18} aria-hidden /></LinkButton>
            <Link to="/login?as=worker" className="worker-signin">Already a pro? Sign in</Link>
          </div>
        </div>
      </div>
    </section>
  );
}

function Faq() {
  const hours = useDb((d) => d.settings.confirmWindowHours);
  const questions = [
    { question: "Where can I book a service?", answer: "Siesie connects you with professionals across Accra, Tema and Kumasi. Choose your neighbourhood when you search, or allow location access to see the pros closest to you." },
    { question: "How do I choose the right professional?", answer: "Compare each professional's work, service packages, experience and customer reviews. Verified profiles have passed the Ghana Card identity check. Send a booking request to agree on the scope and final quote." },
    LIVE_BACKEND
      ? { question: "Can I pay through Siesie?", answer: "Yes. Create an account, request a booking, receive a quote, message your professional and pay for the service securely in the app." }
      : { question: "When is my professional paid?", answer: `Your payment is held while the work is in progress. After it's finished, you have ${hours} hours to inspect it. Your confirmation, or the end of that window without a dispute, releases the payment.` },
    LIVE_BACKEND
      ? { question: "How do I discuss my booking?", answer: "Open Messages to talk with your professional. Your booking keeps the scope, proposed date and quote together." }
      : { question: "What if something isn't right?", answer: "Report the issue from your booking during the inspection window, with photos if you can. The payment stays frozen while the dispute is reviewed." },
  ];
  return (
    <section className="sf-section faq-section" aria-labelledby="faq-title">
      <div>
        <p className="sf-eyebrow">Frequently asked questions</p>
        <h2 id="faq-title">FAQs</h2>
        {/* <p className="sf-lead">Still wondering? Message us on WhatsApp at <a href={`https://wa.me/${BRAND.supportWhatsApp.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer">{BRAND.supportWhatsApp}</a> or email <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a>.</p> */}
      </div>
      <div className="faq-list">
        {questions.map((q) => <details key={q.question}><summary>{q.question}<CaretDownIcon size={20} aria-hidden /></summary><p>{q.answer}</p></details>)}
      </div>
    </section>
  );
}
