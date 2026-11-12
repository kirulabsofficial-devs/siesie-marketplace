import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ArrowLeft, ArrowRight, BriefcaseBusiness, LocateFixed, ShieldCheck, UserRound } from "lucide-react";
import { AREAS, BRAND } from "../config";
import { requireSupabase } from "../data/supabase";
import { getDb, refreshSession } from "../data/store";
import { Button, Field, Tile } from "../components/ui";
import { KenteBand } from "../components/Kente";
import { detectLocation, useGeoState } from "../lib/geo";
import { useTitle } from "../lib/hooks";
import { cn } from "../lib/cn";

export function RoleSelectionScreen({ onSelect }: { onSelect: (role: "customer" | "worker") => void }) {
  useTitle(`Sign in · ${BRAND.name}`);
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-14">
      <Link to="/" className="press -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-sm font-bold text-ink-soft hover:bg-grout hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden />
        Back to {BRAND.name}
      </Link>

      <Tile as="div" className="mt-4 overflow-hidden p-0">
        <KenteBand className="h-6 w-full" />
        <div className="p-6 sm:p-8">
          <p className="eyebrow text-cobalt">Welcome to {BRAND.name}</p>
          <h1 className="display mt-2 text-[1.875rem] sm:text-[2.25rem]">How would you like to sign in?</h1>
          <p className="mt-2 text-ink-soft">
            Choose your account type to continue to the customer or professional sign-in screen.
          </p>

          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => onSelect("customer")}
              className="card-press group flex flex-col justify-between rounded-[var(--radius-card)] border border-grout-deep bg-white p-5 text-left transition-colors hover:border-cobalt-bright hover:bg-cobalt-wash/35 sm:p-6"
            >
              <div>
                <span className="grid size-12 place-items-center rounded-2xl bg-cobalt-wash text-cobalt transition-colors group-hover:bg-cobalt-bright group-hover:text-white">
                  <UserRound className="size-6" aria-hidden />
                </span>
                <p className="eyebrow mt-4 text-ink-faint">For homeowners &amp; renters</p>
                <h2 className="display-narrow mt-1 text-xl text-ink">Customer</h2>
                <p className="mt-2 text-sm leading-relaxed text-ink-soft">
                  Find and book verified tilers, cleaners and handymen, compare quotes and manage your home jobs.
                </p>
              </div>
              <span className="mt-6 inline-flex items-center gap-2 text-sm font-extrabold text-cobalt">
                Continue as customer
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-1" aria-hidden />
              </span>
            </button>

            <button
              type="button"
              onClick={() => onSelect("worker")}
              className="card-press group flex flex-col justify-between rounded-[var(--radius-card)] border border-grout-deep bg-white p-5 text-left transition-colors hover:border-cobalt-bright hover:bg-cobalt-wash/35 sm:p-6"
            >
              <div>
                <span className="grid size-12 place-items-center rounded-2xl bg-cobalt-wash text-cobalt transition-colors group-hover:bg-cobalt-bright group-hover:text-white">
                  <BriefcaseBusiness className="size-6" aria-hidden />
                </span>
                <p className="eyebrow mt-4 text-ink-faint">For service providers</p>
                <h2 className="display-narrow mt-1 text-xl text-ink">Professional</h2>
                <p className="mt-2 text-sm leading-relaxed text-ink-soft">
                  Receive nearby job requests, send quotes to customers, manage bookings and track your payouts.
                </p>
              </div>
              <span className="mt-6 inline-flex items-center gap-2 text-sm font-extrabold text-cobalt">
                Continue as professional
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-1" aria-hidden />
              </span>
            </button>
          </div>

          <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-grout pt-5 text-xs text-ink-soft">
            <span className="inline-flex items-center gap-2">
              <ShieldCheck className="size-4 shrink-0 text-celadon" aria-hidden />
              Verified professionals and protected bookings across Ghana.
            </span>
            <Link to="/join" className="font-bold text-cobalt underline underline-offset-4">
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

  const hasExplicitRole = asParam === "worker" || asParam === "customer" || Boolean(nextParam) || isReset;
  const role: "customer" | "worker" =
    asParam === "worker" || nextParam?.startsWith("/work") || nextParam === "/join" ? "worker" : "customer";

  const [mode, setMode] = useState<"login" | "signup" | "forgot" | "reset">(isReset ? "reset" : "login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const { location: geoLocation, status: geoStatus } = useGeoState();
  const [area, setArea] = useState(() => geoLocation?.area ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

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

  if (!hasExplicitRole) {
    return <RoleSelectionScreen onSelect={selectRole} />;
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const client = requireSupabase();
      if (mode === "forgot") {
        const result = await client.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/login?reset=1` });
        if (result.error) throw result.error;
        setNotice("If an account exists for this email, a password reset link is on its way."); return;
      }
      if (mode === "reset") {
        const result = await client.auth.updateUser({ password });
        if (result.error) throw result.error;
      } else if (mode === "signup") {
        if (name.trim().length < 2 || !area || !/^0[235]\d{8}$/.test(phone.replace(/\D/g, ""))) throw new Error("Add your name, area and a valid Ghana mobile number.");
        const result = await client.auth.signUp({ email: email.trim(), password, options: {
          emailRedirectTo: `${window.location.origin}/login?as=${role}${role === "worker" ? "&next=/join" : ""}`,
          data: { name: name.trim(), phone: phone.replace(/\D/g, ""), area, role },
        } });
        if (result.error) throw result.error;
        if (!result.data.session) { setNotice("Check your email to confirm your account, then return here to log in."); setMode("login"); setPassword(""); return; }
      } else {
        const result = await client.auth.signInWithPassword({ email: email.trim(), password });
        if (result.error) throw result.error;
      }
      await refreshSession();
      const account = getDb().session;
      if (!account) throw new Error("Your account could not be loaded. Please try again.");
      const requested = params.get("next");
      const safeNext = requested?.startsWith("/") && !requested.startsWith("//") && !requested.includes("\\") && !requested.startsWith("/login") ? requested : null;
      const worker = getDb().workers.find((item) => item.id === account.userId);
      navigate(account.role === "worker" && worker?.verification === "not_submitted" ? "/join" :
        safeNext && account.role === role ? safeNext : account.role === "worker" ? "/work" : account.role === "admin" ? "/admin" : "/jobs", { replace: true });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to sign in. Please try again."); }
    finally { setBusy(false); }
  }
  return <div className="mx-auto max-w-lg px-4 py-10 sm:py-16">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
      <Link to="/" className="font-bold text-cobalt">← Back to Siesie</Link>
      <button type="button" onClick={clearRoleSelection} className="text-xs font-bold text-ink-soft hover:text-cobalt">
        Change account type
      </button>
    </div>
    <Tile className="overflow-hidden p-0">
      <KenteBand className="h-5 w-full" />
      <div className="p-6 sm:p-8">
        <div className="mb-5 grid grid-cols-2 gap-1.5 rounded-xl bg-grout p-1" role="group" aria-label="Account type">
          <button
            type="button"
            onClick={() => selectRole("customer")}
            aria-pressed={role === "customer"}
            className={cn(
              "press inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors",
              role === "customer" ? "bg-white text-cobalt shadow-[var(--shadow-flush)]" : "text-ink-soft hover:text-ink",
            )}
          >
            <UserRound className="size-3.5" aria-hidden />
            Customer
          </button>
          <button
            type="button"
            onClick={() => selectRole("worker")}
            aria-pressed={role === "worker"}
            className={cn(
              "press inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors",
              role === "worker" ? "bg-white text-cobalt shadow-[var(--shadow-flush)]" : "text-ink-soft hover:text-ink",
            )}
          >
            <BriefcaseBusiness className="size-3.5" aria-hidden />
            Professional
          </button>
        </div>

        <p className="eyebrow text-cobalt">{role === "worker" ? "Professional portal" : "Customer account"}</p>
        <h1 className="display mt-1 text-3xl">
          {mode === "signup"
            ? role === "worker" ? "Create pro account" : "Create your account"
            : mode === "forgot"
              ? "Reset your password"
              : mode === "reset"
                ? "Choose a new password"
                : role === "worker" ? "Professional login" : "Customer login"}
        </h1>
        <p className="mt-2 text-ink-soft">{role === "worker" ? "Connect with customers, send quotes and manage your work." : "Book trusted professionals and keep track of your jobs."}</p>
        <form onSubmit={submit} className="mt-6 flex flex-col gap-5">
          {mode !== "reset" && <Field label="Email address">{(p) => <input {...p} className="field" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>}
          {mode !== "forgot" && <Field label="Password" hint={mode !== "login" ? "Use at least 10 characters." : undefined}>{(p) => <input {...p} className="field" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={mode === "login" ? 1 : 10} required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>}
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
                  className="inline-flex items-center gap-1 font-bold text-cobalt hover:underline"
                >
                  <LocateFixed className="size-3" aria-hidden />
                  {geoStatus === "locating" ? "Locating…" : "Use current location"}
                </button>
              }
            >{(p) => <select {...p} className="field" required value={area} onChange={(e) => setArea(e.target.value)}><option value="">Choose an area</option>{AREAS.map((item) => <option key={item}>{item}</option>)}</select>}</Field>
          </>}
          {error && <p role="alert" className="rounded-xl bg-kiln-wash p-3 text-sm text-kiln-deep">{error}</p>}
          {notice && <p role="status" className="rounded-xl bg-cobalt-wash p-3 text-sm text-cobalt">{notice}</p>}
          <Button type="submit" size="lg" busy={busy}>{mode === "signup" ? "Create account" : mode === "forgot" ? "Send reset link" : mode === "reset" ? "Save password" : "Log in"}</Button>
        </form>
        <div className="mt-5 flex flex-col items-start gap-3 text-sm font-bold text-cobalt">
          <button onClick={() => { setMode(mode === "signup" ? "login" : "signup"); setError(""); setNotice(""); }}>{mode === "signup" ? "Already have an account? Log in" : "New to Siesie? Create an account"}</button>
          {mode === "login" && <button onClick={() => { setMode("forgot"); setError(""); setNotice(""); }}>Forgot your password?</button>}
          <Link to={role === "worker" ? "/login?as=customer" : "/login?as=worker&next=/join"}>{role === "worker" ? "Looking to hire? Customer accounts" : "Offering a service? Professional accounts"}</Link>
        </div>
        <p className="mt-6 border-t border-grout pt-4 text-center text-xs text-ink-faint">
          By continuing, you agree to our{" "}
          <Link to="/terms" className="font-bold text-cobalt hover:underline">
            Terms of Service
          </Link>{" "}
          and{" "}
          <Link to="/privacy" className="font-bold text-cobalt hover:underline">
            Privacy Policy
          </Link>.
        </p>
      </div>
    </Tile>
  </div>;
}
