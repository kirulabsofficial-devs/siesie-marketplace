import { useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { Button } from "../../components/ui";
import { useToast } from "../../components/Toast";
import { claimWorkerRole, findCustomer, findWorker, getDb, registerWorker, signOut, startIdentityVerification, submitCredential, useDb, useSessionState, type WorkerProfileInput } from "../../data/store";
import { LIVE_BACKEND } from "../../data/runtime";
import { useTitle } from "../../lib/hooks";
import { certificateTitle, clearDraft, type Certificate } from "../../lib/onboarding";
import { getPendingWorkerReferral } from "../../lib/workerReferrals";
import { WorkerOnboarding } from "./WorkerOnboarding";
import "../../styles/onboarding.css";

export function WorkerJoin() {
  useTitle("Register as a worker · Siesie");
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const session = useDb((d) => d.session);
  const existingProfile = useDb((d) => (d.session ? findWorker(d, d.session.userId) ?? findCustomer(d, d.session.userId) : undefined));
  const ownWorker = useDb((d) => (d.session?.role === "worker" ? findWorker(d, d.session.userId) : undefined));
  const { ready } = useSessionState();
  const claiming = useRef(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  // While it sends, the new profile must not redirect away from its own certificates and ID check.
  const [status, setStatus] = useState("");
  const [unsent, setUnsent] = useState<{ certificates: Certificate[]; reason: string } | null>(null);
  const pendingRef = getPendingWorkerReferral(params);
  const loginSignupUrl = pendingRef
    ? `/login?as=worker&mode=signup&next=/join&ref=${encodeURIComponent(pendingRef)}`
    : "/login?as=worker&mode=signup&next=/join";

  // A new account arriving on /join as a customer (Google or email sign-up) becomes a professional account.
  useEffect(() => {
    if (!LIVE_BACKEND || !ready || !session || session.role !== "customer" || claiming.current || claimError) return;
    claiming.current = true;
    void claimWorkerRole(pendingRef).catch((e: unknown) => {
      setClaimError(e instanceof Error ? e.message : "This account couldn't be switched to a professional account.");
    });
  }, [ready, session, claimError, pendingRef]);

  // Coming back from the ID check with the browser's Back button can restore this page mid-send.
  useEffect(() => {
    if (!status) return;
    const restored = (e: PageTransitionEvent) => { if (e.persisted) navigate("/work", { replace: true }); };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [status, navigate]);

  if (LIVE_BACKEND && !ready) return <p className="session-loading">Opening your account…</p>;
  if (LIVE_BACKEND && !session) return <Navigate to={loginSignupUrl} replace />;
  if (session?.role === "admin") return <Navigate to="/admin" replace />;
  // Already signed up: the workspace carries on from here (ID check, requests), instead of a second sign-up form.
  if (!status && !unsent && ownWorker && (ownWorker.services.length > 0 || ownWorker.verification === "pending" || ownWorker.verification === "verified")) {
    return <Navigate to="/work" replace />;
  }
  if (LIVE_BACKEND && session?.role === "customer") {
    if (!claimError) return <p className="session-loading">Setting up your professional account…</p>;
    return (
      <div className="mx-auto max-w-lg px-4 py-14 text-center">
        <h1 className="display-narrow text-2xl">This account can't become a pro account</h1>
        <p role="alert" className="mt-3 text-ink-soft">{claimError} Sign out, then create a separate professional account with another email address.</p>
        <Button className="mt-6" onClick={async () => { await signOut(); navigate(loginSignupUrl, { replace: true }); }}>Sign out</Button>
      </div>
    );
  }
  if (LIVE_BACKEND && session?.role !== "worker") return <Navigate to={loginSignupUrl} replace />;

  async function checkId() {
    if (!LIVE_BACKEND) {
      toast("You're verified. Your profile is now live for customers.");
      navigate("/work", { flushSync: true });
      return;
    }
    setStatus("Opening the ID check…");
    try {
      await startIdentityVerification("/work?persona=1");
    } catch (e) {
      toast(`Profile saved, but the ID check didn't open: ${(e as Error).message} Tap Verify in your workspace to try again.`, "error");
      navigate("/work", { flushSync: true });
    }
  }
  /** The profile is already saved by now, so a photo that won't upload never undoes it. */
  async function sendCertificates(certificates: Certificate[]) {
    const left: Certificate[] = [];
    let reason = "";
    for (const c of certificates) {
      setStatus(certificates.length > 1 ? "Sending your certificates…" : "Sending your certificate…");
      try { await submitCredential(getDb().session!.userId, { kind: c.kind, title: certificateTitle(c), photo: c.photo }); }
      catch (e) { left.push(c); reason = e instanceof Error ? e.message : ""; }
    }
    if (left.length) { setUnsent({ certificates: left, reason }); setStatus(""); return; }
    setUnsent(null);
    await checkId();
  }
  async function finish(profile: WorkerProfileInput, certificates: Certificate[]) {
    setStatus("Saving your profile…");
    try { await registerWorker(profile); }
    catch (e) { setStatus(""); throw e; }
    clearDraft();
    await sendCertificates(certificates);
  }

  if (unsent) {
    const one = unsent.certificates.length === 1;
    return (
      <div className="ob-saved" role="alert">
        <h1>Your profile is saved, but {one ? "a certificate" : "some certificates"} didn't send.</h1>
        <p>{unsent.reason || "Check your connection and try again."} You can also carry on and add {one ? "it" : "them"} later, under Your profile.</p>
        <div>
          <Button size="lg" busy={!!status} onClick={() => void sendCertificates(unsent.certificates)}>{status || "Try again"}</Button>
          <Button size="lg" variant="secondary" disabled={!!status} onClick={() => void checkId()}>Continue without {one ? "it" : "them"}</Button>
        </div>
      </div>
    );
  }
  return (
    <WorkerOnboarding
      owner={session?.userId ?? "guest"}
      name={existingProfile?.name ?? ""}
      phone={existingProfile?.phone ?? ""}
      referralCode={pendingRef}
      status={status}
      onFinish={finish}
    />
  );
}
