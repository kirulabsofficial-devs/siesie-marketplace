import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ArrowRightIcon, CheckCircleIcon, LockKeyIcon, SealCheckIcon } from "@phosphor-icons/react";
import { BRAND, SERVICES, SERVICE_IDS } from "../config";
import { SERVICE_PHOTOS } from "../data/serviceData";
import type { ServiceId } from "../data/types";
import { joinWaitlist, setPlatformNotice, useAppMode, type WaitlistEntry, type WaitlistResult } from "../data/platform";
import { Brand } from "../components/Brand";
import { ServiceIcon } from "../components/ServiceRail";
import { ThemeToggle } from "../components/ThemeSwitcher";
import { useTitle } from "../lib/hooks";
import { getPendingWorkerReferral, isPartnerCode } from "../lib/workerReferrals";
import { cn } from "../lib/cn";
import "../styles/waitlist.css";

const whatsapp = `https://wa.me/${BRAND.supportWhatsApp.replace(/\D/g, "")}`;
const instagram = BRAND.instagramUrl;
const CITIES: WaitlistEntry["city"][] = ["Accra", "Tema", "Kumasi", "Elsewhere"];
/** The six trades people ask for most, shown first; the rest are one tap away. */
const CORE: ServiceId[] = ["cleaning", "tiling", "plumbing", "electrical", "carpentry", "maintenance"];
type Role = WaitlistEntry["role"];

const WAITLIST_NAV_LINKS: { to: string; label: string }[] = [
  { to: "#services", label: "Services" },
  { to: "#standard", label: "The standard" },
  { to: "#for-customers", label: "For customers" },
  { to: "#for-pros", label: "For workers" },
  { to: "#join", label: "Join waitlist" },
  { to: "/partner", label: "Become a Partner Manager" },
  { to: "/login", label: "Team sign-in" },
];

export function WhatsAppSvg({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91C21.95 6.45 17.5 2 12.04 2Zm5.82 14.26c-.24.68-1.41 1.3-1.97 1.38-.51.08-1.16.11-1.88-.12-.44-.14-1-.33-1.72-.64-3.03-1.31-5.01-4.36-5.16-4.56-.15-.2-1.23-1.64-1.23-3.13 0-1.49.78-2.22 1.06-2.53.28-.3.6-.38.8-.38.2 0 .4 0 .58.01.18.01.43-.07.67.51.25.6.84 2.06.91 2.21.08.15.13.33.03.53-.1.2-.15.33-.3.5-.15.18-.32.4-.45.53-.15.15-.31.31-.13.61.18.3.79 1.3 1.7 2.11 1.17 1.04 2.15 1.36 2.45 1.51.3.15.48.13.66-.08.18-.2.76-.88.96-1.19.2-.3.4-.25.68-.15.28.1 1.77.83 2.07.98.3.15.51.23.58.35.08.13.08.73-.17 1.41Z" />
    </svg>
  );
}

export function InstagramSvg({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 2.16c3.2 0 3.58.01 4.85.07 1.17.05 1.8.25 2.23.41.56.22.96.48 1.38.9.42.42.68.82.9 1.38.16.42.36 1.06.41 2.23.06 1.27.07 1.65.07 4.85s-.01 3.58-.07 4.85c-.05 1.17-.25 1.8-.41 2.23a3.72 3.72 0 0 1-.9 1.38c-.42.42-.82.68-1.38.9-.42.16-1.06.36-2.23.41-1.27.06-1.65.07-4.85.07s-3.58-.01-4.85-.07c-1.17-.05-1.8-.25-2.23-.41a3.72 3.72 0 0 1-1.38-.9 3.72 3.72 0 0 1-.9-1.38c-.16-.42-.36-1.06-.41-2.23-.06-1.27-.07-1.65-.07-4.85s.01-3.58.07-4.85c.05-1.17.25-1.8.41-2.23.22-.56.48-.96.9-1.38.42-.42.82-.68 1.38-.9.42-.16 1.06-.36 2.23-.41 1.27-.06 1.65-.07 4.85-.07ZM12 0C8.74 0 8.33.01 7.05.07 5.78.13 4.9.33 4.14.63c-.79.31-1.46.72-2.13 1.39A5.88 5.88 0 0 0 .63 4.14C.33 4.9.13 5.78.07 7.05.01 8.33 0 8.74 0 12s.01 3.67.07 4.95c.06 1.27.26 2.15.56 2.91.31.79.72 1.46 1.39 2.13a5.88 5.88 0 0 0 2.12 1.38c.76.3 1.64.5 2.91.56 1.28.06 1.69.07 4.95.07s3.67-.01 4.95-.07c1.27-.06 2.15-.26 2.91-.56a5.88 5.88 0 0 0 2.13-1.38 5.88 5.88 0 0 0 1.38-2.13c.3-.76.5-1.64.56-2.91.06-1.28.07-1.69.07-4.95s-.01-3.67-.07-4.95c-.06-1.27-.26-2.15-.56-2.91a5.88 5.88 0 0 0-1.38-2.12A5.88 5.88 0 0 0 19.86.63C19.1.33 18.22.13 16.95.07 15.67.01 15.26 0 12 0Zm0 5.84A6.16 6.16 0 1 0 18.16 12 6.16 6.16 0 0 0 12 5.84Zm0 10.16A4 4 0 1 1 16 12a4 4 0 0 1-4 4Zm6.41-11.85a1.44 1.44 0 1 0 1.44 1.44 1.44 1.44 0 0 0-1.44-1.44Z" />
    </svg>
  );
}

/** Scrolls to the form, sets who is joining, and puts the cursor in the first field. */
function goToForm(setRole?: (role: Role) => void, role?: Role) {
  if (role && setRole) setRole(role);
  const form = document.getElementById("join");
  form?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  window.setTimeout(() => document.getElementById("wl-name")?.focus({ preventScroll: true }), 400);
}

/** The top bar for the waitlist and the team sign-in: the mark, and a top-right hamburger navigation menu. */
export function WaitlistHeader({ links = WAITLIST_NAV_LINKS }: { links?: { to: string; label: string }[] }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [menuOpen]);

  return (
    <header ref={headerRef} className="wl-header">
      <div className="wl-header-bar">
        <Brand to="/" />
        <div className="flex items-center gap-1">
          <ThemeToggle tone="plain" />
          {links.length > 0 && (
            <button
              type="button"
              className="wl-menu-toggle"
              aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
              aria-expanded={menuOpen}
              aria-controls="wl-hamburger-menu"
              onClick={() => setMenuOpen((o) => !o)}
            >
              {menuOpen ? (
                <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <path d="M4 7h16M4 12h16M4 17h16" />
                </svg>
              )}
            </button>
          )}
        </div>
      </div>

      {links.length > 0 && menuOpen && (
        <nav id="wl-hamburger-menu" className="wl-menu-panel" aria-label="Waitlist navigation">
          {links.map((l) =>
            l.to.startsWith("#") ? (
              <a
                key={l.label}
                href={l.to}
                onClick={() => setMenuOpen(false)}
              >
                {l.label}
              </a>
            ) : (
              <Link
                key={l.label}
                to={l.to}
                onClick={() => setMenuOpen(false)}
              >
                {l.label}
              </Link>
            ),
          )}
        </nav>
      )}
    </header>
  );
}

/**
 * What the public sees while Siesie is in waitlist mode. Editorial and open: the words and
 * one action on cream, real photography beside them, the trades, the three promises, who it's
 * for, and the form. The team signs in from the header or the footer.
 */
export function Waitlist() {
  useTitle(`${BRAND.name} · Your home, sorted.`);
  const { notice } = useAppMode();
  // Someone who opened a Partner Manager's link is a worker, and their partner's code goes with them.
  const partnerCode = usePartnerCode();
  const [role, setRole] = useState<Role>(partnerCode ? "provider" : "customer");
  useEffect(() => { if (window.location.hash === "#join") window.setTimeout(() => goToForm(), 100); }, []);
  return (
    <div className="waitlist-page">
      <WaitlistHeader />

      <main>
        {notice && (
          <div className="wl-notice" role="status">
            <LockKeyIcon size={18} weight="fill" aria-hidden />
            <p>{notice}</p>
            <button type="button" onClick={() => setPlatformNotice("")}>Dismiss</button>
          </div>
        )}

        <section className="wl-hero" aria-labelledby="wl-title">
          <div className="wl-hero-copy">
            <h1 id="wl-title">Your home, sorted.</h1>
            <p className="wl-lede">Verified workers in Accra, Tema &amp; Kumasi. Upfront quotes and escrow-protected payments.</p>
            <div className="wl-hero-action">
              <button type="button" className="wl-button" onClick={() => goToForm()}>Join the waitlist <ArrowRightIcon size={18} aria-hidden /></button>
              <p className="wl-quiet">Opening soon in Accra, Tema &amp; Kumasi</p>
            </div>
          </div>
          <figure className="wl-hero-visual">
            <img src={SERVICE_PHOTOS["svc-maintenance"]} alt="An electrician fitting a meter box on an outside wall" width={800} height={534} fetchPriority="high" />
            {/* How a pro and a payment look in Siesie: an illustration of the product, not a real booking. */}
            <div className="wl-preview" aria-hidden>
              <div className="wl-preview-row">
                <span className="wl-preview-avatar">KM</span>
                <span className="wl-preview-who"><strong>Kofi M.</strong><small>Electrician · Osu</small></span>
                <SealCheckIcon size={22} weight="fill" className="wl-preview-seal" />
              </div>
              <div className="wl-preview-money">
                <LockKeyIcon size={18} weight="fill" />
                <span><strong className="figure">GH₵ 450.00</strong> held by Siesie<small>Released when you confirm the job is done</small></span>
              </div>
            </div>
            <figcaption className="sr-only">An electrician at work, and an example of a verified worker and a payment held in escrow in Siesie.</figcaption>
          </figure>
        </section>

        <section id="services" className="wl-trades" aria-labelledby="wl-trades-title">
          <h2 id="wl-trades-title" className="sr-only">Services</h2>
          <ul>
            {CORE.map((s) => <li key={s}><span className="wl-trade-icon"><ServiceIcon service={s} size={72} fill /></span><span>{SERVICES[s].label}</span></li>)}
          </ul>
          <p className="wl-quiet">Plus {SERVICE_IDS.length - CORE.length} more home services.</p>
        </section>

        <section id="standard" className="wl-standard" aria-labelledby="wl-standard-title">
          <h2 id="wl-standard-title" className="wl-h2">The Siesie standard</h2>
          <ol>
            <li><span className="wl-num">01</span><h3>ID verified</h3><p>Every worker is verified before taking bookings.</p></li>
            <li><span className="wl-num">02</span><h3>Upfront GH₵ quotes</h3><p>Agree the scope and price before work starts.</p></li>
            <li><span className="wl-num">03</span><h3>Escrow protection</h3><p>Payment is held safely until the job is done.</p></li>
          </ol>
        </section>

        <section className="wl-audiences" aria-label="Who Siesie is for">
          <div id="for-customers" className="wl-audience">
            <h2 className="wl-h2">For customers</h2>
            <p>Book verified workers, see clear prices upfront, and release payment only when the work is done.</p>
            <button type="button" className="wl-button" onClick={() => goToForm(setRole, "customer")}>Join as a customer <ArrowRightIcon size={18} aria-hidden /></button>
          </div>
          <div className="wl-audience is-pros" id="for-pros">
            <h2 className="wl-h2">For workers</h2>
            <p>Get local job requests with secured payments sent straight to your MoMo or bank.</p>
            <button type="button" className="wl-button is-light" onClick={() => goToForm(setRole, "provider")}>Join as a worker <ArrowRightIcon size={18} aria-hidden /></button>
          </div>
        </section>

        <section id="join" className="wl-join" aria-labelledby="wl-join-title">
          <div className="wl-join-intro">
            <h2 id="wl-join-title" className="wl-h2">Be first through the door.</h2>
            <p>Join for early access in your area. Verified workers get invited first.</p>
            <p className="wl-quiet">Launching area by area across Ghana.</p>
          </div>
          <WaitlistForm role={role} setRole={setRole} partnerCode={partnerCode} />
        </section>
      </main>

      <footer className="wl-footer">
        <div className="wl-footer-top">
          <Brand to="/" />
          <p className="wl-places">Accra · Tema · Kumasi</p>
        </div>
        <div className="wl-footer-links">
          <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a>
          <a
            href={whatsapp}
            target="_blank"
            rel="noopener noreferrer"
            className="wl-social-icon"
            aria-label="WhatsApp Siesie support"
            title="WhatsApp Siesie support"
          >
            <WhatsAppSvg className="size-5" />
          </a>
          <a
            href={instagram}
            target="_blank"
            rel="noopener noreferrer"
            className="wl-social-icon"
            aria-label={`Follow ${BRAND.instagramHandle} on Instagram`}
            title={`Follow ${BRAND.instagramHandle} on Instagram`}
          >
            <InstagramSvg className="size-5" />
          </a>
          <Link to="/partner">Partner Managers</Link>
          <Link to="/terms">Terms</Link>
          <Link to="/privacy">Privacy</Link>
        </div>
        <p className="wl-footer-team">Already part of the Siesie team? <Link to="/login">Sign in.</Link></p>
        <p className="wl-footer-legal">© {new Date().getFullYear()} {BRAND.name}</p>
      </footer>
    </div>
  );
}

const EMPTY: Omit<WaitlistEntry, "role"> = {
  name: "",
  email: "",
  phone: "",
  city: "Accra",
  area: "",
  services: [],
  otherService: "",
  answer: "",
  experienceYears: "",
};
type Errors = Partial<Record<keyof WaitlistEntry | "form", string>>;

function check(entry: WaitlistEntry, otherSelected: boolean): Errors {
  const errors: Errors = {};
  if (entry.name.trim().length < 2) errors.name = "Add your full name.";
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(entry.email.trim())) errors.email = "Enter a valid email address, like ama@example.com.";
  const digits = entry.phone.replace(/\D/g, "").replace(/^233/, "0");
  if (!/^0[2-9]\d{8}$/.test(digits)) errors.phone = "Enter a Ghana phone number, like 024 123 4567.";
  if (entry.role === "provider" && entry.services.length === 0 && !otherSelected) {
    errors.services = "Choose the services you offer.";
  }
  if (otherSelected && (entry.otherService ?? "").trim().length < 2) {
    errors.otherService = entry.role === "provider" ? "Tell us what service you offer." : "Tell us what other service you need.";
  }
  if (entry.role === "provider" && entry.experienceYears && !/^\d{1,2}$/.test(entry.experienceYears)) {
    errors.experienceYears = "Enter years as a number, like 5.";
  }
  return errors;
}

/** The pending Partner Manager code on this device, if they came through a partner's link. */
function usePartnerCode() {
  const [code] = useState(() => { const ref = getPendingWorkerReferral(); return isPartnerCode(ref) ? ref : ""; });
  return code;
}

function WaitlistForm({ role, setRole, partnerCode }: { role: Role; setRole: (role: Role) => void; partnerCode: string }) {
  const [fields, setFields] = useState(EMPTY);
  const [otherSelected, setOtherSelected] = useState(false);
  const entry: WaitlistEntry = { ...fields, otherService: otherSelected ? fields.otherService : "", role };
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [allServices, setAllServices] = useState(false);
  const [done, setDone] = useState<(WaitlistResult & { name: string }) | null>(null);
  // One key per sign-up: a resend after a dropped connection is recognised, never doubled.
  const clientId = useRef(crypto.randomUUID());
  const update = <K extends keyof typeof EMPTY>(key: K, value: (typeof EMPTY)[K]) => {
    setFields((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined, form: undefined }));
  };
  const toggle = (s: ServiceId) =>
    update("services", fields.services.includes(s) ? fields.services.filter((x) => x !== s) : [...fields.services, s]);
  const toggleOther = () => {
    const next = !otherSelected;
    setOtherSelected(next);
    setErrors((e) => ({ ...e, services: undefined, otherService: undefined, form: undefined }));
    if (next) {
      window.setTimeout(() => document.getElementById("wl-otherService")?.focus(), 40);
    }
  };
  const shown = allServices ? SERVICE_IDS : [...CORE, ...fields.services.filter((s) => !CORE.includes(s))];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found = check(entry, otherSelected);
    setErrors(found);
    if (Object.keys(found).length) {
      document.getElementById(`wl-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await joinWaitlist(
        {
          ...entry,
          name: entry.name.trim(),
          email: entry.email.trim(),
          area: entry.area.trim(),
          otherService: otherSelected ? (entry.otherService ?? "").trim() : "",
          answer: entry.answer.trim(),
          ...(role === "provider" && partnerCode ? { partnerCode } : {}),
        },
        clientId.current,
      );
      setDone({ ...result, name: entry.name.trim().split(/\s+/)[0] });
      clientId.current = crypto.randomUUID();
    } catch (error) {
      setErrors({ form: error instanceof Error ? error.message : "That didn't send. Check your connection and try again." });
    } finally { setBusy(false); }
  }

  if (done) {
    return (
      <div className="wl-done" role="status" tabIndex={-1} ref={(el) => el?.focus()}>
        <CheckCircleIcon size={36} weight="fill" aria-hidden />
        <h3>{done.status === "already" ? `You're already on the list, ${done.name}.` : `You're on the list, ${done.name}!`}</h3>
        <p>{done.status === "already"
          ? "We already have these details, so there's nothing more to do. We'll be in touch when Siesie opens near you."
          : "Thank you. We'll email or message you as soon as Siesie opens near you, and not before."}</p>
        <p className="wl-quiet">Questions in the meantime? <a href={whatsapp} target="_blank" rel="noreferrer">WhatsApp us</a> or write to <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a>.</p>
      </div>
    );
  }

  const provider = role === "provider";
  const fieldError = (key: keyof Errors) => errors[key] && <p className="wl-error" id={`wl-${key}-error`}>{errors[key]}</p>;
  const describedBy = (key: keyof Errors) => (errors[key] ? `wl-${key}-error` : undefined);
  return (
    <form className="waitlist-form wl-form" onSubmit={submit} noValidate aria-busy={busy || undefined}>
      <fieldset className="wl-roles">
        <legend>I'm joining as</legend>
        {([["customer", "A customer"], ["provider", "A worker"]] as const).map(([value, title]) => (
          <label key={value} className={cn("wl-role", role === value && "is-on")}>
            <input type="radio" name="role" value={value} checked={role === value} onChange={() => setRole(value)} />
            {title}
          </label>
        ))}
      </fieldset>

      <div className="wl-grid">
        <label className="wl-field wl-wide">
          <span>Full name</span>
          <input id="wl-name" className="wl-input" autoComplete="name" maxLength={100} value={fields.name} onChange={(e) => update("name", e.target.value)} aria-invalid={!!errors.name} aria-describedby={describedBy("name")} />
          {fieldError("name")}
        </label>
        <label className="wl-field">
          <span>Email address</span>
          <input id="wl-email" className="wl-input" type="email" inputMode="email" autoComplete="email" maxLength={200} value={fields.email} onChange={(e) => update("email", e.target.value)} aria-invalid={!!errors.email} aria-describedby={describedBy("email")} />
          {fieldError("email")}
        </label>
        <label className="wl-field">
          <span>Phone number</span>
          <input id="wl-phone" className="wl-input figure" type="tel" inputMode="tel" autoComplete="tel" placeholder="024 123 4567" maxLength={20} value={fields.phone} onChange={(e) => update("phone", e.target.value)} aria-invalid={!!errors.phone} aria-describedby={describedBy("phone")} />
          {fieldError("phone")}
        </label>
        <label className="wl-field">
          <span>City</span>
          <select id="wl-city" className="wl-input" value={fields.city} onChange={(e) => update("city", e.target.value as WaitlistEntry["city"])}>
            {CITIES.map((c) => <option key={c} value={c}>{c === "Elsewhere" ? "Somewhere else in Ghana" : c}</option>)}
          </select>
        </label>
        <label className="wl-field">
          <span>Neighbourhood <em>optional</em></span>
          <input id="wl-area" className="wl-input" autoComplete="address-level3" maxLength={100} placeholder={fields.city === "Kumasi" ? "e.g. Ahodwo" : fields.city === "Tema" ? "e.g. Community 25" : "e.g. East Legon"} value={fields.area} onChange={(e) => update("area", e.target.value)} />
        </label>
      </div>

      <fieldset className="wl-services">
        <legend>{provider ? "Which services do you offer?" : <>Which services will you need? <em>optional</em></>}</legend>
        <div className="wl-chips" id="wl-services" tabIndex={-1} aria-describedby={describedBy("services")}>
          {shown.map((s) => {
            const on = fields.services.includes(s);
            return <button key={s} type="button" className={cn("wl-chip", on && "is-on")} aria-pressed={on} onClick={() => toggle(s)}><ServiceIcon service={s} size={20} />{SERVICES[s].label}</button>;
          })}
          <button
            type="button"
            className={cn("wl-chip wl-chip-other", otherSelected && "is-on")}
            aria-pressed={otherSelected}
            onClick={toggleOther}
          >
            Others
          </button>
          {!allServices && <button type="button" className="wl-more" onClick={() => setAllServices(true)}>{SERVICE_IDS.length - CORE.length} more services</button>}
        </div>
        {fieldError("services")}

        {otherSelected && (
          <label className="wl-field wl-other-field">
            <span>{provider ? "Tell us what you do" : "Tell us what service you need"}</span>
            <input
              id="wl-otherService"
              className="wl-input"
              maxLength={120}
              placeholder="e.g. Solar installation, pool maintenance, upholstery…"
              value={fields.otherService ?? ""}
              onChange={(e) => update("otherService", e.target.value)}
              aria-invalid={!!errors.otherService}
              aria-describedby={describedBy("otherService")}
            />
            {fieldError("otherService")}
          </label>
        )}
      </fieldset>

      {provider ? (
        <div className="wl-grid">
          <label className="wl-field">
            <span>Years of experience <em>optional</em></span>
            <input id="wl-experienceYears" className="wl-input figure" inputMode="numeric" maxLength={2} placeholder="e.g. 6" value={fields.experienceYears} onChange={(e) => update("experienceYears", e.target.value.replace(/\D/g, ""))} aria-invalid={!!errors.experienceYears} aria-describedby={describedBy("experienceYears")} />
            {fieldError("experienceYears")}
          </label>
          <label className="wl-field wl-wide">
            <span>Tell us about your work <em>optional</em></span>
            <textarea id="wl-answer" className="wl-input" rows={2} maxLength={300} placeholder="What you do best, and the areas you cover" value={fields.answer} onChange={(e) => update("answer", e.target.value)} />
          </label>
        </div>
      ) : (
        <label className="wl-field">
          <span>What home job do you need help with most? <em>optional</em></span>
          <textarea id="wl-answer" className="wl-input" rows={2} maxLength={300} placeholder="e.g. A leaking kitchen tap, or a deep clean before we move in" value={fields.answer} onChange={(e) => update("answer", e.target.value)} />
        </label>
      )}

      {provider && partnerCode && <p className="wl-quiet">You're joining with a Siesie Partner Manager ({partnerCode}). Joining is free: nobody should ask you for money.</p>}
      {errors.form && <p className="wl-form-error" role="alert">{errors.form}</p>}
      <button type="submit" className="wl-button wl-submit" disabled={busy} aria-busy={busy || undefined}>{busy ? "Adding you…" : "Join the waitlist"}</button>
      <p className="wl-consent">We'll only use these details to tell you about Siesie's launch and early access. See our <Link to="/privacy">privacy policy</Link>.</p>
    </form>
  );
}
