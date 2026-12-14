import { useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { WorkerProfileForm } from "../../components/WorkerProfileForm";
import { Button, PageHeader } from "../../components/ui";
import { useToast } from "../../components/Toast";
import { claimWorkerRole, findCustomer, findWorker, registerWorker, signOut, startIdentityVerification, useDb, useSessionState } from "../../data/store";
import { LIVE_BACKEND } from "../../data/runtime";
import { useTitle } from "../../lib/hooks";
import { getPendingWorkerReferral } from "../../lib/workerReferrals";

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

  if (LIVE_BACKEND && !ready) return <p className="session-loading">Opening your account…</p>;
  if (LIVE_BACKEND && !session) return <Navigate to={loginSignupUrl} replace />;
  if (session?.role === "admin") return <Navigate to="/admin" replace />;
  // Already signed up: the workspace carries on from here (ID check, requests), instead of a second sign-up form.
  if (ownWorker && (ownWorker.services.length > 0 || ownWorker.verification === "pending" || ownWorker.verification === "verified")) {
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

  return <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
    <PageHeader title="Put your skills to work" lead="A few details, then a quick ID check." />
    <WorkerProfileForm
      initialName={existingProfile?.name ?? ""}
      initialPhone={existingProfile?.phone ?? ""}
      initialReferralCode={pendingRef}
      onSave={async (value) => {
        try {
          await registerWorker(value);
          if (LIVE_BACKEND) {
            try {
              await startIdentityVerification("/work?persona=1");
            } catch (e) {
              toast(`Profile saved, but the ID check didn't open: ${(e as Error).message} Tap Verify in your workspace to try again.`, "error");
              navigate("/work", { flushSync: true });
            }
          } else {
            toast("You're verified. Your profile is now live for customers.");
            navigate("/work", { flushSync: true });
          }
        } catch (e) {
          toast((e as Error).message, "error");
          throw e;
        }
      }}
    />
  </div>;
}
