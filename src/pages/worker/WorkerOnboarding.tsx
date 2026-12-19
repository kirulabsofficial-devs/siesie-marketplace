import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { CameraIcon, CrosshairIcon, MagnifyingGlassIcon, MinusIcon, PlusIcon } from "@phosphor-icons/react";
import { AREAS, BANKS, CREDENTIAL_KINDS, MOMO_NETWORKS, SERVICE_IDS, SERVICES } from "../../config";
import { KenteBand } from "../../components/Kente";
import { toThumb } from "../../components/PhotoPicker";
import { ProCard } from "../../components/ProCard";
import { ServiceIcon } from "../../components/ServiceRail";
import { Button, Field } from "../../components/ui";
import { LIVE_BACKEND } from "../../data/runtime";
import type { WorkerProfileInput } from "../../data/store";
import type { CredentialKind, MomoNetwork, ServiceId, Worker } from "../../data/types";
import { cn } from "../../lib/cn";
import { money, phone as formatPhone, plural, uid } from "../../lib/format";
import { areaCoords, coarsenCoords, detectLocation, SERVICE_RADIUS_OPTIONS, useGeoState } from "../../lib/geo";
import {
  areasCovered, certificateTitle, emptyDraft, firstLine, knowsPerson, likelyCertificate, loadDraft, MAX_CERTIFICATES, MAX_SERVICES, MIN_BIO,
  payoutOf, saveDraft, stepErrors, stepReady, STEPS, toProfile, type Certificate, type Draft, type StepErrors, type StepId,
} from "../../lib/onboarding";
import { readAsTyped } from "../../lib/serviceSearch";
import { PERSONA_SIMULATED } from "../../lib/verification";
import { isPartnerCode, normalizeWorkerReferralCode } from "../../lib/workerReferrals";
import "../../styles/onboarding.css";

const ASK: Record<StepId, { title: string; lead: ReactNode }> = {
  you: { title: "What should we call you?", lead: "Use the name on your ID. Customers see your name; they get your number only after they pay for a job." },
  work: { title: "What work do you do?", lead: `Pick up to ${MAX_SERVICES}. The first one you pick leads your profile.` },
  area: { title: "Where do you work?", lead: "Customers search by area, so this decides who can find and book you." },
  experience: { title: "Tell customers about your work", lead: "This is the first thing they read before they choose someone." },
  price: { title: "What do you charge?", lead: "A guide for customers. You still send a price for each job before it starts." },
  certificates: { title: "Do you have a certificate?", lead: "You don't need one to join. If you have one, add a photo and your profile says Certified once we've checked it." },
  payout: { title: "Where should we send your money?", lead: "We pay you here after each finished job." },
  review: { title: "Is everything right?", lead: "You can change most of this later, under Your profile." },
};

/** Shown before anyone searches: the trades most people come for. */
const COMMON: ServiceId[] = ["cleaning", "tiling", "plumbing", "electrical", "carpentry", "maintenance", "painting", "air_conditioning"];

const ID_NOTE = !LIVE_BACKEND
  ? "This is the prototype, so the ID check passes by itself."
  : PERSONA_SIMULATED
    ? "Next is a short ID check with our partner Persona. It is in test mode, so their page will say it's a test."
    : "Next is a short ID check with our partner Persona. Have your Ghana Card or passport with you, and your phone for a selfie.";

type Set = (patch: Partial<Draft>) => void;
interface StepProps { draft: Draft; set: Set; errors: StepErrors }

/**
 * Worker sign-up, one question per screen. The step is in the address, so the phone's own
 * Back button goes back one question, and the draft stays on the device until it is sent.
 */
export function WorkerOnboarding({ owner, name, phone, referralCode, status, onFinish }: {
  /** Whose draft this is. */
  owner: string;
  name: string;
  phone: string;
  referralCode: string;
  /** What is happening while it sends, in a few words. */
  status: string;
  onFinish: (profile: WorkerProfileInput, certificates: Certificate[]) => Promise<unknown>;
}) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const [draft, setDraft] = useState<Draft>(() => {
    const saved = loadDraft(owner);
    return emptyDraft({ ...saved, name: saved.name || name, phone: saved.phone || phone, referralCode: referralCode || saved.referralCode || "" });
  });
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  // Decided once, so answering the question doesn't remove it from under the person.
  const [askYou, setAskYou] = useState(() => !knowsPerson({ name, phone }));
  const [errors, setErrors] = useState<StepErrors>({});
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");

  const steps = STEPS.filter((s) => s !== "you" || askYou);
  // Nobody can open a step from the address, or come back to one, with earlier questions unanswered.
  const firstOpen = steps.findIndex((s) => !stepReady(s, draft));
  const asked = steps.indexOf(params.get("step") as StepId);
  const index = asked < 0 ? firstOpen : Math.min(asked, firstOpen);
  const step = steps[index];
  const editing = params.get("edit") === "1" && step !== "review";

  // Which way the next screen slides in.
  const [shown, setShown] = useState({ index, dir: 0 });
  if (shown.index !== index) setShown({ index, dir: index > shown.index ? 1 : -1 });

  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    setErrors({});
    setProblem("");
    if (first.current) { first.current = false; return; }
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [step]);
  useEffect(() => { form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(); }, [errors]);
  // Not while it sends: once the profile is saved the draft is cleared, and must stay cleared.
  useEffect(() => { if (!sending) saveDraft(owner, draft, certificates.length > 0); }, [owner, draft, certificates, sending]);

  const set: Set = (patch) => {
    setDraft((d) => ({ ...d, ...patch }));
    if (Object.keys(errors).length) setErrors({});
  };
  function go(to: StepId, edit = false, replace = false) {
    const next = new URLSearchParams(params);
    next.set("step", to);
    if (edit) next.set("edit", "1"); else next.delete("edit");
    setParams(next, { replace, state: { inFlow: true } });
  }
  function back() {
    if ((state as { inFlow?: boolean } | null)?.inFlow) navigate(-1);
    else go(editing ? "review" : steps[index - 1], false, true);
  }
  async function next(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const found = stepErrors(step, draft);
    if (Object.keys(found).length) { setErrors(found); return; }
    if (step !== "review") {
      setDraft((d) => ({ ...d, done: d.done.includes(step) ? d.done : [...d.done, step], photosGone: step === "certificates" ? false : d.photosGone }));
      if (editing) back(); else go(steps[index + 1]);
      return;
    }
    setSending(true);
    setProblem("");
    const code = normalizeWorkerReferralCode(draft.referralCode);
    try { await onFinish({ ...toProfile(draft), ...(code ? { referralCode: code } : {}) }, certificates); }
    catch (e) { setProblem(e instanceof Error ? e.message : "Your profile could not be saved. Try again."); setSending(false); }
  }

  const skip = step === "certificates" && !certificates.length;
  const props: StepProps = { draft, set, errors };
  return (
    <>
      <div className="ob-progress" role="progressbar" aria-label="Sign-up" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={index + 1} aria-valuetext={`Step ${index + 1} of ${steps.length}`}>
        <span style={{ clipPath: `inset(0 ${100 - ((index + 1) / steps.length) * 100}% 0 0)` }}><KenteBand className="ob-kente" /></span>
      </div>
      <div className={cn("ob", step === "review" && "is-review")}>
        <form ref={form} className="ob-form" onSubmit={next} noValidate aria-busy={sending || undefined}>
          <div key={step} className="ob-step" style={{ "--ob-dir": shown.dir } as React.CSSProperties}>
            <p className="ob-count">Step {index + 1} of {steps.length}</p>
            <h1 ref={heading} tabIndex={-1}>{ASK[step].title}</h1>
            <p className="ob-lead">{ASK[step].lead}</p>
            <div className="ob-body">
              {step === "you" && <You {...props} />}
              {step === "work" && <Work {...props} />}
              {step === "area" && <Area {...props} />}
              {step === "experience" && <Experience {...props} />}
              {step === "price" && <Price {...props} />}
              {step === "certificates" && <Certificates draft={draft} value={certificates} onChange={setCertificates} />}
              {step === "payout" && <Payout {...props} />}
              {step === "review" && <Review draft={draft} set={set} certificates={certificates} edit={(s) => { if (s === "you") setAskYou(true); go(s, true); }} />}
            </div>
            {problem && <p className="ob-problem" role="alert">{problem}</p>}
          </div>
          <div className="ob-actions">
            {index > 0 && <Button type="button" variant="secondary" size="lg" disabled={sending} onClick={back}>Back</Button>}
            <Button type="submit" size="lg" variant={skip ? "secondary" : "primary"} busy={sending} className="ob-next">
              {sending ? status || "Saving…" : step === "review" ? (LIVE_BACKEND ? "Continue to ID check" : "Finish") : editing ? "Save" : skip ? "Skip for now" : "Next"}
            </Button>
          </div>
        </form>
        <Preview draft={draft} />
      </div>
    </>
  );
}

// ── The questions ──────────────────────────────────────────────────────────

function You({ draft, set, errors }: StepProps) {
  return <>
    <Field label="Full name" error={errors.name}>{(p) => <input {...p} className="field" autoComplete="name" maxLength={100} value={draft.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
    <Field label="Phone number" error={errors.phone}>{(p) => <input {...p} className="field figure" type="tel" inputMode="tel" autoComplete="tel" placeholder="024 123 4567" maxLength={20} value={draft.phone} onChange={(e) => set({ phone: e.target.value })} />}</Field>
  </>;
}

function Work({ draft, set, errors }: StepProps) {
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const words = query.trim().toLowerCase();
  // The same reading customers' searches get, so "wireman" and "plumer" find the right trade.
  const found = words.length < 2 ? null : [...new Set([
    ...SERVICE_IDS.filter((s) => `${SERVICES[s].label} ${SERVICES[s].worker}`.toLowerCase().includes(words)),
    ...readAsTyped(query).candidates.map((c) => c.service),
  ])];
  const listed = found ?? (all ? SERVICE_IDS : [...COMMON, ...draft.services.filter((s) => !COMMON.includes(s))]);
  const full = draft.services.length >= MAX_SERVICES;
  const toggle = (s: ServiceId) => set({ services: draft.services.includes(s) ? draft.services.filter((x) => x !== s) : [...draft.services, s] });
  return <>
    <div className="ob-search">
      <MagnifyingGlassIcon size={20} aria-hidden />
      <input className="field" type="search" aria-label="Search for your trade" placeholder="Search for your trade" value={query} onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
    </div>
    {errors.services && <p className="ob-error" role="alert">{errors.services}</p>}
    <fieldset>
      <legend className="sr-only">Services you offer</legend>
      <ul className="ob-services">
        {listed.map((s) => {
          const on = draft.services.includes(s);
          return (
            <li key={s}>
              <label className={cn(full && !on && "is-off")}>
                <ServiceIcon service={s} size={40} eager />
                <span>{SERVICES[s].label}{draft.services[0] === s && draft.services.length > 1 && <small>Leads your profile</small>}</span>
                <input type="checkbox" checked={on} disabled={full && !on} aria-invalid={errors.services ? true : undefined} onChange={() => toggle(s)} />
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
    {found && !found.length && <p className="ob-quiet">We don't list "{query.trim()}" yet. Pick the closest trade, and describe the rest in your own words on a later step.</p>}
    {full && <p className="ob-quiet" role="status">That's {MAX_SERVICES}, the most you can list. Untick one to swap it.</p>}
    {!found && !all && <button type="button" className="ob-link" onClick={() => setAll(true)}>Show all {SERVICE_IDS.length} services</button>}
  </>;
}

function Area({ draft, set, errors }: StepProps) {
  const geo = useGeoState();
  const areas = areasCovered(draft);
  const at = Math.max(0, SERVICE_RADIUS_OPTIONS.findIndex((km) => km === draft.radiusKm));
  async function locate() {
    const here = await detectLocation();
    if (here) set({ baseArea: here.area, serviceCenter: coarsenCoords(here) });
  }
  return <>
    <div>
      <Field label="Your area" error={errors.baseArea}>{(p) => (
        <select {...p} className="field" value={draft.baseArea} onChange={(e) => { const c = areaCoords(e.target.value); set({ baseArea: e.target.value, serviceCenter: c ? coarsenCoords(c) : undefined }); }}>
          <option value="">Choose an area</option>
          {AREAS.map((a) => <option key={a}>{a}</option>)}
        </select>
      )}</Field>
      <button type="button" className="ob-link" disabled={geo.status === "locating"} onClick={() => void locate()}><CrosshairIcon size={18} aria-hidden />{geo.status === "locating" ? "Finding you…" : "Use my location"}</button>
      {geo.error && <p className="ob-error" role="status">{geo.error}</p>}
    </div>
    <div>
      <div className="ob-range">
        <label htmlFor="ob-distance">How far will you travel?</label>
        <output htmlFor="ob-distance" className="figure">{draft.radiusKm} km</output>
      </div>
      <input id="ob-distance" type="range" min={0} max={SERVICE_RADIUS_OPTIONS.length - 1} step={1} value={at} aria-valuetext={`${draft.radiusKm} kilometres`} onChange={(e) => set({ radiusKm: SERVICE_RADIUS_OPTIONS[Number(e.target.value)] })} />
      {draft.baseArea && <p className="ob-quiet" aria-live="polite">{areas.length === 1 ? `You cover ${areas[0]} only.` : `You cover ${areas.length} areas: ${areas.slice(0, 3).join(", ")}${areas.length > 3 ? ` and ${areas.length - 3} more` : ""}.`}</p>}
    </div>
  </>;
}

function Experience({ draft, set, errors }: StepProps) {
  const years = Number(draft.years) || 0;
  const left = MIN_BIO - draft.bio.trim().length;
  const step = (by: number) => set({ years: String(Math.min(60, Math.max(0, years + by))) });
  return <>
    <Field label="Years of experience" error={errors.years}>{(p) => (
      <div className="ob-stepper">
        <button type="button" aria-label="One year less" disabled={years <= 0} onClick={() => step(-1)}><MinusIcon size={20} aria-hidden /></button>
        <input {...p} className="field figure" inputMode="numeric" maxLength={2} placeholder="0" value={draft.years} onChange={(e) => set({ years: e.target.value.replace(/\D/g, "") })} />
        <button type="button" aria-label="One year more" disabled={years >= 60} onClick={() => step(1)}><PlusIcon size={20} aria-hidden /></button>
      </div>
    )}</Field>
    <div>
      <Field label="About your work" error={errors.bio}>{(p) => <textarea {...p} className="field" rows={4} maxLength={1200} placeholder="What you do best, and the jobs you like to take" value={draft.bio} onChange={(e) => set({ bio: e.target.value })} />}</Field>
      {!draft.bio.trim()
        ? <button type="button" className="ob-link" onClick={() => set({ bio: firstLine(draft) })}>Start it for me</button>
        : left > 0 && !errors.bio && <p className="ob-quiet">{plural(left, "more character")} to go.</p>}
    </div>
  </>;
}

function Price({ draft, set, errors }: StepProps) {
  const fixed = draft.priceMode === "fixed";
  const amount = (key: "from" | "to", label: string) => (
    <Field label={label} error={errors[key]}>{(p) => (
      <div className="ob-money"><span aria-hidden>GH₵</span><input {...p} className="field figure" inputMode="decimal" maxLength={10} value={draft[key]} onChange={(e) => set({ [key]: e.target.value.replace(/[^\d.]/g, "") })} /></div>
    )}</Field>
  );
  return <>
    <Switch label="How you price" name="ob-price" value={draft.priceMode} onChange={(priceMode) => set({ priceMode })} options={[["quote", "Depends on the job"], ["fixed", "Always the same"]]} />
    {fixed ? <div className="ob-half">{amount("from", "Your price for a job")}</div> : <div className="ob-two">{amount("from", "Small job")}{amount("to", "Big job")}</div>}
  </>;
}

function Certificates({ draft, value, onChange }: { draft: Draft; value: Certificate[]; onChange: (next: Certificate[]) => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const patch = (id: string, next: Partial<Certificate>) => onChange(value.map((c) => (c.id === id ? { ...c, ...next } : c)));
  async function add(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    setError("");
    if (file.type === "application/pdf") { setError("That's a PDF. Take a photo or a screenshot of the certificate instead."); return; }
    setBusy(true);
    try { onChange([...value, { id: uid("cert"), photo: await toThumb(file), kind: likelyCertificate(draft), title: "" }]); }
    catch { setError("That file couldn't be opened. Try a JPG or PNG photo."); }
    finally { setBusy(false); }
  }
  return <>
    {draft.photosGone && !value.length && <p className="ob-quiet" role="status">Please add your photo again. We don't keep certificate photos on this device.</p>}
    {value.map((c, i) => (
      <section key={c.id} className="ob-certificate" aria-label={`Certificate ${i + 1}`}>
        <img src={c.photo} alt={`Your photo of certificate ${i + 1}`} />
        <div>
          <Field label="What is it?">{(p) => <select {...p} className="field" value={c.kind} onChange={(e) => patch(c.id, { kind: e.target.value as CredentialKind })}>{(Object.keys(CREDENTIAL_KINDS) as CredentialKind[]).map((k) => <option key={k} value={k}>{CREDENTIAL_KINDS[k].label}</option>)}</select>}</Field>
          <Field label="Title on the certificate" optional>{(p) => <input {...p} className="field" maxLength={120} value={c.title} onChange={(e) => patch(c.id, { title: e.target.value })} />}</Field>
          <button type="button" className="ob-link is-remove" onClick={() => onChange(value.filter((x) => x.id !== c.id))}>Remove</button>
        </div>
      </section>
    ))}
    {value.length < MAX_CERTIFICATES && (
      <label className={cn("ob-upload", value.length > 0 && "is-more")} aria-busy={busy || undefined}>
        <CameraIcon size={value.length ? 20 : 30} aria-hidden />
        <span>{busy ? "Opening your photo…" : value.length ? "Add another certificate" : "Add a photo of your certificate"}</span>
        {!value.length && <small>Take one now, or choose one from your phone</small>}
        <input type="file" accept="image/*" className="sr-only" disabled={busy} onChange={(e) => void add(e.target)} />
      </label>
    )}
    {error && <p className="ob-error" role="alert">{error}</p>}
    <p className="ob-quiet">Only Siesie's team sees the photo.</p>
  </>;
}

function Payout({ draft, set, errors }: StepProps) {
  const p = payoutOf(draft);
  return <>
    <Switch label="How you get paid" name="ob-payout" value={draft.payoutType} onChange={(payoutType) => set({ payoutType })} options={[["momo", "Mobile money"], ["bank", "Bank account"]]} />
    {p.type === "momo" ? <>
      <Field label="Mobile money number" error={errors.number}>{(f) => <input {...f} className="field figure" type="tel" inputMode="tel" maxLength={20} value={p.number} onChange={(e) => set({ momoNumber: e.target.value })} />}</Field>
      <Field label="Network">{(f) => <select {...f} className="field" value={p.network} onChange={(e) => set({ network: e.target.value as MomoNetwork })}>{Object.entries(MOMO_NETWORKS).map(([id, n]) => <option key={id} value={id}>{n.label}</option>)}</select>}</Field>
    </> : <>
      <Field label="Bank">{(f) => <select {...f} className="field" value={p.bank} onChange={(e) => set({ bank: e.target.value })}>{BANKS.map((b) => <option key={b}>{b}</option>)}</select>}</Field>
      <Field label="Account number" error={errors.number}>{(f) => <input {...f} className="field figure" inputMode="numeric" maxLength={20} value={p.number} onChange={(e) => set({ accountNumber: e.target.value.replace(/\D/g, "") })} />}</Field>
    </>}
    <Field label="Name on the account" error={errors.payoutName}>{(f) => <input {...f} className="field" maxLength={100} value={p.name} onChange={(e) => set({ payoutName: e.target.value })} />}</Field>
  </>;
}

function Review({ draft, set, certificates, edit }: { draft: Draft; set: Set; certificates: Certificate[]; edit: (step: StepId) => void }) {
  const [asking, setAsking] = useState(Boolean(draft.referralCode));
  const profile = toProfile(draft);
  const { payout } = profile;
  const range = profile.pricing.from === profile.pricing.to ? money(profile.pricing.from) : `${money(profile.pricing.from)} to ${money(profile.pricing.to)}`;
  const rows: [StepId, string, ReactNode][] = [
    ["you", "You", <>{profile.name}<br />{formatPhone(profile.phone)}</>],
    ["work", "Work", profile.services.map((s) => SERVICES[s].label).join(", ")],
    ["area", "Area", `${profile.baseArea}, and up to ${draft.radiusKm} km away`],
    ["experience", "About you", <>{plural(profile.yearsExperience, "year")} of experience<br />{profile.bio}</>],
    ["price", "Price", `${range} a job`],
    ["certificates", "Certificates", certificates.length ? certificates.map(certificateTitle).join(", ") : "None added"],
    ["payout", "Paid to", <>{payout.type === "momo" ? MOMO_NETWORKS[payout.network].label : payout.bank}, {payout.type === "momo" ? formatPhone(payout.number) : payout.number}<br />{payout.name}</>],
  ];
  return <>
    <dl className="ob-review">
      {rows.map(([id, term, detail]) => (
        <div key={id}><dt>{term}</dt><dd>{detail}</dd><button type="button" onClick={() => edit(id)}>Edit<span className="sr-only"> {term.toLowerCase()}</span></button></div>
      ))}
    </dl>
    {asking
      ? <Field label="Invite code" optional hint={isPartnerCode(normalizeWorkerReferralCode(draft.referralCode)) ? "From a Siesie Partner Manager. Joining is free: nobody should ask you for money." : "From another Siesie worker or a Partner Manager."}>{(p) => <input {...p} className="field figure max-w-xs uppercase" maxLength={20} autoCapitalize="characters" value={draft.referralCode} onChange={(e) => set({ referralCode: e.target.value.toUpperCase() })} />}</Field>
      : <button type="button" className="ob-link" onClick={() => setAsking(true)}>I have an invite code</button>}
    <p className="ob-quiet">{ID_NOTE} By continuing you agree to our <Link to="/terms">Terms</Link> and <Link to="/privacy">Privacy Policy</Link>.</p>
  </>;
}

/** Two choices side by side, one of them always on. */
function Switch<T extends string>({ label, name, value, options, onChange }: { label: string; name: string; value: T; options: [T, string][]; onChange: (next: T) => void }) {
  return (
    <fieldset className="ob-switch">
      <legend className="sr-only">{label}</legend>
      {options.map(([id, text]) => <label key={id}><input type="radio" name={name} className="sr-only" checked={value === id} onChange={() => onChange(id)} /><span>{text}</span></label>)}
    </fieldset>
  );
}

/** The card customers will see in search, filling in with each answer. Beside the questions on a wide screen, under the summary on a phone. */
function Preview({ draft }: { draft: Draft }) {
  const { years, from, bio, services } = draft;
  const worker: Worker = {
    ...toProfile(draft), id: "preview", name: draft.name.trim() || "Your name", baseArea: draft.baseArea || "Your area",
    yearsExperience: Number(years) || 0, verification: "not_submitted", portfolio: [], joinedAt: "",
  };
  return (
    <aside className="ob-preview" aria-label="Your card in search">
      <h2>Your card in search</h2>
      {services.length
        ? <div inert className={cn(!bio.trim() && "no-bio", !(Number(from) > 0) && "no-price")}><ProCard worker={worker} rating={null} reviews={0} distanceKm={null} /></div>
        : <p className="ob-preview-empty">It appears here when you pick your first service, and fills in as you go.</p>}
    </aside>
  );
}
