import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { CheckCircleIcon, WhatsappLogoIcon } from "@phosphor-icons/react";
import { AREAS } from "../../config";
import { Answers, StepScreen, Switch, useStepFlow } from "../../components/StepFlow";
import { Field, LinkButton } from "../../components/ui";
import { applyAsPartner, partnerProgramme, useRemote, type PartnerApplicationInput } from "../../data/partners";
import { LIVE_BACKEND } from "../../data/runtime";
import { findCustomer, findWorker, useDb } from "../../data/store";
import { requireSupabase } from "../../data/supabase";
import { firstName, phone as formatPhone, plural } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import {
  applyErrors, applyReady, APPLY_STEPS, clearApplication, emptyApplication, loadApplication, saveApplication, toApplication, verifyMeUrl,
  type ApplyDraft, type ApplyErrors, type ApplyStep,
} from "../../lib/partnerApplication";
import { normalizePhone } from "../../lib/validation";
import { ApplicationsClosed, NextSteps } from "./BecomePartner";
import "../../styles/partner.css";

const ASK: Record<ApplyStep, { title: string; lead: string }> = {
  you: { title: "How do we reach you?", lead: "We call or WhatsApp you before we decide, so use a number you answer." },
  business: { title: "What's your business?", lead: "You can apply with or without a business certificate." },
  place: { title: "Where would you help workers?", lead: "They need a place to walk into when they're stuck." },
  workers: { title: "Do you know skilled workers?", lead: "Plumbers, cleaners, electricians, painters. A rough number is fine, and you can skip this." },
  send: { title: "Is everything right?", lead: "Check your answers, then agree to two things." },
};
const CITIES: [PartnerApplicationInput["city"], string][] = [["Accra", "Accra"], ["Tema", "Tema"], ["Kumasi", "Kumasi"], ["Elsewhere", "Somewhere else"]];

/** /partner/apply: the application, one question per screen. Nothing is sent until the last one. */
export function PartnerApply() {
  useTitle("Apply to be a Partner Manager · Siesie");
  const { data, error } = useRemote(partnerProgramme);
  const account = useDb((d) => (d.session ? findCustomer(d, d.session.userId) ?? findWorker(d, d.session.userId) : undefined));
  // Without an answer from Siesie a finished application could not be sent either, so say so first.
  if (!data) return error ? <ApplicationsClosed reason="offline" /> : <p className="session-loading" role="status">Opening the application…</p>;
  if (!data.open) return <ApplicationsClosed reason="closed" />;
  return <Application name={account?.name ?? ""} phone={account?.phone ?? ""} email={account?.email ?? ""} />;
}

function Application({ name, phone, email }: { name: string; phone: string; email: string }) {
  const [draft, setDraft] = useState<ApplyDraft>(() => {
    const saved = loadApplication();
    return emptyApplication({ ...saved, name: saved.name || name, phone: saved.phone || phone, email: saved.email || email });
  });
  const [errors, setErrors] = useState<ApplyErrors>({});
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<{ status: "received" | "already"; name: string; phone: string; registered: boolean } | null>(null);
  const flow = useStepFlow(APPLY_STEPS, (s) => applyReady(s, draft));
  const { step } = flow;

  useEffect(() => { setErrors({}); setProblem(""); }, [step]);
  useEffect(() => { if (!sent) saveApplication(draft); }, [draft, sent]);
  // Someone already signed in: their partner page opens with the address they apply with, so start from that one.
  useEffect(() => {
    if (!LIVE_BACKEND) return;
    let active = true;
    void requireSupabase().auth.getSession().then(({ data }) => {
      const own = data.session?.user.email;
      if (active && own) setDraft((d) => (d.email ? d : { ...d, email: own }));
    });
    return () => { active = false; };
  }, []);

  const set = (patch: Partial<PartnerApplicationInput>) => {
    setDraft((d) => ({ ...d, ...patch }));
    if (Object.keys(errors).length) setErrors({});
  };
  async function next(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const found = applyErrors(step, draft);
    if (Object.keys(found).length) { setErrors(found); return; }
    if (step !== "send") {
      setDraft((d) => ({ ...d, done: d.done.includes(step) ? d.done : [...d.done, step] }));
      flow.advance();
      return;
    }
    setSending(true);
    setProblem("");
    try {
      const { status } = await applyAsPartner(toApplication(draft), draft.clientId);
      clearApplication();
      setSent({ status, name: draft.name.trim(), phone: formatPhone(normalizePhone(draft.phone)), registered: draft.registered });
      window.scrollTo(0, 0);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "That didn't send. Check your connection and try again.");
    } finally { setSending(false); }
  }

  if (sent) {
    const already = sent.status === "already";
    return (
      <div className="ob-saved">
        <CheckCircleIcon size={44} weight="fill" className="text-icon" aria-hidden />
        <h1 role="status" tabIndex={-1} className="outline-none" ref={(el) => el?.focus({ preventScroll: true })}>{already ? `We already have your application, ${firstName(sent.name)}.` : `Thank you, ${firstName(sent.name)}. We have your application.`}</h1>
        <p>{sent.registered
          ? <>We'll call you on {sent.phone} to verify you. You can also message us on WhatsApp and do it there.</>
          : <>There's one thing left: we verify you on WhatsApp, because you don't have a business certificate. Message us and have your Ghana Card with you.</>}</p>
        <p>If you are approved, your partner link will arrive by email and text.</p>
        <div>
          <LinkButton to={verifyMeUrl(sent)} target="_blank" rel="noopener noreferrer" size="lg"><WhatsappLogoIcon size={22} aria-hidden />Verify on WhatsApp</LinkButton>
          <LinkButton to="/" size="lg" variant="secondary">Back to Siesie</LinkButton>
        </div>
      </div>
    );
  }

  const skip = step === "workers" && !draft.workersKnown && !draft.note.trim();
  return (
    <StepScreen
      flow={flow} label="Application" title={ASK[step].title} lead={ASK[step].lead} errors={errors} problem={problem} sending={sending} final={step === "send"} onSubmit={next} quietNext={skip}
      next={sending ? "Sending…" : step === "send" ? "Send application" : flow.editing ? "Save" : skip ? "Skip for now" : "Next"}
      aside={<aside className="ob-preview" aria-labelledby="pm-next-h"><h2 id="pm-next-h">What happens next</h2><NextSteps /></aside>}
    >
      {step === "you" && <>
        <Field label="Your full name" error={errors.name}>{(p) => <input {...p} className="field" autoComplete="name" maxLength={100} value={draft.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
        <Field label="Phone number" hint="Use your WhatsApp number if you have one." error={errors.phone}>{(p) => <input {...p} className="field figure" type="tel" inputMode="tel" autoComplete="tel" placeholder="024 123 4567" maxLength={20} value={draft.phone} onChange={(e) => set({ phone: e.target.value })} />}</Field>
        <Field label="Email address" hint="If you're approved, you open your partner page with this address." error={errors.email}>{(p) => <input {...p} className="field" type="email" inputMode="email" autoComplete="email" maxLength={200} value={draft.email} onChange={(e) => set({ email: e.target.value })} />}</Field>
      </>}
      {step === "business" && <>
        <Field label="Business or shop name" error={errors.businessName}>{(p) => <input {...p} className="field" autoComplete="organization" maxLength={120} value={draft.businessName} onChange={(e) => set({ businessName: e.target.value })} />}</Field>
        <Switch label="Do you have a business certificate?" name="pm-certificate" showLabel value={draft.registered ? "yes" : "no"} onChange={(v) => set({ registered: v === "yes" })} options={[["yes", "Yes"], ["no", "No"]]} />
        {draft.registered
          ? <Field label="TIN or registration number" hint="Either one is fine." error={errors.registrationNo}>{(p) => <input {...p} className="field figure" autoComplete="off" autoCapitalize="characters" maxLength={40} value={draft.registrationNo} onChange={(e) => set({ registrationNo: e.target.value })} />}</Field>
          : <p className="ob-quiet" role="status">That's fine. We'll verify you on WhatsApp after you apply.</p>}
      </>}
      {step === "place" && <>
        <div className="grid gap-2">
          <Switch label="City" name="pm-city" showLabel value={draft.city} onChange={(city) => set({ city })} options={CITIES} />
          {(draft.city === "Kumasi" || draft.city === "Elsewhere") && <p className="ob-quiet" role="status">We're starting in Accra and Tema. You can still apply.</p>}
        </div>
        <Field label="Area or district" error={errors.area}>{(p) => <><input {...p} className="field" list="pm-areas" maxLength={100} placeholder="e.g. Madina" value={draft.area} onChange={(e) => set({ area: e.target.value })} /><datalist id="pm-areas">{AREAS.filter((a) => a !== "Other").map((a) => <option key={a} value={a} />)}</datalist></>}</Field>
        <Agree checked={draft.hasOffice} error={errors.hasOffice} onChange={(hasOffice) => set({ hasOffice })}>I have an office or shop in this area.</Agree>
      </>}
      {step === "workers" && <>
        <Field label="How many do you know?" optional>{(p) => <input {...p} className="field figure max-w-40" inputMode="numeric" maxLength={4} placeholder="e.g. 20" value={draft.workersKnown} onChange={(e) => set({ workersKnown: e.target.value.replace(/\D/g, "") })} />}</Field>
        <Field label="How do you know them?" optional>{(p) => <textarea {...p} className="field" rows={4} maxLength={500} placeholder="e.g. Plumbers and masons buy from my shop every week" value={draft.note} onChange={(e) => set({ note: e.target.value })} />}</Field>
      </>}
      {step === "send" && <>
        <Answers<ApplyStep> edit={(s) => flow.go(s, true)} rows={[
          ["you", "You", <>{draft.name.trim()}<br />{formatPhone(normalizePhone(draft.phone))}<br />{draft.email.trim()}</>],
          ["business", "Business", <>{draft.businessName.trim()}<br />{draft.registered ? draft.registrationNo.trim().toUpperCase() : "No certificate: verify on WhatsApp"}</>],
          ["place", "Where", `${draft.area.trim()}, ${draft.city === "Elsewhere" ? "outside Accra, Tema and Kumasi" : draft.city}`],
          ["workers", "Workers you know", <>{draft.workersKnown ? `About ${plural(Number(draft.workersKnown), "worker")}` : !draft.note.trim() && "Skipped"}{draft.workersKnown && draft.note.trim() && <br />}{draft.note.trim()}</>],
        ]} />
        <div className="grid gap-1 border-t border-line pt-4">
          <Agree checked={draft.freeForWorkers} error={errors.freeForWorkers} onChange={(freeForWorkers) => set({ freeForWorkers })}>I will never charge a worker to join Siesie.</Agree>
          <Agree checked={draft.hasSmartphone} error={errors.hasSmartphone} onChange={(hasSmartphone) => set({ hasSmartphone })}>I have a smartphone with internet.</Agree>
        </div>
        <p className="ob-quiet">We use these details only to consider your application and to contact you about it. See our <Link to="/privacy">privacy policy</Link>.</p>
      </>}
    </StepScreen>
  );
}

/** One thing to confirm, with its own message when it's missed. */
function Agree({ checked, error, onChange, children }: { checked: boolean; error?: string; onChange: (on: boolean) => void; children: ReactNode }) {
  const errId = useId();
  return (
    <div className="pm-checks">
      <label><input type="checkbox" checked={checked} aria-invalid={error ? true : undefined} aria-describedby={error ? errId : undefined} onChange={(e) => onChange(e.target.checked)} /><span>{children}</span></label>
      {error && <p id={errId} className="ob-error pl-[34px]">{error}</p>}
    </div>
  );
}
