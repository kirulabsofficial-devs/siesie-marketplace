import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ArrowLeftIcon, ArrowRightIcon, BriefcaseIcon, CrosshairIcon, ShieldCheckIcon, UserIcon } from "@phosphor-icons/react";
import { AREAS, BRAND } from "../config";
import { requireSupabase } from "../data/supabase";
import { claimWorkerRole, getDb, refreshSession, signOut, useDb } from "../data/store";
import { checkLiveSignup } from "../data/supabaseStore";
import { PRIVATE_PREVIEW_MESSAGE, setPlatformNotice, useAppMode } from "../data/platform";
import { Button, Field, Tile } from "../components/ui";
import { KenteBand } from "../components/Kente";
import { detectLocation, useGeoState } from "../lib/geo";
import { normalizePhone } from "../lib/validation";
import { useTitle } from "../lib/hooks";
import { cn } from "../lib/cn";
import {
  authMessage, cleanName, clearLoginFailures, isEmail, loginWait, MIN_FILL_MS, normalizeEmail, passwordProblem, PASSWORD_RULES, pause, recordLoginFailure, waitText,
} from "../lib/authSecurity";
import { getPendingWorkerReferral, isPartnerCode, normalizeWorkerReferralCode, savePendingWorkerReferral } from "../lib/workerReferrals";

const FORGOT_NOTICE = "If an account exists for this email, a password reset link is on its way.";
/** A message to show exactly as written, not replaced by a generic one. */
class Shown extends Error { }

function GoogleMark() {
  return (
    <svg className="size-4.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24Z" />
      <path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.13-1.57.38-2.29V6.62H1.29a11.99 11.99 0 0 0 0 10.76l3.98-3.09Z" />
      <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96Z" />
    </svg>
  );
}

export function RoleSelectionScreen({ onSelect }: { onSelect: (role: "customer" | "worker") => void }) {
  useTitle(`Sign in · ${BRAND.name}`);
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-14">
      <Link to="/" className="press -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-sm font-bold text-ink-soft hover:bg-grout hover:text-ink">
        <ArrowLeftIcon className="size-4" aria-hidden />
        Back to {BRAND.name}
      </Link>

      <Tile as="div" className="mt-4 overflow-hidden p-0">
        <KenteBand className="h-6 w-full" />
        <div className="p-6 sm:p-8">
          <p className="eyebrow text-brand">Welcome to {BRAND.name}</p>
          <h1 className="display mt-2 text-[1.875rem] sm:text-[2.25rem]">How would you like to sign in?</h1>
          <p className="mt-1.5 text-sm text-ink-soft">
            Choose your account type.
          </p>

          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => onSelect("customer")}
              className="card-press group flex flex-col justify-between rounded-[var(--radius-card)] border border-grout-deep bg-tile p-5 text-left transition-colors hover:border-brand hover:bg-brand-wash/35 sm:p-6"
            >
              <div>
                <UserIcon size={32} weight="duotone" className="icon-duotone text-icon transition-colors group-hover:text-brand" />
                <h2 className="display-narrow mt-1 text-xl text-ink">Customer</h2>
                <p className="mt-1.5 text-sm text-ink-soft">
                  Book verified workers.
                </p>
              </div>
              <span className="mt-6 inline-flex items-center gap-2 text-sm font-extrabold text-brand">
                Continue as customer
                <ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-1" aria-hidden />
              </span>
            </button>

            <button
              type="button"
              onClick={() => onSelect("worker")}
              className="card-press group flex flex-col justify-between rounded-[var(--radius-card)] border border-grout-deep bg-tile p-5 text-left transition-colors hover:border-brand hover:bg-brand-wash/35 sm:p-6"
            >
              <div>
                <BriefcaseIcon size={32} weight="duotone" className="icon-duotone text-icon transition-colors group-hover:text-brand" />
                <h2 className="display-narrow mt-1 text-xl text-ink">Worker</h2>
                <p className="mt-1.5 text-sm text-ink-soft">
                  Get job requests, send quotes and get paid.
                </p>
              </div>
              <span className="mt-6 inline-flex items-center gap-2 text-sm font-extrabold text-brand">
                Continue as worker
                <ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-1" aria-hidden />
              </span>
            </button>
          </div>

          <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-grout pt-5 text-xs text-ink-soft">
            <span className="inline-flex items-center gap-2">
              <ShieldCheckIcon className="size-4 shrink-0 text-celadon" aria-hidden />
              Verified workers &amp; protected bookings.
            </span>
            <Link to="/login?as=worker&mode=signup&next=/join" className="font-bold text-brand underline underline-offset-4">
              New worker? Create a pro account
            </Link>
          </div>
        </div>
      </Tile>
    </div>
  );
}

export function LiveLogin() {
  useTitle("Your account · Siesie");
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const session = useDb((d) => d.session);
  const asParam = params.get("as");
  const nextParam = params.get("next");
  const isReset = params.get("reset") === "1";
  const isInvite = params.get("invite") === "1" || params.get("mode") === "signup";
  const isOauthReturn = params.get("oauth") === "1";
  const emailParam = params.get("email") ?? "";
  // Waitlist mode: this is the team's way in. No account-type picker, no open sign-up.
  const team = useAppMode().mode === "waitlist";

  // A Partner Manager's way in. Their page is open to any kind of account, so they always land on it.
  const partner = nextParam === "/partner/hub";

  const hasExplicitRole = asParam === "worker" || asParam === "customer" || Boolean(nextParam) || isReset || isInvite || isOauthReturn;
  const role: "customer" | "worker" =
    asParam === "worker" || nextParam?.startsWith("/work") || nextParam === "/join" ? "worker" : "customer";

  const [mode, setMode] = useState<"login" | "signup" | "forgot" | "reset">(isReset ? "reset" : isInvite ? "signup" : "login");
  const [email, setEmail] = useState(emailParam);
  useEffect(() => {
    if (isReset) setMode("reset");
    else if (isInvite) setMode("signup");
    if (emailParam) setEmail(emailParam);
  }, [isReset, isInvite, emailParam]);
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [referralCode, setReferralCode] = useState(() => getPendingWorkerReferral(params));
  const { location: geoLocation, status: geoStatus } = useGeoState();
  const [area, setArea] = useState(() => geoLocation?.area ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // A honeypot: a field people never see, which simple bots fill in.
  const [company, setCompany] = useState("");
  // When this form appeared, to tell a person from a script that submits at once.
  const shownAt = useRef(Date.now());
  const oauthHandled = useRef(false);
  useEffect(() => { shownAt.current = Date.now(); }, [mode]);

  useEffect(() => {
    const ref = getPendingWorkerReferral(params);
    if (ref) setReferralCode(ref);
  }, [params]);

  // Handle Google OAuth return (and already-authenticated sessions returning with ?oauth=1).
  useEffect(() => {
    if (!isOauthReturn || !session || oauthHandled.current) return;
    oauthHandled.current = true;
    void (async () => {
      setBusy(true);
      try {
        if (session.access === false) {
          setPlatformNotice(PRIVATE_PREVIEW_MESSAGE);
          await signOut();
          return;
        }
        if (role === "worker" && session.role === "customer") {
          await claimWorkerRole(getPendingWorkerReferral(params));
        }
        const account = getDb().session;
        if (!account) return;
        const requested = params.get("next");
        const safeNext = requested?.startsWith("/") && !requested.startsWith("//") && !requested.includes("\\") && !requested.startsWith("/login") ? requested : null;
        const worker = getDb().workers.find((item) => item.id === account.userId);
        const needsOnboarding = account.role === "worker" && (!worker || worker.verification === "not_submitted" || worker.services.length === 0);
        navigate(
          partner
            ? "/partner/hub"
            : needsOnboarding
            ? "/join"
            : safeNext && account.role === role
              ? safeNext
              : account.role === "worker"
                ? "/work"
                : account.role === "admin"
                  ? "/admin"
                  : "/jobs",
          { replace: true },
        );
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Could not complete Google sign-in.");
      } finally {
        setBusy(false);
      }
    })();
  }, [isOauthReturn, session, role, params, navigate]);

  function selectRole(nextRole: "customer" | "worker") {
    const next = new URLSearchParams(params);
    next.set("as", nextRole);
    setParams(next);
    setError("");
    setNotice("");
  }

  function clearRoleSelection() {
    const next = new URLSearchParams(params);
    next.delete("as");
    next.delete("next");
    setParams(next);
    setError("");
    setNotice("");
  }

  if (!hasExplicitRole && !team) {
    return <RoleSelectionScreen onSelect={selectRole} />;
  }

  async function continueWithGoogle() {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const client = requireSupabase();
      const redirect = new URL(`${window.location.origin}/login`);
      redirect.searchParams.set("as", role);
      redirect.searchParams.set("oauth", "1");
      if (role === "worker") {
        redirect.searchParams.set("next", nextParam || "/join");
        const ref = normalizeWorkerReferralCode(referralCode) || getPendingWorkerReferral(params);
        if (ref) {
          savePendingWorkerReferral(ref);
          redirect.searchParams.set("ref", ref);
        }
      }
      else if (nextParam) redirect.searchParams.set("next", nextParam);
      const { error: oauthError } = await client.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: redirect.toString(),
          queryParams: { prompt: "select_account" },
        },
      });
      if (oauthError) throw oauthError;
    } catch (reason) {
      setError(reason instanceof Shown ? reason.message : authMessage(reason, mode));
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(""); setNotice("");
    // Checked here first, so a mistake costs no request: the server checks the same things again.
    const wait = mode === "login" ? loginWait() : 0;
    if (wait) { setError(`Too many attempts. Try again in ${waitText(wait)}.`); return; }
    const address = normalizeEmail(email);
    if (mode !== "reset" && !isEmail(address)) { setError("Enter a valid email address, like ama@example.com."); return; }
    if (mode === "signup" || mode === "reset") {
      const problem = passwordProblem(password, mode === "signup" ? address : "");
      if (problem) { setError(problem); return; }
    }
    const fullName = cleanName(name);
    const mobile = normalizePhone(phone);
    if (mode === "signup" && (fullName.length < 2 || !AREAS.includes(area) || !/^0[235]\d{8}$/.test(mobile))) { setError("Add your name, area and a valid Ghana mobile number."); return; }
    setBusy(true);
    try {
      // People take a moment to fill this in; a script that doesn't is held back until they would have.
      const early = MIN_FILL_MS[mode] - (Date.now() - shownAt.current);
      if (early > 0) await pause(early);
      // The honeypot was filled in: a bot. Answer as if all went well and send nothing.
      if (company) {
        if (mode === "signup") { setNotice("Check your email to confirm your account, then return here to log in."); setMode("login"); setPassword(""); }
        else if (mode === "forgot") setNotice(FORGOT_NOTICE);
        else setError("Invalid email or password.");
        return;
      }
      const client = requireSupabase();
      if (mode === "forgot") {
        const result = await client.auth.resetPasswordForEmail(address, { redirectTo: `${window.location.origin}/login?reset=1` });
        if (result.error) throw result.error;
        setNotice(FORGOT_NOTICE); return;
      }
      if (mode === "reset") {
        const result = await client.auth.updateUser({ password });
        if (result.error) throw result.error;
      } else if (mode === "signup") {
        if (!team) {
          const check = await checkLiveSignup({ email: address, phone: mobile });
          if (!check.ok) throw new Shown(check.message || "An account with these details already exists. Log in instead.");
        }
        const workerRef = role === "worker" ? normalizeWorkerReferralCode(referralCode) : "";
        if (workerRef) savePendingWorkerReferral(workerRef);
        const result = await client.auth.signUp({
          email: address, password, options: {
            emailRedirectTo: `${window.location.origin}/login?as=${role}${role === "worker" ? `&next=/join${workerRef ? `&ref=${encodeURIComponent(workerRef)}` : ""}` : partner ? "&next=/partner/hub" : ""}`,
            data: { name: fullName, phone: mobile, area, role, ...(workerRef ? { referralCode: workerRef } : {}) },
          }
        });
        // During the waitlist the database refuses sign-ups it wasn't told to expect.
        if (result.error) {
          if (team && /database error saving new user|private preview/i.test(result.error.message)) throw new Shown(PRIVATE_PREVIEW_MESSAGE);
          if (!team && /database error saving new user/i.test(result.error.message)) throw new Shown("An account with this email or phone number already exists. Log in instead.");
          throw result.error;
        }
        if (!team && result.data.user && Array.isArray(result.data.user.identities) && result.data.user.identities.length === 0) {
          throw new Shown("This email address is already registered. Log in instead.");
        }
        // The same words whether or not the address already has an account, so nobody can find out which.
        if (!result.data.session) { setNotice("Check your email to confirm your account, then return here to log in."); setMode("login"); setPassword(""); return; }
      } else {
        const result = await client.auth.signInWithPassword({ email: address, password });
        if (result.error) {
          const wrong = result.error.code === "invalid_credentials" || /invalid login credentials/i.test(result.error.message);
          const next = wrong ? recordLoginFailure() : 0;
          throw next ? new Shown(`Invalid email or password. Too many attempts: try again in ${waitText(next)}.`) : result.error;
        }
        clearLoginFailures();
      }
      await refreshSession();
      const account = getDb().session;
      if (!account) throw new Shown("Your account could not be loaded. Please try again.");
      // Signed in, but not part of the preview: back out, with the waitlist to join instead.
      if (account.access === false) { setPlatformNotice(PRIVATE_PREVIEW_MESSAGE); await signOut(); return; }
      const requested = params.get("next");
      const safeNext = requested?.startsWith("/") && !requested.startsWith("//") && !requested.includes("\\") && !requested.startsWith("/login") ? requested : null;
      const worker = getDb().workers.find((item) => item.id === account.userId);
      navigate(partner ? "/partner/hub" : account.role === "worker" && worker?.verification === "not_submitted" ? "/join" :
        safeNext && account.role === role ? safeNext : account.role === "worker" ? "/work" : account.role === "admin" ? "/admin" : "/jobs", { replace: true });
    } catch (reason) { setError(reason instanceof Shown ? reason.message : authMessage(reason, mode)); }
    finally { setBusy(false); }
  }

  // A new professional: Google or email, then the Persona ID check. Neither route skips the check.
  const workerSignup = !team && role === "worker" && mode === "signup";

  return <div className="mx-auto max-w-lg px-4 py-10 sm:py-16">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
      <Link to="/" className="font-bold text-brand">← Back to Siesie</Link>
      {(!team || mode === "signup") && <button type="button" onClick={clearRoleSelection} className="text-xs font-bold text-ink-soft hover:text-brand">
        Change account type
      </button>}
    </div>
    <Tile className="overflow-hidden p-0">
      <KenteBand className="h-5 w-full" />
      <div className="p-6 sm:p-8">
        {!partner && (!team || mode === "signup") && <div className="mb-5 grid grid-cols-2 gap-1.5 rounded-xl bg-grout p-1" role="group" aria-label="Account type">
          <button
            type="button"
            onClick={() => selectRole("customer")}
            aria-pressed={role === "customer"}
            className={cn(
              "press inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors",
              role === "customer" ? "bg-tile text-brand shadow-[var(--shadow-flush)]" : "text-ink-soft hover:text-ink",
            )}
          >
            <UserIcon className="size-3.5" aria-hidden />
            Customer
          </button>
          <button
            type="button"
            onClick={() => selectRole("worker")}
            aria-pressed={role === "worker"}
            className={cn(
              "press inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors",
              role === "worker" ? "bg-tile text-brand shadow-[var(--shadow-flush)]" : "text-ink-soft hover:text-ink",
            )}
          >
            <BriefcaseIcon className="size-3.5" aria-hidden />
            Professional
          </button>
        </div>}

        <p className="eyebrow text-brand">{partner ? "Partner Managers" : team ? "Siesie team" : role === "worker" ? "Professional portal" : "Customer account"}</p>
        <h1 className="display mt-1 text-3xl">
          {partner && mode === "login" ? "Open your partner page" : partner && mode === "signup" ? "Create your partner account" : team && mode === "login" ? "Team sign-in" : team && mode === "signup" ? "Create your team account" : mode === "signup"
            ? role === "worker" ? "Create pro account" : "Create your account"
            : mode === "forgot"
              ? "Reset your password"
              : mode === "reset"
                ? "Choose a new password"
                : role === "worker" ? "Professional login" : "Customer login"}
        </h1>
        <p className="mt-1.5 text-sm text-ink-soft">{partner && (mode === "login" || mode === "signup")
          ? "Use the email address you applied with."
          : team
          ? mode === "signup" ? "Use your invited team email." : "Sign in with your Siesie team account."
          : workerSignup
            ? "Create your account with Google or email, then verify your ID."
            : role === "worker" ? "Manage your requests, quotes and payouts." : "Book verified pros and track your jobs."}</p>

        {(mode === "login" || mode === "signup") && (
          <div className="mt-6">

            <button
              type="button"
              disabled={busy}
              onClick={continueWithGoogle}
              className="press flex min-h-12 w-full items-center justify-center gap-3 rounded-[var(--radius-button)] border border-grout-deep bg-tile px-4 py-3 text-sm font-extrabold text-ink shadow-[var(--shadow-flush)] transition-colors hover:border-brand hover:bg-brand-wash/25 disabled:opacity-60"
            >
              <GoogleMark />
              <span>
                {mode === "signup" ? "Sign up with Google" : "Continue with Google"}
              </span>
            </button>

          </div>
        )}
        <>
            {(mode === "login" || mode === "signup") && (
              <div className="my-5 flex items-center gap-3 text-xs font-bold uppercase tracking-wider text-ink-faint">
                <span className="h-px flex-1 bg-grout" />
                <span>or with email</span>
                <span className="h-px flex-1 bg-grout" />
              </div>
            )}
            <form onSubmit={submit} className="mt-4 flex flex-col gap-5">
              {mode !== "reset" && <Field label="Email address">{(p) => <input {...p} className="field" type="email" autoComplete="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>}
              {mode !== "forgot" && <Field label="Password" hint={mode !== "login" ? PASSWORD_RULES : undefined}>{(p) => <input {...p} className="field" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={mode === "login" ? 1 : 10} maxLength={mode === "login" ? undefined : 72} required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>}
              {mode === "signup" && <>
                <Field label="Your name">{(p) => <input {...p} className="field" autoComplete="name" minLength={2} maxLength={100} required value={name} onChange={(e) => setName(e.target.value)} />}</Field>
                <Field label="Phone number">{(p) => <input {...p} className="field" type="tel" autoComplete="tel" placeholder="024 412 3456" required value={phone} onChange={(e) => setPhone(e.target.value)} />}</Field>
                <Field
                  label="Your area"
                  hint={
                    <button
                      type="button"
                      disabled={geoStatus === "locating"}
                      onClick={async () => {
                        const loc = await detectLocation();
                        if (loc) setArea(loc.area);
                      }}
                      className="inline-flex items-center gap-1 font-bold text-brand hover:underline"
                    >
                      <CrosshairIcon className="size-3" aria-hidden />
                      {geoStatus === "locating" ? "Locating…" : "Use current location"}
                    </button>
                  }
                >{(p) => <select {...p} className="field" required value={area} onChange={(e) => setArea(e.target.value)}><option value="">Choose an area</option>{AREAS.map((item) => <option key={item}>{item}</option>)}</select>}</Field>
                {role === "worker" && (
                  <Field label="Invite code" optional hint={isPartnerCode(normalizeWorkerReferralCode(referralCode)) ? "From a Siesie Partner Manager. Joining is free: nobody should ask you for money." : "From another Siesie worker or a Partner Manager."}>
                    {(p) => (
                      <input
                        {...p}
                        className="field figure uppercase"
                        maxLength={20}
                        placeholder="PRO-XXXXXX"
                        value={referralCode}
                        onChange={(e) => setReferralCode(e.target.value.toUpperCase())}
                      />
                    )}
                  </Field>
                )}
              </>}
              {/* Hidden from people and screen readers (the hidden attribute, no styling); simple bots fill it in. */}
              <input type="text" name="company" tabIndex={-1} autoComplete="off" aria-hidden="true" hidden value={company} onChange={(e) => setCompany(e.target.value)} />
              {error && <p role="alert" className="rounded-xl bg-kiln-wash p-3 text-sm text-kiln-deep">{error}</p>}
              {notice && <p role="status" className="rounded-xl bg-brand-wash p-3 text-sm text-brand">{notice}</p>}
              <Button type="submit" size="lg" busy={busy}>{mode === "signup" ? "Create account" : mode === "forgot" ? "Send reset link" : mode === "reset" ? "Save password" : "Log in"}</Button>
            </form>
        </>

        <div className="mt-5 flex flex-col items-start gap-3 text-sm font-bold text-brand">
          <button onClick={() => { setMode(mode === "signup" ? "login" : "signup"); setError(""); setNotice(""); }}>{mode === "signup" ? "Already have an account? Log in" : team ? "Invited to the team? Create your account" : "New to Siesie? Create an account"}</button>
          {mode === "login" && <button onClick={() => { setMode("forgot"); setError(""); setNotice(""); }}>Forgot your password?</button>}
          {team ? <Link to="/#join">Not on the team? Join the waitlist</Link>
            : <Link to={role === "worker" ? "/login?as=customer" : "/login?as=worker&next=/join"}>{role === "worker" ? "Looking to hire? Customer accounts" : "Offering a service? Professional accounts"}</Link>}
        </div>
        <p className="mt-6 border-t border-grout pt-4 text-center text-xs text-ink-faint">
          By continuing, you agree to our{" "}
          <Link to="/terms" className="font-bold text-brand hover:underline">
            Terms of Service
          </Link>{" "}
          and{" "}
          <Link to="/privacy" className="font-bold text-brand hover:underline">
            Privacy Policy
          </Link>.
        </p>
      </div>
    </Tile>
  </div>;
}
