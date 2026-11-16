import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ArrowRightIcon, CheckCircleIcon, LockKeyIcon, SealCheckIcon } from "@phosphor-icons/react";
import { BRAND, SERVICES, SERVICE_IDS } from "../config";
import { SERVICE_PHOTOS } from "../data/serviceData";
import type { ServiceId } from "../data/types";
import { joinWaitlist, setPlatformNotice, useAppMode, type WaitlistEntry, type WaitlistResult } from "../data/platform";
import { Brand } from "../components/Brand";
import { ServiceIcon } from "../components/ServiceRail";
import { useTitle } from "../lib/hooks";
import { cn } from "../lib/cn";
import "../styles/waitlist.css";

const whatsapp = `https://wa.me/${BRAND.supportWhatsApp.replace(/\D/g, "")}`;
const CITIES: WaitlistEntry["city"][] = ["Accra", "Tema", "Kumasi", "Elsewhere"];
/** The six trades people ask for most, shown first; the rest are one tap away. */
const CORE: ServiceId[] = ["cleaning", "tiling", "plumbing", "electrical", "carpentry", "maintenance"];
type Role = WaitlistEntry["role"];

/** Scrolls to the form, sets who is joining, and puts the cursor in the first field. */
function goToForm(setRole?: (role: Role) => void, role?: Role) {
  if (role && setRole) setRole(role);
  const form = document.getElementById("join");
  form?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  window.setTimeout(() => document.getElementById("wl-name")?.focus({ preventScroll: true }), 400);
}

/** The top bar for the waitlist and the team sign-in: the mark, and quiet text links. */
export function WaitlistHeader({ links }: { links: { to: string; label: string }[] }) {
  return (
    <header className="wl-header">
      <Brand to="/" />
      <nav className="wl-header-links" aria-label="Waitlist">
        {links.map((l) => (l.to.startsWith("#")
          ? <a key={l.label} href={l.to}>{l.label}</a>
          : <Link key={l.label} to={l.to}>{l.label}</Link>))}
      </nav>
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
  const [role, setRole] = useState<Role>("customer");
  useEffect(() => { if (window.location.hash === "#join") window.setTimeout(() => goToForm(), 100); }, []);
  return (
    <div className="waitlist-page">
      <WaitlistHeader links={[{ to: "#for-pros", label: "For pros" }, { to: "/login", label: "Team sign in" }]} />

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
            <p className="wl-lede">Ghana Card–verified artisans across Accra, Tema and Kumasi. Upfront quotes, and money that only moves when the work is done.</p>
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
            <figcaption className="sr-only">An electrician at work, and an example of a verified pro and a payment held in escrow in Siesie.</figcaption>
          </figure>
        </section>

        <section className="wl-trades" aria-labelledby="wl-trades-title">
          <h2 id="wl-trades-title" className="sr-only">Services</h2>
          <ul>
            {CORE.map((s) => <li key={s}><span className="wl-trade-icon"><ServiceIcon service={s} size={72} fill /></span><span>{SERVICES[s].label}</span></li>)}
          </ul>
          <p className="wl-quiet">And {SERVICE_IDS.length - CORE.length} more, from AC servicing and pest control to moving house.</p>
        </section>

        <section className="wl-standard" aria-labelledby="wl-standard-title">
          <h2 id="wl-standard-title" className="wl-h2">The Siesie standard</h2>
          <ol>
            <li><span className="wl-num">01</span><h3>Ghana Card checked</h3><p>Every pro completes identity verification before they can take a booking.</p></li>
            <li><span className="wl-num">02</span><h3>Upfront GH₵ quotes</h3><p>Agree the scope and the price in the app before any work starts.</p></li>
            <li><span className="wl-num">03</span><h3>Escrow protection</h3><p>Your payment stays safe with Siesie until you confirm the job is done.</p></li>
          </ol>
        </section>

        <section className="wl-audiences" aria-label="Who Siesie is for">
          <div className="wl-audience">
            <h2 className="wl-h2">For homeowners</h2>
            <p>One place for the jobs around your home: the dripping tap, the tiles that need regrouting, the deep clean before you move in. Choose a verified pro, see the price first, and pay only when you're happy.</p>
            <button type="button" className="wl-button" onClick={() => goToForm(setRole, "customer")}>Join as a homeowner <ArrowRightIcon size={18} aria-hidden /></button>
          </div>
          <div className="wl-audience is-pros" id="for-pros">
            <h2 className="wl-h2">For service pros</h2>
            <p>Steady local jobs in the areas you choose, a Ghana Card badge customers trust, and money secured before you start, paid to your MoMo or bank account when the job is done.</p>
            <button type="button" className="wl-button is-light" onClick={() => goToForm(setRole, "provider")}>Join as a service pro <ArrowRightIcon size={18} aria-hidden /></button>
          </div>
        </section>

        <section id="join" className="wl-join" aria-labelledby="wl-join-title">
          <div className="wl-join-intro">
            <h2 id="wl-join-title" className="wl-h2">Be first through the door.</h2>
            <p>We'll tell you as soon as Siesie opens near you, and not before. Pros on the list are invited to verify first, ready for the first bookings.</p>
            <p className="wl-quiet">We're opening area by area, starting where most people sign up.</p>
          </div>
          <WaitlistForm role={role} setRole={setRole} />
        </section>
      </main>

      <footer className="wl-footer">
        <div className="wl-footer-top">
          <Brand to="/" />
          <p className="wl-places">Accra · Tema · Kumasi</p>
        </div>
        <div className="wl-footer-links">
          <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a>
          <a href={whatsapp} target="_blank" rel="noreferrer">WhatsApp {BRAND.supportWhatsApp}</a>
          <Link to="/terms">Terms</Link>
          <Link to="/privacy">Privacy</Link>
        </div>
        <p className="wl-footer-team">Already part of the Siesie team? <Link to="/login">Sign in.</Link></p>
        <p className="wl-footer-legal">© {new Date().getFullYear()} {BRAND.name}</p>
      </footer>
    </div>
  );
}

const EMPTY: Omit<WaitlistEntry, "role"> = { name: "", email: "", phone: "", city: "Accra", area: "", services: [], answer: "", experienceYears: "" };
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

function WaitlistForm({ role, setRole }: { role: Role; setRole: (role: Role) => void }) {
  const [fields, setFields] = useState(EMPTY);
  const entry: WaitlistEntry = { ...fields, role };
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
  const toggle = (s: ServiceId) => update("services", fields.services.includes(s) ? fields.services.filter((x) => x !== s) : [...fields.services, s]);
  const shown = allServices ? SERVICE_IDS : [...CORE, ...fields.services.filter((s) => !CORE.includes(s))];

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
        {([["customer", "A homeowner"], ["provider", "A service provider"]] as const).map(([value, title]) => (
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
          {!allServices && <button type="button" className="wl-more" onClick={() => setAllServices(true)}>{SERVICE_IDS.length - CORE.length} more services</button>}
        </div>
        {fieldError("services")}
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

      {errors.form && <p className="wl-form-error" role="alert">{errors.form}</p>}
      <button type="submit" className="wl-button wl-submit" disabled={busy} aria-busy={busy || undefined}>{busy ? "Adding you…" : "Join the waitlist"}</button>
      <p className="wl-consent">We'll only use these details to tell you about Siesie's launch and early access. See our <Link to="/privacy">privacy policy</Link>.</p>
    </form>
  );
}
