import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import {
  ArrowRightIcon, BriefcaseIcon, CalendarCheckIcon, CheckCircleIcon, EnvelopeSimpleIcon, HandCoinsIcon, HouseLineIcon, IdentificationCardIcon,
  LockKeyIcon, ReceiptIcon, SealCheckIcon, UsersThreeIcon, WhatsappLogoIcon,
} from "@phosphor-icons/react";
import { BRAND, SERVICES, SERVICE_IDS } from "../config";
import { SERVICE_PHOTOS } from "../data/serviceData";
import type { ServiceId } from "../data/types";
import { joinWaitlist, setPlatformNotice, useAppMode, type WaitlistEntry, type WaitlistResult } from "../data/platform";
import { Brand } from "../components/Brand";
import { KenteBand } from "../components/Kente";
import { ServiceIcon } from "../components/ServiceRail";
import { Button } from "../components/ui";
import { useTitle } from "../lib/hooks";
import { cn } from "../lib/cn";
import "../styles/waitlist.css";

const whatsapp = `https://wa.me/${BRAND.supportWhatsApp.replace(/\D/g, "")}`;
const CITIES: WaitlistEntry["city"][] = ["Accra", "Tema", "Kumasi", "Elsewhere"];

/** Moves to the form and puts the cursor in it, whichever "Join the waitlist" was pressed. */
function goToForm() {
  const form = document.getElementById("join");
  form?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  window.setTimeout(() => document.getElementById("wl-name")?.focus({ preventScroll: true }), 350);
}

/**
 * What the public sees while Siesie is in waitlist mode: what Siesie is, for homeowners and
 * for pros, the services, and a form to join. The team signs in from the footer.
 */
export function Waitlist() {
  useTitle(`${BRAND.name} · Join the waitlist`);
  const { notice } = useAppMode();
  useEffect(() => { if (window.location.hash === "#join") window.setTimeout(goToForm, 100); }, []);
  return (
    <div className="waitlist-page">
      <header className="waitlist-header">
        <Brand to="/" />
        <p className="waitlist-launch-badge"><span aria-hidden />Launching soon</p>
        <button type="button" className="waitlist-header-cta" onClick={goToForm}>Join the waitlist</button>
      </header>

      <main>
        {notice && (
          <div className="waitlist-notice" role="status">
            <LockKeyIcon size={18} weight="fill" aria-hidden />
            <p>{notice}</p>
            <button type="button" onClick={() => setPlatformNotice("")}>Dismiss</button>
          </div>
        )}

        <section className="home-hero" aria-labelledby="wl-title">
          <div className="hero-stage hero-brand on-brand waitlist-hero">
            <div className="hero-copy">
              <p className="hero-eyebrow"><span>Accra, Tema and Kumasi.</span> <span>Opening soon.</span></p>
              <h1 id="wl-title">Your home.<br /><span>Sorted.</span></h1>
              <p className="hero-intro">Siesie connects you with Ghana Card–verified cleaners, tilers, plumbers, electricians and more. You agree an upfront quote, and Siesie holds your payment safely until the job is done.</p>
              <button type="button" className="waitlist-hero-cta" onClick={goToForm}>Join the waitlist <ArrowRightIcon size={20} aria-hidden /></button>
              <ul className="waitlist-proof">
                <li><SealCheckIcon size={18} weight="fill" aria-hidden />Ghana Card checked</li>
                <li><ReceiptIcon size={18} weight="fill" aria-hidden />Upfront GH₵ quotes</li>
                <li><LockKeyIcon size={18} weight="fill" aria-hidden />Escrow protection</li>
              </ul>
            </div>
            <div className="hero-visual">
              <div className="hero-photo-frame">
                <img src={SERVICE_PHOTOS["svc-cleaning"]} alt="A home professional adding the finishing touches to a freshly cleaned room" width={560} height={640} fetchPriority="high" />
              </div>
            </div>
          </div>
        </section>

        <section className="waitlist-section" aria-labelledby="wl-for-title">
          <h2 id="wl-for-title" className="waitlist-heading">One place for the jobs around your home, and the people who do them well.</h2>
          <div className="waitlist-columns">
            <article className="waitlist-column">
              <p className="waitlist-kicker"><HouseLineIcon size={20} weight="duotone" aria-hidden />For homeowners</p>
              <ul>
                <li><IdentificationCardIcon size={22} weight="duotone" aria-hidden /><span><strong>Verified pros only.</strong> Every professional's Ghana Card is checked before they can take a booking.</span></li>
                <li><ReceiptIcon size={22} weight="duotone" aria-hidden /><span><strong>Clear GH₵ quotes.</strong> You see the price and the date before you pay a pesewa.</span></li>
                <li><LockKeyIcon size={22} weight="duotone" aria-hidden /><span><strong>Money held safely.</strong> Your payment stays in escrow until you're happy the job is done.</span></li>
              </ul>
            </article>
            <article className="waitlist-column">
              <p className="waitlist-kicker"><BriefcaseIcon size={20} weight="duotone" aria-hidden />For service providers</p>
              <ul>
                <li><CalendarCheckIcon size={22} weight="duotone" aria-hidden /><span><strong>Steady local jobs.</strong> Requests from homes in the areas you choose, for the work you do.</span></li>
                <li><SealCheckIcon size={22} weight="duotone" aria-hidden /><span><strong>A badge customers trust.</strong> Your Ghana Card check shows on your profile.</span></li>
                <li><HandCoinsIcon size={22} weight="duotone" aria-hidden /><span><strong>Reliable payouts.</strong> The money is secured before you start, and paid to your MoMo or bank account when the job's done.</span></li>
              </ul>
            </article>
          </div>
        </section>

        <section className="waitlist-section" aria-labelledby="wl-services-title">
          <h2 id="wl-services-title" className="waitlist-heading">{SERVICE_IDS.length} services, from a dripping tap to a full move.</h2>
          <ul className="waitlist-services">
            {SERVICE_IDS.map((s) => <li key={s}><span className="waitlist-service-icon"><ServiceIcon service={s} size={44} fill /></span><span>{SERVICES[s].label}</span></li>)}
          </ul>
        </section>

        <section id="join" className="waitlist-section waitlist-join" aria-labelledby="wl-join-title">
          <div className="waitlist-join-copy">
            <h2 id="wl-join-title" className="waitlist-heading">Be first through the door.</h2>
            <p>Join the waitlist and we'll tell you as soon as Siesie opens near you. Pros on the list are invited to verify first, so they're ready for the first bookings.</p>
            <p className="waitlist-launch-note"><UsersThreeIcon size={20} weight="duotone" aria-hidden />We're opening area by area across Accra, Tema and Kumasi, starting with the neighbourhoods where most people sign up.</p>
          </div>
          <WaitlistForm />
        </section>
      </main>

      <footer className="waitlist-footer">
        <KenteBand className="h-3 w-full" />
        <div className="waitlist-footer-inner">
          <Brand to="/" />
          <div className="waitlist-contact">
            <a href={`mailto:${BRAND.supportEmail}`}><EnvelopeSimpleIcon size={18} aria-hidden />{BRAND.supportEmail}</a>
            <a href={whatsapp} target="_blank" rel="noreferrer"><WhatsappLogoIcon size={18} aria-hidden />WhatsApp {BRAND.supportWhatsApp}</a>
          </div>
          <p className="waitlist-legal">© {new Date().getFullYear()} {BRAND.name} · <Link to="/terms">Terms</Link> · <Link to="/privacy">Privacy</Link></p>
          <p className="waitlist-team">Already part of the Siesie team? <Link to="/login">Sign in.</Link></p>
        </div>
      </footer>
    </div>
  );
}

const EMPTY: WaitlistEntry = { name: "", email: "", phone: "", city: "Accra", area: "", role: "customer", services: [], answer: "", experienceYears: "" };
type Errors = Partial<Record<keyof WaitlistEntry | "form", string>>;

function check(entry: WaitlistEntry): Errors {
  const errors: Errors = {};
  if (entry.name.trim().length < 2) errors.name = "Add your full name.";
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(entry.email.trim())) errors.email = "Enter a valid email address, like ama@example.com.";
  const digits = entry.phone.replace(/\D/g, "").replace(/^233/, "0");
  if (!/^0[2-9]\d{8}$/.test(digits)) errors.phone = "Enter a Ghana phone number, like 024 123 4567.";
  if (entry.role === "provider" && entry.services.length === 0) errors.services = "Choose the services you offer.";
  if (entry.role === "provider" && entry.experienceYears && !/^\d{1,2}$/.test(entry.experienceYears)) errors.experienceYears = "Enter years as a number, like 5.";
  return errors;
}

function WaitlistForm() {
  const [entry, setEntry] = useState<WaitlistEntry>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<(WaitlistResult & { name: string }) | null>(null);
  // One key per sign-up: a resend after a dropped connection is recognised, never doubled.
  const clientId = useRef(crypto.randomUUID());
  const update = <K extends keyof WaitlistEntry>(key: K, value: WaitlistEntry[K]) => {
    setEntry((e) => ({ ...e, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined, form: undefined }));
  };
  const toggle = (s: ServiceId) => update("services", entry.services.includes(s) ? entry.services.filter((x) => x !== s) : [...entry.services, s]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found = check(entry);
    setErrors(found);
    if (Object.keys(found).length) {
      document.getElementById(`wl-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await joinWaitlist({ ...entry, name: entry.name.trim(), email: entry.email.trim(), area: entry.area.trim(), answer: entry.answer.trim() }, clientId.current);
      setDone({ ...result, name: entry.name.trim().split(/\s+/)[0] });
      clientId.current = crypto.randomUUID();
    } catch (error) {
      setErrors({ form: error instanceof Error ? error.message : "That didn't send. Check your connection and try again." });
    } finally { setBusy(false); }
  }

  if (done) {
    return (
      <div className="waitlist-card waitlist-done" role="status" tabIndex={-1} ref={(el) => el?.focus()}>
        <CheckCircleIcon size={40} weight="fill" aria-hidden />
        <h3>{done.status === "already" ? `You're already on the list, ${done.name}.` : `You're on the list, ${done.name}!`}</h3>
        <p>{done.status === "already"
          ? "We already have these details, so there's nothing more to do. We'll be in touch when Siesie opens near you."
          : "Thank you. We'll email or message you as soon as Siesie opens near you, and not before."}</p>
        <p className="waitlist-done-small">Questions in the meantime? <a href={whatsapp} target="_blank" rel="noreferrer">WhatsApp us</a> or write to <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a>.</p>
      </div>
    );
  }

  const provider = entry.role === "provider";
  const fieldError = (key: keyof Errors) => errors[key] && <p className="waitlist-error" id={`wl-${key}-error`}>{errors[key]}</p>;
  const describedBy = (key: keyof Errors) => (errors[key] ? `wl-${key}-error` : undefined);
  return (
    <form className="waitlist-card waitlist-form" onSubmit={submit} noValidate aria-busy={busy || undefined}>
      <fieldset className="waitlist-roles">
        <legend>I'm joining as</legend>
        {([["customer", "A homeowner", "I need help at home", HouseLineIcon], ["provider", "A service provider", "I offer a service", BriefcaseIcon]] as const).map(([value, title, sub, Icon]) => (
          <label key={value} className={cn("waitlist-role", entry.role === value && "is-on")}>
            <input type="radio" name="role" value={value} checked={entry.role === value} onChange={() => update("role", value)} />
            <Icon size={24} weight="duotone" aria-hidden />
            <span><strong>{title}</strong><small>{sub}</small></span>
          </label>
        ))}
      </fieldset>

      <div className="waitlist-grid">
        <label className="waitlist-field waitlist-wide">
          <span>Full name</span>
          <input id="wl-name" className="field" autoComplete="name" maxLength={100} value={entry.name} onChange={(e) => update("name", e.target.value)} aria-invalid={!!errors.name} aria-describedby={describedBy("name")} />
          {fieldError("name")}
        </label>
        <label className="waitlist-field">
          <span>Email address</span>
          <input id="wl-email" className="field" type="email" inputMode="email" autoComplete="email" maxLength={200} value={entry.email} onChange={(e) => update("email", e.target.value)} aria-invalid={!!errors.email} aria-describedby={describedBy("email")} />
          {fieldError("email")}
        </label>
        <label className="waitlist-field">
          <span>Phone number</span>
          <input id="wl-phone" className="field figure" type="tel" inputMode="tel" autoComplete="tel" placeholder="024 123 4567" maxLength={20} value={entry.phone} onChange={(e) => update("phone", e.target.value)} aria-invalid={!!errors.phone} aria-describedby={describedBy("phone")} />
          {fieldError("phone")}
        </label>
        <label className="waitlist-field">
          <span>City</span>
          <select id="wl-city" className="field" value={entry.city} onChange={(e) => update("city", e.target.value as WaitlistEntry["city"])}>
            {CITIES.map((c) => <option key={c} value={c}>{c === "Elsewhere" ? "Somewhere else in Ghana" : c}</option>)}
          </select>
        </label>
        <label className="waitlist-field">
          <span>Neighbourhood <em>(optional)</em></span>
          <input id="wl-area" className="field" autoComplete="address-level3" maxLength={100} placeholder={entry.city === "Kumasi" ? "e.g. Ahodwo" : entry.city === "Tema" ? "e.g. Community 25" : "e.g. East Legon"} value={entry.area} onChange={(e) => update("area", e.target.value)} />
        </label>
      </div>

      <fieldset className="waitlist-services-pick">
        <legend>{provider ? "Which services do you offer?" : <>Which services will you need? <em>(optional)</em></>}</legend>
        <div className="waitlist-chips" id="wl-services" tabIndex={-1} aria-describedby={describedBy("services")}>
          {SERVICE_IDS.map((s) => {
            const on = entry.services.includes(s);
            return <button key={s} type="button" className={cn("waitlist-chip", on && "is-on")} aria-pressed={on} onClick={() => toggle(s)}><ServiceIcon service={s} size={22} />{SERVICES[s].label}</button>;
          })}
        </div>
        {fieldError("services")}
      </fieldset>

      {provider ? (
        <div className="waitlist-grid">
          <label className="waitlist-field">
            <span>Years of experience <em>(optional)</em></span>
            <input id="wl-experienceYears" className="field figure" inputMode="numeric" maxLength={2} placeholder="e.g. 6" value={entry.experienceYears} onChange={(e) => update("experienceYears", e.target.value.replace(/\D/g, ""))} aria-invalid={!!errors.experienceYears} aria-describedby={describedBy("experienceYears")} />
            {fieldError("experienceYears")}
          </label>
          <label className="waitlist-field waitlist-wide">
            <span>Tell us about your work <em>(optional)</em></span>
            <textarea id="wl-answer" className="field" rows={2} maxLength={300} placeholder="What you do best, and the areas you cover" value={entry.answer} onChange={(e) => update("answer", e.target.value)} />
          </label>
        </div>
      ) : (
        <label className="waitlist-field">
          <span>What home job do you need help with most? <em>(optional)</em></span>
          <textarea id="wl-answer" className="field" rows={2} maxLength={300} placeholder="e.g. A leaking kitchen tap, or a deep clean before we move in" value={entry.answer} onChange={(e) => update("answer", e.target.value)} />
        </label>
      )}

      {errors.form && <p className="waitlist-form-error" role="alert">{errors.form}</p>}
      <Button type="submit" size="lg" busy={busy} className="w-full">{busy ? "Adding you…" : "Join the waitlist"}</Button>
      <p className="waitlist-consent">We'll only use these details to tell you about Siesie's launch and early access. See our <Link to="/privacy">privacy policy</Link>.</p>
    </form>
  );
}
