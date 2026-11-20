import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ArrowLeftIcon, ArrowRightIcon, BriefcaseIcon, CrosshairIcon, ShieldCheckIcon, UserIcon } from "@phosphor-icons/react";
import { AREAS, BRAND } from "../config";
import { requireSupabase } from "../data/supabase";
import { getDb, refreshSession, signOut } from "../data/store";
import { PRIVATE_PREVIEW_MESSAGE, setPlatformNotice, useAppMode } from "../data/platform";
import { Button, Field, Tile } from "../components/ui";
import { KenteBand } from "../components/Kente";
import { detectLocation, useGeoState } from "../lib/geo";
import { useTitle } from "../lib/hooks";
import { cn } from "../lib/cn";
import {
  authMessage, cleanName, clearLoginFailures, isEmail, loginWait, MIN_FILL_MS, normalizeEmail, passwordProblem, PASSWORD_RULES, pause, recordLoginFailure, waitText,
} from "../lib/authSecurity";

const FORGOT_NOTICE = "If an account exists for this email, a password reset link is on its way.";
/** A message to show exactly as written, not replaced by a generic one. */
class Shown extends Error { }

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
          <p className="mt-2 text-ink-soft">
            Choose your account type to continue to the customer or professional sign-in screen.
          </p>

          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => onSelect("customer")}
              className="card-press group flex flex-col justify-between rounded-[var(--radius-card)] border border-grout-deep bg-tile p-5 text-left transition-colors hover:border-brand hover:bg-brand-wash/35 sm:p-6"
            >
              <div>
                <UserIcon size={32} weight="duotone" className="icon-duotone text-icon transition-colors group-hover:text-brand" />
                <p className="eyebrow mt-4 text-ink-faint">For homeowners &amp; renters</p>
                <h2 className="display-narrow mt-1 text-xl text-ink">Customer</h2>
                <p className="mt-2 text-sm leading-relaxed text-ink-soft">
                  Find and book verified tilers, cleaners and handymen, compare quotes and manage your home jobs.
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
                <p className="eyebrow mt-4 text-ink-faint">For service providers</p>
                <h2 className="display-narrow mt-1 text-xl text-ink">Professional</h2>
                <p className="mt-2 text-sm leading-relaxed text-ink-soft">
                  Receive nearby job requests, send quotes to customers, manage bookings and track your payouts.
                </p>
              </div>
              <span className="mt-6 inline-flex items-center gap-2 text-sm font-extrabold text-brand">
                Continue as professional
                <ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-1" aria-hidden />
              </span>
            </button>
          </div>

          <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-grout pt-5 text-xs text-ink-soft">
            <span className="inline-flex items-center gap-2">
              <ShieldCheckIcon className="size-4 shrink-0 text-celadon" aria-hidden />
              Verified professionals and protected bookings across Ghana.
            </span>
            <Link to="/join" className="font-bold text-brand underline underline-offset-4">
              New professional? Apply with Ghana Card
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
  const asParam = params.get("as");
  const nextParam = params.get("next");
  const isReset = params.get("reset") === "1";
  const isInvite = params.get("invite") === "1" || params.get("mode") === "signup";
  const emailParam = params.get("email") ?? "";
  // Waitlist mode: this is the team's way in. No account-type picker, no open sign-up.
  const team = useAppMode().mode === "waitlist";

  const hasExplicitRole = asParam === "worker" || asParam === "customer" || Boolean(nextParam) || isReset || isInvite;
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
  const { location: geoLocation, status: geoStatus } = useGeoState();
  const [area, setArea] = useState(() => geoLocation?.area ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // A honeypot: a field people never see, which simple bots fill in.
  const [company, setCompany] = useState("");
  // When this form appeared, to tell a person from a script that submits at once.
  const shownAt = useRef(Date.now());
  useEffect(() => { shownAt.current = Date.now(); }, [mode]);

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
    const mobile = phone.replace(/\D/g, "").replace(/^233/, "0");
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
        const result = await client.auth.signUp({
          email: address, password, options: {
            emailRedirectTo: `${window.location.origin}/login?as=${role}${role === "worker" ? "&next=/join" : ""}`,
            data: { name: fullName, phone: mobile, area, role },
          }
        });
        // During the waitlist the database refuses sign-ups it wasn't told to expect.
        if (result.error) throw team && /database error saving new user|private preview/i.test(result.error.message) ? new Shown(PRIVATE_PREVIEW_MESSAGE) : result.error;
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
      navigate(account.role === "worker" && worker?.verification === "not_submitted" ? "/join" :
        safeNext && account.role === role ? safeNext : account.role === "worker" ? "/work" : account.role === "admin" ? "/admin" : "/jobs", { replace: true });
    } catch (reason) { setError(reason instanceof Shown ? reason.message : authMessage(reason, mode)); }
    finally { setBusy(false); }
  }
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
        {(!team || mode === "signup") && <div className="mb-5 grid grid-cols-2 gap-1.5 rounded-xl bg-grout p-1" role="group" aria-label="Account type">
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

        <p className="eyebrow text-brand">{team ? "Siesie team" : role === "worker" ? "Professional portal" : "Customer account"}</p>
        <h1 className="display mt-1 text-3xl">
          {team && mode === "login" ? "Team sign-in" : team && mode === "signup" ? "Create your team account" : mode === "signup"
            ? role === "worker" ? "Create pro account" : "Create your account"
            : mode === "forgot"
              ? "Reset your password"
              : mode === "reset"
                ? "Choose a new password"
                : role === "worker" ? "Professional login" : "Customer login"}
        </h1>
        <p className="mt-2 text-ink-soft">{team
          ? mode === "signup" ? "For people a Siesie admin has invited. Use the email address the invitation went to." : "Siesie is in private preview. Sign in with the account you use on the Siesie team."
          : role === "worker" ? "Connect with customers, send quotes and manage your work." : "Book trusted professionals and keep track of your jobs."}</p>
        <form onSubmit={submit} className="mt-6 flex flex-col gap-5">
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
          </>}
          {/* Hidden from people and screen readers (the hidden attribute, no styling); simple bots fill it in. */}
          <input type="text" name="company" tabIndex={-1} autoComplete="off" aria-hidden="true" hidden value={company} onChange={(e) => setCompany(e.target.value)} />
          {error && <p role="alert" className="rounded-xl bg-kiln-wash p-3 text-sm text-kiln-deep">{error}</p>}
          {notice && <p role="status" className="rounded-xl bg-brand-wash p-3 text-sm text-brand">{notice}</p>}
          <Button type="submit" size="lg" busy={busy}>{mode === "signup" ? "Create account" : mode === "forgot" ? "Send reset link" : mode === "reset" ? "Save password" : "Log in"}</Button>
        </form>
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
