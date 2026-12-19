import { useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ArrowRightIcon, CheckCircleIcon, CheckIcon } from "@phosphor-icons/react";
import { AREAS, BRAND } from "../../config";
import { Button, Field, LinkButton } from "../../components/ui";
import { applyAsPartner, partnerProgramme, useRemote, type PartnerApplicationInput, type PartnerProgramme } from "../../data/partners";
import { SERVICE_PHOTOS } from "../../data/serviceData";
import { commissionOn, firstName, money, moneyShort, phone as formatPhone, round2 } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { normalizePhone } from "../../lib/validation";
import "../../styles/partner.css";

const whatsapp = `https://wa.me/${BRAND.supportWhatsApp.replace(/\D/g, "")}`;

/** "20%", "12.5%": no needless decimals. */
const percent = (n: number) => `${Number(n.toFixed(2))}%`;

/** Public page: what a Partner Manager does, how they earn, who can apply, and the application. */
export function BecomePartner() {
  useTitle("Become a Siesie Partner Manager");
  const { data, error } = useRemote(partnerProgramme);
  const share = data ? percent(data.sharePct) : "a share";
  const bonus = data && data.bonusAmount > 0 ? { amount: moneyShort(data.bonusAmount), after: moneyShort(data.bonusAfter) } : null;
  return (
    <div className="pm-page">
      <section className="pm-wrap pm-hero" aria-labelledby="pm-title">
        <div className="self-center">
          <h1 id="pm-title">Become a Siesie Partner Manager</h1>
          <p className="pm-lede">Bring the skilled workers you know onto Siesie and help them sign up. You earn {share} of our commission every time one of them finishes a job{bonus && <>, plus {bonus.amount} once each worker has finished {bonus.after} of jobs</>}.</p>
          <div className="pm-actions">
            <a href="#apply" className="header-cta !min-h-[52px] !px-6 !text-base">Apply now <ArrowRightIcon size={18} aria-hidden /></a>
            <Link to="/partner/hub" className="pm-link text-[15px]">Already a partner? Open your page</Link>
          </div>
          <p className="pm-quiet mt-5">Free to apply. Starting in Accra and Tema.</p>
        </div>
        {(data || !error) && <JobSplit programme={data} />}
      </section>

      <section className="pm-wrap pm-do" aria-labelledby="pm-do-title">
        <div className="pm-do-photo">
          <img src={SERVICE_PHOTOS["svc-maintenance"]} alt="An electrician in a hard hat wiring a meter" loading="lazy" decoding="async" />
        </div>
        <div>
          <h2 id="pm-do-title">What you do</h2>
          <ol className="pm-steps">
            <li><span aria-hidden>1</span><h3>Find good workers near you</h3><p>Plumbers, cleaners, electricians, tilers, painters: people you would send to your own family's house.</p></li>
            <li><span aria-hidden>2</span><h3>Sign them up on their own phones</h3><p>They open your partner link, and you help them add their services, prices and photos. The account and the password are theirs.</p></li>
            <li><span aria-hidden>3</span><h3>Stand by them</h3><p>Show them how to answer a request, send a quote and get paid. When they are stuck, they know where your office is.</p></li>
          </ol>
          <p className="pm-aside">Siesie does the rest: we check every worker's ID, bring the customers, keep payments safe, pay the workers and settle any dispute. You never hold anyone's ID card or money.</p>
        </div>
      </section>

      <div className="pm-wrap pm-pair">
        <section aria-labelledby="pm-earn-title">
          <h2 id="pm-earn-title">How you earn</h2>
          <ul className="pm-list">
            <Item>You earn {data ? <>{share} of Siesie's commission</> : "a share of Siesie's commission"} on each job finished and paid out to a worker who joined with your link.</Item>
            <Item>It keeps going for as long as you are an active partner, not only on a worker's first job.</Item>
            {bonus && <Item>You also get a {bonus.amount} bonus for each worker you bring, once, when they have finished {bonus.after} of jobs.</Item>}
            <Item>{bonus ? "Your share and your bonuses come" : "Your share comes"} out of our commission. The worker's pay is the same with or without you.</Item>
            <Item>We add it up and send it to your mobile money every month. You can follow every cedi on your partner page.</Item>
          </ul>
        </section>
        <section aria-labelledby="pm-who-title">
          <h2 id="pm-who-title">Who can apply</h2>
          <ul className="pm-list">
            <Item>You own or run a registered business, with a TIN or a registration number.</Item>
            <Item>You have an office or shop in the area you want to cover, where workers can come to you.</Item>
            <Item>You have a smartphone with internet.</Item>
            <Item>You know skilled workers, or know how to find them.</Item>
          </ul>
        </section>
      </div>

      <section className="pm-rule on-brand" aria-labelledby="pm-rule-title">
        <div className="pm-wrap">
          <h2 id="pm-rule-title">Never charge a worker to join.</h2>
          <p>Siesie is free for workers to join. A Partner Manager never asks a worker for money to register, to be verified or to get jobs. Partners who do lose their place.</p>
        </div>
      </section>

      <section id="apply" className="pm-wrap pm-apply" aria-labelledby="pm-apply-title">
        <div>
          <h2 id="pm-apply-title">Apply</h2>
          <ol className="pm-next">
            <li><span aria-hidden>1</span>Send us this form. It takes a few minutes.</li>
            <li><span aria-hidden>2</span>We read it and call you to talk it through.</li>
            <li><span aria-hidden>3</span>If you are approved, your partner link comes by email and text, and you can start the same day.</li>
          </ol>
          <p className="pm-quiet mt-6">Questions first? <a href={whatsapp} target="_blank" rel="noopener noreferrer">Ask us on WhatsApp</a> or write to <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a>.</p>
        </div>
        {data && !data.open
          ? <div className="pm-form"><div className="pm-done"><h3>Applications are closed at the moment</h3><p>We are working with the partners we have. Message us on WhatsApp and we'll tell you when applications open again.</p></div></div>
          // Without an answer from Siesie a filled-in form could not be sent either, so say so first.
          : error && !data
            ? <div className="pm-form"><div className="pm-done" role="status"><h3>We can't take applications right now</h3><p>Please try again later, or message us on WhatsApp and we'll help you apply.</p></div></div>
            : <ApplicationForm />}
      </section>
    </div>
  );
}

function Item({ children }: { children: React.ReactNode }) {
  return <li><CheckIcon size={18} weight="bold" aria-hidden /><span>{children}</span></li>;
}

/** One job, taken apart: the worker's pay, Siesie's commission, and the partner's share inside it. */
function JobSplit({ programme }: { programme: PartnerProgramme | null }) {
  const [price, setPrice] = useState(500);
  const id = useId();
  if (!programme) return <div className="pm-split skeleton min-h-[420px]" aria-hidden />;
  const { commissionPct, sharePct } = programme;
  const { commission, net } = commissionOn(price, commissionPct);
  const yours = round2(commission * sharePct / 100);
  return (
    <section className="pm-split" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="sr-only">How one job is shared</h2>
      <div className="pm-split-price">
        <label htmlFor={id}>A customer pays</label>
        <output htmlFor={id} className="figure">{money(price)}</output>
      </div>
      <input id={id} type="range" min={100} max={3000} step={50} value={price} onChange={(e) => setPrice(Number(e.target.value))} aria-valuetext={money(price)} />
      <div aria-hidden>
        <div className="pm-bar"><span className="is-worker" style={{ flexGrow: 100 - commissionPct }} /><span className="is-siesie" style={{ flexGrow: commissionPct }} /></div>
        {/* The commission, opened up to full width so the partner's part of it can be seen. */}
        <svg className="pm-opens" viewBox="0 0 100 34" preserveAspectRatio="none"><path d={`M${100 - commissionPct} 0H100V34H0Z`} fill="currentColor" /></svg>
        <div className="pm-bar"><span className="is-siesie" style={{ flexGrow: 100 - sharePct }} /><span className="is-partner" style={{ flexGrow: sharePct }} /></div>
      </div>
      <dl className="pm-legend mt-4">
        <div className="is-worker"><dt>The worker is paid</dt><dd className="figure">{money(net)}</dd></div>
        <div className="is-siesie"><dt>Siesie keeps</dt><dd className="figure">{money(round2(commission - yours))}</dd></div>
        <div className="is-partner"><dt>You earn</dt><dd className="figure">{money(yours)}</dd></div>
      </dl>
      <p className="pm-split-note">An example, at our {percent(commissionPct)} commission and your {percent(sharePct)} share of it. What you earn depends on the jobs your workers finish.</p>
    </section>
  );
}

type Fields = PartnerApplicationInput;
type Errors = Partial<Record<keyof Fields | "form", string>>;
const EMPTY: Fields = { name: "", email: "", phone: "", businessName: "", registrationNo: "", city: "Accra", area: "", workersKnown: "", note: "", hasOffice: false, hasSmartphone: false, freeForWorkers: false };

/** The same checks the database makes, worded for the field they belong to. */
function check(f: Fields): Errors {
  const e: Errors = {};
  if (f.name.trim().length < 2) e.name = "Add your full name.";
  if (!/^0[2-9]\d{8}$/.test(normalizePhone(f.phone))) e.phone = "Enter a Ghana phone number, like 024 123 4567.";
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(f.email.trim())) e.email = "Enter a valid email address, like ama@example.com.";
  if (f.businessName.trim().length < 2) e.businessName = "Add the name of your business.";
  const reg = f.registrationNo.replace(/[^A-Za-z0-9/-]/g, "");
  if (reg.length < 6 || reg.length > 30 || !/\d/.test(reg)) e.registrationNo = "Enter your business TIN or registration number.";
  if (f.area.trim().length < 2) e.area = "Add the area or district you would cover.";
  if (f.workersKnown && !/^\d{1,4}$/.test(f.workersKnown)) e.workersKnown = "Enter a number, like 20.";
  if (!f.hasOffice) e.hasOffice = "Partner Managers need an office or shop in their area.";
  if (!f.hasSmartphone) e.hasSmartphone = "Partner Managers need a smartphone with internet.";
  if (!f.freeForWorkers) e.freeForWorkers = "Please agree to this before you apply.";
  return e;
}

const CHECKS: { key: "hasOffice" | "hasSmartphone" | "freeForWorkers"; label: string }[] = [
  { key: "hasOffice", label: "I have an office or shop in this area." },
  { key: "hasSmartphone", label: "I have a smartphone with internet." },
  { key: "freeForWorkers", label: "I will never charge a worker to join Siesie." },
];

function ApplicationForm() {
  const [fields, setFields] = useState(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ status: "received" | "already"; name: string; phone: string } | null>(null);
  // One key per application: a resend after a dropped connection is recognised, never doubled.
  const clientId = useRef(crypto.randomUUID());
  const set = <K extends keyof Fields>(key: K, value: Fields[K]) => {
    setFields((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined, form: undefined }));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found = check(fields);
    setErrors(found);
    const first = Object.keys(EMPTY).find((key) => found[key as keyof Fields]);
    if (first) { document.getElementById(`pm-${first}`)?.focus(); return; }
    setBusy(true);
    try {
      const { status } = await applyAsPartner(fields, clientId.current);
      setDone({ status, name: firstName(fields.name), phone: formatPhone(normalizePhone(fields.phone)) });
    } catch (e) {
      setErrors({ form: e instanceof Error ? e.message : "That didn't send. Check your connection and try again." });
    } finally { setBusy(false); }
  }

  if (done) {
    return (
      <div className="pm-form">
        <div className="pm-done" role="status" tabIndex={-1} ref={(el) => el?.focus({ preventScroll: true })}>
          <CheckCircleIcon size={40} weight="fill" aria-hidden />
          <h3>{done.status === "already" ? `We already have your application, ${done.name}.` : `Thank you, ${done.name}. We have your application.`}</h3>
          <p>{done.status === "already" ? "There is nothing more to send." : `We'll read it and call you on ${done.phone}.`} If you are approved, your partner link will arrive by email and text.</p>
          <LinkButton to="/" variant="secondary">Back to Siesie</LinkButton>
        </div>
      </div>
    );
  }

  return (
    <form className="pm-form" onSubmit={submit} noValidate aria-busy={busy || undefined}>
      <div className="pm-form-grid">
        <Field id="pm-name" label="Your full name" error={errors.name} className="is-wide">
          {(p) => <input {...p} className="field" autoComplete="name" maxLength={100} value={fields.name} onChange={(e) => set("name", e.target.value)} />}
        </Field>
        <Field id="pm-phone" label="Phone number" error={errors.phone}>
          {(p) => <input {...p} className="field figure" type="tel" inputMode="tel" autoComplete="tel" placeholder="024 123 4567" maxLength={20} value={fields.phone} onChange={(e) => set("phone", e.target.value)} />}
        </Field>
        <Field id="pm-email" label="Email address" error={errors.email}>
          {(p) => <input {...p} className="field" type="email" inputMode="email" autoComplete="email" maxLength={200} value={fields.email} onChange={(e) => set("email", e.target.value)} />}
        </Field>
        <Field id="pm-businessName" label="Business name" error={errors.businessName}>
          {(p) => <input {...p} className="field" autoComplete="organization" maxLength={120} value={fields.businessName} onChange={(e) => set("businessName", e.target.value)} />}
        </Field>
        <Field id="pm-registrationNo" label="TIN or registration number" error={errors.registrationNo}>
          {(p) => <input {...p} className="field figure" autoComplete="off" autoCapitalize="characters" maxLength={40} value={fields.registrationNo} onChange={(e) => set("registrationNo", e.target.value)} />}
        </Field>
        <Field id="pm-city" label="City">
          {(p) => (
            <select {...p} className="field" value={fields.city} onChange={(e) => set("city", e.target.value as Fields["city"])}>
              <option value="Accra">Accra</option><option value="Tema">Tema</option><option value="Kumasi">Kumasi</option><option value="Elsewhere">Somewhere else in Ghana</option>
            </select>
          )}
        </Field>
        <Field id="pm-area" label="Area or district" error={errors.area}>
          {(p) => <><input {...p} className="field" list="pm-areas" maxLength={100} placeholder="e.g. Madina" value={fields.area} onChange={(e) => set("area", e.target.value)} /><datalist id="pm-areas">{AREAS.filter((a) => a !== "Other").map((a) => <option key={a} value={a} />)}</datalist></>}
        </Field>
        <Field id="pm-workersKnown" label="How many skilled workers do you know?" optional error={errors.workersKnown} className="is-wide">
          {(p) => <input {...p} className="field figure sm:max-w-40" inputMode="numeric" maxLength={4} placeholder="e.g. 20" value={fields.workersKnown} onChange={(e) => set("workersKnown", e.target.value.replace(/\D/g, ""))} />}
        </Field>
        <Field id="pm-note" label="Tell us about your business" optional className="is-wide">
          {(p) => <textarea {...p} className="field !min-h-24" rows={3} maxLength={500} placeholder="What you do, and how you know the workers in your area" value={fields.note} onChange={(e) => set("note", e.target.value)} />}
        </Field>
      </div>

      <fieldset className="pm-checks">
        <legend>Please confirm</legend>
        {CHECKS.map(({ key, label }) => (
          <div key={key}>
            <label htmlFor={`pm-${key}`}>
              <input id={`pm-${key}`} type="checkbox" checked={fields[key]} onChange={(e) => set(key, e.target.checked)} aria-invalid={errors[key] ? true : undefined} aria-describedby={errors[key] ? `pm-${key}-err` : undefined} />
              <span>{label}</span>
            </label>
            {errors[key] && <p id={`pm-${key}-err`} className="pl-[34px] text-xs font-bold text-kiln-deep">{errors[key]}</p>}
          </div>
        ))}
      </fieldset>

      {errors.form && <p role="alert" className="rounded-xl bg-kiln-wash p-3 text-sm font-bold text-kiln-deep">{errors.form}</p>}
      <Button type="submit" size="lg" busy={busy}>{busy ? "Sending…" : "Send application"}</Button>
      <p className="pm-quiet">We use these details only to consider your application and to contact you about it. See our <Link to="/privacy">privacy policy</Link>.</p>
    </form>
  );
}
