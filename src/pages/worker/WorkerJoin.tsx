import { useEffect, useRef } from "react";
import { Navigate, useNavigate } from "react-router";
import { WorkerProfileForm } from "../../components/WorkerProfileForm";
import { PageHeader } from "../../components/ui";
import { useToast } from "../../components/Toast";
import { claimWorkerRole, findCustomer, findWorker, registerWorker, startDiditVerification, useDb, useSessionState } from "../../data/store";
import { LIVE_BACKEND } from "../../data/runtime";
import { useTitle } from "../../lib/hooks";

export function WorkerJoin() {
  useTitle("Register as a worker · Siesie");
  const navigate = useNavigate();
  const toast = useToast();
  const session = useDb((d) => d.session);
  const existingProfile = useDb((d) => (d.session ? findWorker(d, d.session.userId) ?? findCustomer(d, d.session.userId) : undefined));
  const { ready } = useSessionState();
  const claiming = useRef(false);

  // If a new Google OAuth user arrives on /join with a fresh customer profile, promote them to worker automatically.
  useEffect(() => {
    if (!LIVE_BACKEND || !ready || !session || session.role !== "customer" || claiming.current) return;
    claiming.current = true;
    void claimWorkerRole().catch(() => {
      claiming.current = false;
    });
  }, [ready, session]);

  if (LIVE_BACKEND && !ready) return <p className="session-loading">Opening your account…</p>;
  if (LIVE_BACKEND && !session) return <Navigate to="/login?as=worker&mode=signup&next=/join" replace />;
  if (LIVE_BACKEND && session?.role === "customer") return <p className="session-loading">Setting up your professional account…</p>;
  if (LIVE_BACKEND && session?.role !== "worker") return <Navigate to="/login?as=worker&mode=signup&next=/join" replace />;

  return <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
    <PageHeader title="Put your skills to work" lead="Tell us what you do, where you work and how you want to be paid, then verify your ID in 60 seconds with Didit." />
    <WorkerProfileForm
      initialName={existingProfile?.name ?? ""}
      initialPhone={existingProfile?.phone ?? ""}
      onSave={async (value) => {
        try {
          await registerWorker(value);
          if (LIVE_BACKEND) {
            toast("Profile saved. Redirecting to Didit identity verification…");
            try {
              const sessionInfo = await startDiditVerification("/work?didit=1");
              if (!sessionInfo?.url) navigate("/work", { flushSync: true });
            } catch {
              toast("Profile saved. Start Didit ID verification from your workspace to go live.");
              navigate("/work", { flushSync: true });
            }
          } else {
            toast("Identity verified via Didit! Your profile is now live and admins have been notified.");
            navigate("/work", { flushSync: true });
          }
        } catch (e) {
          toast((e as Error).message, "error");
        }
      }}
    />
  </div>;
}
