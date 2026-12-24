import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate } from "react-router";
import { CameraIcon, CheckCircleIcon, LockSimpleIcon, TrashIcon, UserFocusIcon, WhatsappLogoIcon } from "@phosphor-icons/react";
import { Answers, StepScreen, useStepFlow } from "../../components/StepFlow";
import { LivenessCheck, type LivenessResult } from "../../components/LivenessCheck";
import { toThumb } from "../../components/PhotoPicker";
import { Field, LinkButton } from "../../components/ui";
import { BRAND } from "../../config";
import { findWorker, submitIdentityCheck, useDb, useSessionState } from "../../data/store";
import { LIVE_BACKEND } from "../../data/runtime";
import type { IdentityDocKind } from "../../data/types";
import { useTitle } from "../../lib/hooks";
import { normalizeAltDocumentNumber, normalizeGhanaCard } from "../../lib/validation";
import { canSendIdentity, IDENTITY_DOC_OPTIONS, identityDocLabel, identityWithTeam } from "../../lib/verification";
import "../../styles/onboarding.css";

type Step = "document" | "photo" | "face" | "review";
const STEPS: Step[] = ["document", "photo", "face", "review"];
type Errors = Partial<Record<"number" | "photo" | "face" | "momo" | "consent" | "guarantorPhone", string>>;

/** Kept in memory only: no ID photo or face is ever saved on the phone. Leaving the page starts again. */
interface Draft {
  docKind: IdentityDocKind;
  number: string;
  front?: string;
  face?: LivenessResult;
  /** The worker chose a WhatsApp video call with the team instead of the face check. */
  byCall: boolean;
  callSelfie?: string;
  momo: boolean;
  guarantorName: string;
  guarantorPhone: string;
  consent: boolean;
}

function numberProblem(kind: IdentityDocKind, raw: string) {
  if (kind === "nia_slip") return null;
  if (kind === "ghana_card") return /^GHA-\d{9}-\d$/.test(normalizeGhanaCard(raw)) ? null : "Use the Ghana Card format GHA-123456789-0.";
  return /^[A-Z0-9/-]{5,24}$/.test(normalizeAltDocumentNumber(raw)) ? null : "Enter the number on your ID (5–24 letters or numbers).";
}

const ready = (d: Draft) => (step: Step) =>
  step === "document" ? !numberProblem(d.docKind, d.number)
    : step === "photo" ? d.docKind === "nia_slip" || Boolean(d.front)
      : step === "face" ? (d.byCall ? Boolean(d.callSelfie) : Boolean(d.face))
        : false;

/**
 * Siesie's own ID check: a photo of the worker's ID, then a face check on their phone. A Siesie admin
 * compares the two. The photos are deleted automatically as soon as the admin approves or declines.
 */
export function WorkerVerify() {
  useTitle("Verify your ID · Siesie");
  const session = useDb((d) => d.session);
  const worker = useDb((d) => (d.session?.role === "worker" ? findWorker(d, d.session.userId) : undefined));
  const { ready: sessionReady } = useSessionState();
  const [sent, setSent] = useState(false);

  if (LIVE_BACKEND && !sessionReady) return <p className="session-loading">Opening your account…</p>;
  if (!session) return <Navigate to="/login?as=worker&next=/verify-id" replace />;
  if (session.role !== "worker") return <Navigate to={session.role === "admin" ? "/admin/verifications" : "/"} replace />;
  if (!worker || !worker.services.length) return <Navigate to="/join" replace />;
  if (sent || identityWithTeam(worker)) {
    const call = worker.ghanaCard?.liveness?.method === "video_call" || worker.ghanaCard?.docKind === "nia_slip";
    return (
      <Done title="Your ID is with our team" body={call
        ? `A Siesie admin will message you on WhatsApp for a short video call, usually within one working day. Your photos are deleted as soon as they decide.`
        : "A Siesie admin checks it, usually within one working day, and we'll let you know. Your photos are deleted as soon as they decide."} />
    );
  }
  if (worker.verification === "verified") return <Done title="You're verified" body="Customers can find you and book you." />;
  if (!canSendIdentity(worker)) return <Done title="Your ID check is being reviewed" body={`We'll let you know when it's done. Questions? WhatsApp us at ${BRAND.supportWhatsApp}.`} />;
  return <IdentitySteps workerId={worker.id} onSent={() => setSent(true)} />;
}

function Done({ title, body }: { title: string; body: string }) {
  return (
    <div className="ob-saved" role="status">
      <h1>{title}</h1>
      <p>{body}</p>
      <div><LinkButton size="lg" to="/work">Go to your workspace</LinkButton></div>
    </div>
  );
}

function IdentitySteps({ workerId, onSent }: { workerId: string; onSent: () => void }) {
  const [draft, setDraft] = useState<Draft>({ docKind: "ghana_card", number: "", byCall: false, momo: false, guarantorName: "", guarantorPhone: "", consent: false });
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);
  const flow = useStepFlow(STEPS, ready(draft));
  const { step } = flow;
  const option = IDENTITY_DOC_OPTIONS.find((o) => o.kind === draft.docKind) ?? IDENTITY_DOC_OPTIONS[0];
  const label = identityDocLabel(draft.docKind);
  const needsMomo = draft.docKind === "voter_id" || draft.docKind === "nia_slip";
  useEffect(() => { setErrors({}); setProblem(""); }, [step]);
  const set = (patch: Partial<Draft>) => { setDraft((d) => ({ ...d, ...patch })); setErrors({}); };

  function check(): Errors {
    if (step === "document") { const n = numberProblem(draft.docKind, draft.number); return n ? { number: n } : {}; }
    if (step === "photo") return ready(draft)("photo") ? {} : { photo: `Take a photo of your ${label}.` };
    if (step === "face") return ready(draft)("face") ? {} : { face: draft.byCall ? "Add a selfie for our team." : "Finish the face check first." };
    return {
      ...(needsMomo && !draft.momo ? { momo: "Confirm that your payout MoMo is in your own name." } : {}),
      ...(!draft.consent ? { consent: "Tick this to send your photos to Siesie's team." } : {}),
    };
  }

  async function next(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const found = check();
    if (Object.keys(found).length) { setErrors(found); return; }
    if (step !== "review") { flow.advance(); return; }
    setSending(true);
    setProblem("");
    try {
      await submitIdentityCheck(workerId, {
        docKind: draft.docKind,
        number: draft.number,
        frontPhoto: draft.front,
        selfie: draft.byCall ? draft.callSelfie! : draft.face!.selfie,
        liveness: draft.byCall ? { method: "video_call" } : { method: "camera", frames: draft.face!.frames, challenges: draft.face!.challenges, seconds: draft.face!.seconds },
        momoNameConfirmed: draft.momo,
        guarantorName: draft.guarantorName,
        guarantorPhone: draft.guarantorPhone,
      });
      onSent();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Your ID couldn't be sent. Check your connection and try again.");
      setSending(false);
    }
  }

  const ask: Record<Step, { title: string; lead: ReactNode }> = {
    document: { title: "Which ID will you use?", lead: "Choose one you have with you. The name on it should match the name on your Siesie profile." },
    photo: draft.docKind === "nia_slip"
      ? { title: "Add a photo of your NIA slip", lead: "If you have one. It helps our team, but you can go on without it." }
      : { title: `Take a photo of your ${label}`, lead: "Lay it flat in good light, with all four corners showing and nothing covering it." },
    face: draft.byCall
      ? { title: "A video call instead", lead: "A Siesie admin will call you on WhatsApp to check it's you. Add a clear selfie for them to compare." }
      : { title: "Now a quick face check", lead: "It shows our team that a real person is holding the phone. It takes about 20 seconds." },
    review: { title: "Ready to send?", lead: "A Siesie admin compares your ID with your face, usually within one working day." },
  };
  const quiet = step === "photo" && draft.docKind === "nia_slip" && !draft.front;
  return (
    <StepScreen
      flow={flow} label="ID check" title={ask[step].title} lead={ask[step].lead} errors={errors} problem={problem} sending={sending} final={step === "review"} onSubmit={next} quietNext={quiet}
      next={sending ? "Sending…" : step === "review" ? "Send to Siesie" : quiet ? "Skip" : "Next"}
      aside={<Privacy />}
    >
      {step === "document" && <>
        <fieldset>
          <legend className="sr-only">ID type</legend>
          <ul className="ob-services">
            {IDENTITY_DOC_OPTIONS.map((o) => (
              <li key={o.kind}><label>
                <input type="radio" name="id-kind" checked={draft.docKind === o.kind} onChange={() => set({ docKind: o.kind, front: undefined })} />
                <span>{o.label.split(" (")[0]}<small>{o.label.includes("(") ? o.label.slice(o.label.indexOf("(") + 1, -1) : ""}</small></span>
              </label></li>
            ))}
          </ul>
        </fieldset>
        <Field label={option.numberLabel} optional={!option.needsFrontPhoto} error={errors.number} hint={draft.docKind === "ghana_card" ? "Like GHA-123456789-0" : undefined}>
          {(p) => <input {...p} className="field figure uppercase" autoCapitalize="characters" maxLength={30} placeholder={option.placeholder} value={draft.number} onChange={(e) => set({ number: e.target.value.toUpperCase() })} />}
        </Field>
        {draft.docKind === "nia_slip" && <div className="ob-two">
          <Field label="Guarantor's name" optional hint="A verified Siesie worker or a relative with a Ghana Card">
            {(p) => <input {...p} className="field" maxLength={100} value={draft.guarantorName} onChange={(e) => set({ guarantorName: e.target.value })} />}
          </Field>
          <Field label="Guarantor's phone" optional error={errors.guarantorPhone}>
            {(p) => <input {...p} className="field figure" type="tel" inputMode="tel" maxLength={16} placeholder="024 123 4567" value={draft.guarantorPhone} onChange={(e) => set({ guarantorPhone: e.target.value })} />}
          </Field>
        </div>}
      </>}

      {step === "photo" && <PhotoTaker value={draft.front} error={errors.photo} label={draft.docKind === "nia_slip" ? "Take a photo of your NIA slip" : `Take a photo of your ${label}`} camera="environment" onChange={(front) => set({ front })} alt={`Your photo of your ${label}`} />}

      {step === "face" && (draft.byCall ? <>
        <PhotoTaker value={draft.callSelfie} error={errors.face} label="Take a selfie" camera="user" onChange={(callSelfie) => set({ callSelfie })} alt="Your selfie" />
        <p className="ob-quiet"><WhatsappLogoIcon size={18} className="mr-1 inline" aria-hidden />The call takes about 2 minutes. Keep your ID with you.</p>
        <button type="button" className="ob-link" onClick={() => set({ byCall: false, callSelfie: undefined })}>Do the face check instead</button>
      </> : draft.face ? <>
        <div className="lv-done">
          <img src={draft.face.selfie} alt="Your photo from the face check" />
          <p><CheckCircleIcon size={22} weight="fill" aria-hidden />Face check done</p>
        </div>
        <button type="button" className="ob-link" onClick={() => set({ face: undefined })}>Do it again</button>
      </> : <>
        <LivenessCheck onDone={(face) => set({ face })} onFallback={() => set({ byCall: true })} onStart={() => setErrors({})} />
        {errors.face && <p className="ob-error" role="alert">{errors.face}</p>}
      </>)}

      {step === "review" && <>
        <Answers<Step> edit={(s) => flow.go(s, true)} rows={[
          ["document", "ID", <>{label}{draft.number.trim() ? <><br /><span className="figure">{draft.docKind === "ghana_card" ? normalizeGhanaCard(draft.number) : draft.number.trim()}</span></> : null}</>],
          ["photo", "Photo of your ID", draft.front ? <img className="lv-thumb" src={draft.front} alt={`Your photo of your ${label}`} /> : "None added"],
          ["face", draft.byCall ? "Selfie" : "Face check", draft.byCall ? <>WhatsApp video call with our team{draft.callSelfie && <img className="lv-thumb" src={draft.callSelfie} alt="Your selfie" />}</> : <>Done<img className="lv-thumb" src={draft.face!.selfie} alt="Your photo from the face check" /></>],
        ]} />
        <label className="idv-tick">
          <input type="checkbox" checked={draft.momo} aria-invalid={errors.momo ? true : undefined} onChange={(e) => set({ momo: e.target.checked })} />
          <span>My payout MoMo wallet is registered in my own name{needsMomo ? "" : " (helps us check you faster)"}</span>
        </label>
        {errors.momo && <p className="ob-error" role="alert">{errors.momo}</p>}
        <label className="idv-tick">
          <input type="checkbox" checked={draft.consent} aria-invalid={errors.consent ? true : undefined} onChange={(e) => set({ consent: e.target.checked })} />
          <span>Siesie's team may look at these photos to confirm who I am. They are deleted as soon as a decision is made.</span>
        </label>
        {errors.consent && <p className="ob-error" role="alert">{errors.consent}</p>}
        <p className="ob-quiet">See our <Link to="/privacy">Privacy Policy</Link>.</p>
      </>}
    </StepScreen>
  );
}

/** A photo from the phone's camera (or its photos, on a computer), shrunk before anything is sent. */
function PhotoTaker({ value, onChange, label, camera, alt, error }: { value?: string; onChange: (src: string | undefined) => void; label: string; camera: "user" | "environment"; alt: string; error?: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function take(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (file.type === "application/pdf") { setProblem("That's a PDF. Take a photo instead."); return; }
    setBusy(true);
    setProblem("");
    try { onChange(await toThumb(file)); } catch { setProblem("That photo couldn't be opened. Try again, or choose a JPG or PNG."); } finally { setBusy(false); }
  }
  return <>
    {value && <img className="idv-photo" src={value} alt={alt} />}
    <label className={value ? "ob-upload is-more" : "ob-upload"} aria-busy={busy || undefined}>
      <CameraIcon size={value ? 20 : 30} aria-hidden />
      <span>{busy ? "Opening your photo…" : value ? "Take it again" : label}</span>
      {!value && <small>Your phone's camera opens</small>}
      <input type="file" accept="image/*" capture={camera} className="sr-only" disabled={busy} aria-invalid={error ? true : undefined} onChange={(e) => void take(e.target)} />
    </label>
    {(problem || error) && <p className="ob-error" role="alert">{problem || error}</p>}
  </>;
}

function Privacy() {
  return (
    <aside className="ob-preview idv-privacy" aria-label="Who sees your photos">
      <h2>Who sees your photos</h2>
      <ul>
        <li><LockSimpleIcon size={20} aria-hidden /><span>Only Siesie's team. Customers never see your ID or these photos.</span></li>
        <li><UserFocusIcon size={20} aria-hidden /><span>The face check runs on your phone. Only three photos from it are sent.</span></li>
        <li><TrashIcon size={20} aria-hidden /><span>Everything is deleted as soon as an admin approves or declines. We keep only your ID number, so nobody can sign up twice with it.</span></li>
      </ul>
    </aside>
  );
}
