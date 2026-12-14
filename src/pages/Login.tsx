import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ArrowLeftIcon, BriefcaseIcon, ChatTextIcon, CrosshairIcon, ShieldCheckIcon, UserIcon, WarningCircleIcon } from "@phosphor-icons/react";
import type { Role } from "../data/types";
import { AREAS, BRAND, DEMO_OTP } from "../config";
import { registerCustomer, signInWithCode, useSessionState } from "../data/store";
import { Avatar, Button, Field, LinkButton, Tile } from "../components/ui";
import { detectLocation, useGeoState } from "../lib/geo";
import { normalizePhone } from "../lib/validation";
import { isValidGhanaMobile } from "../payments/paystack";
import { phone as fmtPhone } from "../lib/format";
import { useTitle } from "../lib/hooks";
import { cn } from "../lib/cn";
import { KenteBand } from "../components/Kente";
import { LIVE_BACKEND, STATIC_PROTOTYPE } from "../data/runtime";
import { LiveLogin, RoleSelectionScreen } from "./LiveLogin";
import { getPendingWorkerReferral } from "../lib/workerReferrals";

const HOME: Record<Role, string> = { customer: "/jobs", worker: "/work", admin: "/admin" };

type Step = "phone" | "code" | "new";

const STEPS: Array<{ id: Step; label: string }> = [
  { id: "phone", label: "Number" },
  { id: "code", label: "Code" },
  { id: "new", label: "Details" },
];

const DEMO_ACCOUNTS = [
  { role: "Customer", roleId: "customer" as const, name: "Ama Owusu", phone: "0244123456" },
  { role: "Worker", roleId: "worker" as const, name: "Kwame Asante", phone: "0245550101" },
  { role: "Admin", roleId: "admin" as const, name: "Adjoa Sarpong", phone: "0302000000" },
];

export function Login() {
  return LIVE_BACKEND ? <LiveLogin /> : <DemoLogin />;
}

function DemoLogin() {
  useTitle(`Log in · ${BRAND.name}`);
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { pending } = useSessionState();
  const requestedNext = params.get("next");
  const next = requestedNext?.startsWith("/") && !requestedNext.startsWith("//") && !requestedNext.includes("\\") ? requestedNext : null;
  const as = params.get("as") as Role | null;

  const hasExplicitRole = Boolean(as) || Boolean(next);
  const selectedRole: "customer" | "worker" =
    as === "worker" || next?.startsWith("/work") || next === "/join" ? "worker" : "customer";

  const [step, setStep] = useState<Step>("phone");
  const [number, setNumber] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const { location: geoLocation, status: geoStatus } = useGeoState();
  const [area, setArea] = useState(() => geoLocation?.area ?? "");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getPendingWorkerReferral(params);
  }, [params]);

  function selectRole(nextRole: "customer" | "worker") {
    const updated = new URLSearchParams(params);
    updated.set("as", nextRole);
    setParams(updated);
    setStep("phone");
    setError(null);
  }

  function clearRoleSelection() {
    const updated = new URLSearchParams(params);
    updated.delete("as");
    updated.delete("next");
    setParams(updated);
    setStep("phone");
    setError(null);
  }

  if (!hasExplicitRole) {
    return <RoleSelectionScreen onSelect={selectRole} />;
  }

  function sendCode(e: React.FormEvent) {
    e.preventDefault();
    const digits = normalizePhone(number);
    if (!isValidGhanaMobile(digits) && !/^0\d{9}$/.test(digits)) {
      setError("Enter a 10-digit phone number, like 024 412 3456.");
      return;
    }
    setError(null);
    setStep("code");
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (code.replace(/\D/g, "") !== DEMO_OTP) {
      setError("That code doesn’t match. Use the demo code 123456.");
      return;
    }
    setError(null);
    try {
      const account = await signInWithCode(number, code);
      if (!account) { setStep("new"); return; }
      const target = next && (account.role === as || !as) ? next : HOME[account.role];
      navigate(target, { replace: true });
    } catch (e) { setError((e as Error).message); }
  }

  async function createAccount(e: React.FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2 || !area) {
      setError("Add your name and area.");
      return;
    }
    try {
      await registerCustomer({ name: name.trim(), phone: normalizePhone(number), area });
      navigate(next && as !== "worker" ? next : "/search", { replace: true });
    } catch (e) { setError((e as Error).message); }
  }

  // "new" only ever follows a successful code check, so it counts as step 3.
  const stepIndex = STEPS.findIndex((s) => s.id === step);
  const sortedAccounts = [...DEMO_ACCOUNTS].sort((a, b) => (a.roleId === selectedRole ? -1 : b.roleId === selectedRole ? 1 : 0));

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-14">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/" className="press -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-sm font-bold text-ink-soft hover:bg-grout hover:text-ink">
          <ArrowLeftIcon className="size-4" aria-hidden />
          Back to {BRAND.name}
        </Link>
        <button
          type="button"
          onClick={clearRoleSelection}
          className="press rounded-full px-3 py-2 text-xs font-bold text-ink-soft hover:bg-grout hover:text-brand"
        >
          Change account type
        </button>
      </div>

      <div className="mt-4 grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] md:items-start">
        {/* Woven header on the card. overflow-hidden clips the band to the
            card's radius so it sits flush in the corners. */}
        <Tile as="div" className="min-w-0 overflow-hidden p-0">
          <KenteBand className="h-6 w-full" />
          <div className="p-6 sm:p-8">
          <div className="mb-6 grid grid-cols-2 gap-1.5 rounded-xl bg-grout p-1" role="group" aria-label="Account type">
            <button
              type="button"
              onClick={() => selectRole("customer")}
              aria-pressed={selectedRole === "customer"}
              className={cn(
                "press inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors",
                selectedRole === "customer" ? "bg-tile text-brand shadow-[var(--shadow-flush)]" : "text-ink-soft hover:text-ink",
              )}
            >
              <UserIcon className="size-3.5" aria-hidden />
              Customer
            </button>
            <button
              type="button"
              onClick={() => selectRole("worker")}
              aria-pressed={selectedRole === "worker"}
              className={cn(
                "press inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors",
                selectedRole === "worker" ? "bg-tile text-brand shadow-[var(--shadow-flush)]" : "text-ink-soft hover:text-ink",
              )}
            >
              <BriefcaseIcon className="size-3.5" aria-hidden />
              Professional
            </button>
          </div>

          {/* Progress. Three short steps stated up front beats a form that
              keeps producing one more screen. */}
          <ol className="mb-7 flex flex-wrap items-center gap-2" aria-label="Sign-in progress">
            {STEPS.map((s, i) => {
              const done = i < stepIndex;
              const current = i === stepIndex;
              return (
                <li key={s.id} className="flex flex-1 items-center gap-2">
                  <span
                    aria-current={current ? "step" : undefined}
                    className={cn(
                      "inline-flex items-center gap-1.5 text-xs font-bold transition-colors duration-[var(--dur-move)]",
                      current ? "text-brand" : done ? "text-ink-soft" : "text-ink-faint",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-6 place-items-center rounded-full text-[11px] transition-colors duration-[var(--dur-move)]",
                        current ? "bg-brand-fill text-white" : done ? "bg-brand-wash text-brand" : "bg-grout text-ink-faint",
                      )}
                    >
                      {i + 1}
                    </span>
                    {s.label}
                  </span>
                  {i < STEPS.length - 1 && (
                    <span aria-hidden className="h-0.5 flex-1 overflow-hidden rounded-full bg-grout">
                      <span
                        className={cn("block h-full rounded-full bg-brand-fill transition-transform duration-[var(--dur-sheet)] ease-[var(--ease-set)]", done ? "scale-x-100" : "scale-x-0")}
                        style={{ transformOrigin: "left center" }}
                      />
                    </span>
                  )}
                </li>
              );
            })}
          </ol>

          {/* Keyed on step so each screen animates in rather than snapping. */}
          <div key={step} className="animate-rise">
            {step === "phone" && (
              <form onSubmit={sendCode} className="flex flex-col gap-5" noValidate>
                <div>
                  <p className="eyebrow text-brand">{selectedRole === "worker" ? "Professional portal" : "Customer account"}</p>
                  <h1 className="display mt-1 text-[1.875rem]">Log in or sign up</h1>
                  <p className="mt-2 text-ink-soft">
                    {selectedRole === "worker"
                      ? "Sign in to your professional workspace with a sample account and the demo code 123456."
                      : "Explore with a sample account and the demo code 123456. No SMS is sent."}
                  </p>
                </div>
                <Field label="Phone number" error={error}>
                  {(p) => (
                    <input
                      {...p}
                      className="field figure text-lg"
                      inputMode="tel"
                      autoComplete="tel"
                      placeholder="024 412 3456"
                      value={number}
                      onChange={(e) => setNumber(e.target.value)}
                      autoFocus
                    />
                  )}
                </Field>
                <Button type="submit" size="lg" disabled={pending}>
                  Send code
                </Button>
                <p className="text-sm text-ink-soft">
                  {selectedRole === "worker" ? (
                    <>
                      New professional on {BRAND.name}?{" "}
                      <Link to="/join" className="font-bold text-brand underline underline-offset-4">
                        Complete your worker application
                      </Link>
                    </>
                  ) : (
                    <>
                      Tiler, cleaner or handyman?{" "}
                      <Link to="/join" className="font-bold text-brand underline underline-offset-4">
                        Register as a worker
                      </Link>
                    </>
                  )}
                </p>
              </form>
            )}

            {step === "code" && (
              <form onSubmit={verify} className="flex flex-col gap-5" noValidate>
                <div>
                  <ChatTextIcon size={32} weight="duotone" className="text-icon-soft" />
                  <h1 className="display mt-3 text-[1.875rem]">Enter the code</h1>
                  <p className="mt-2 text-ink-soft">
                    Demo sign-in for <span className="figure font-bold text-ink">{fmtPhone(number)}</span>.
                  </p>
                </div>
                <Field label="6-digit code" error={error} hint={`Test mode: the code is ${DEMO_OTP}.`}>
                  {(p) => (
                    <input
                      {...p}
                      className="field figure text-center text-2xl tracking-[0.4em]"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                      autoFocus
                    />
                  )}
                </Field>
                <Button type="submit" size="lg" disabled={pending}>
                  Continue
                </Button>
                <button
                  type="button"
                  className="press -ml-2 self-start rounded-full px-2 py-2.5 text-sm font-bold text-brand hover:bg-brand-wash"
                  onClick={() => {
                    setStep("phone");
                    setCode("");
                    setError(null);
                  }}
                >
                  Use a different number
                </button>
              </form>
            )}

            {step === "new" && selectedRole === "worker" && (
              <div className="flex flex-col gap-5">
                <div>
                  <p className="eyebrow text-brand">Professional portal</p>
                  <h1 className="display mt-1 text-[1.875rem]">Register as a pro</h1>
                  <p className="mt-2 text-ink-soft">
                    <span className="figure">{fmtPhone(number)}</span> isn't registered as a professional yet. Set up your services, areas and Ghana Card verification to start receiving requests.
                  </p>
                </div>
                <LinkButton to="/join" size="lg">
                  Continue to professional registration
                </LinkButton>
                <button
                  type="button"
                  onClick={() => selectRole("customer")}
                  className="press self-start text-sm font-bold text-brand underline underline-offset-4"
                >
                  Create a customer account instead
                </button>
              </div>
            )}

            {step === "new" && selectedRole !== "worker" && (
              <form onSubmit={createAccount} className="flex flex-col gap-5" noValidate>
                <div>
                  <h1 className="display text-[1.875rem]">Create your account</h1>
                  <p className="mt-2 text-ink-soft">
                    <span className="figure">{fmtPhone(number)}</span> is new to {BRAND.name}. Two details and you can book.
                  </p>
                </div>
                <Field label="Your name">
                  {(p) => <input {...p} className="field" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />}
                </Field>
                <Field
                  label="Your area"
                  hint={
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <span>Used to show workers who cover it.</span>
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
                    </span>
                  }
                >
                  {(p) => (
                    <select {...p} className="field" value={area} onChange={(e) => setArea(e.target.value)}>
                      <option value="">Choose an area</option>
                      {AREAS.map((a) => (
                        <option key={a}>{a}</option>
                      ))}
                    </select>
                  )}
                </Field>
                {error && (
                  <p role="alert" className="animate-rise inline-flex items-center gap-2 text-sm font-bold text-kiln-deep">
                    <WarningCircleIcon className="size-4 shrink-0" aria-hidden />
                    {error}
                  </p>
                )}
                <Button type="submit" size="lg" disabled={pending}>
                  Create account
                </Button>
              </form>
            )}
          </div>

            <p className="mt-7 inline-flex items-start gap-2 border-t border-grout pt-5 text-xs leading-relaxed text-ink-soft">
              <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-celadon" aria-hidden />
              {STATIC_PROTOTYPE ? "Use sample details. Demo accounts, bookings and messages are saved only in this browser; no real bookings or payments are made." : "Your number is only used to sign you in and to let a worker reach you about a job you booked."}
            </p>
            <p className="mt-4 text-center text-xs text-ink-faint">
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

        <aside className="min-w-0">
          <Tile className="p-5">
            <p className="eyebrow text-ink-faint">Prototype accounts</p>
            <p className="mt-1 text-xs text-ink-soft">
              Tap one to fill the number. The code is always <span className="figure font-bold text-ink">{DEMO_OTP}</span>.
            </p>
            <ul className="mt-4 flex flex-col gap-2">
              {sortedAccounts.map((a) => (
                <li key={a.phone}>
                  <button
                    type="button"
                    className={cn(
                      "press flex w-full items-center gap-3 rounded-[var(--radius-tile)] border p-3 text-left hover:border-brand-edge hover:bg-brand-wash",
                      a.roleId === selectedRole ? "border-brand-edge bg-brand-wash/50" : "border-line bg-tile-dim",
                    )}
                    onClick={() => {
                      setNumber(a.phone);
                      setStep("phone");
                      setCode("");
                      setError(null);
                    }}
                  >
                    <Avatar name={a.name} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-ink">{a.name}</span>
                      <span className="figure block text-xs text-ink-soft">{fmtPhone(a.phone)}</span>
                    </span>
                    <span className="eyebrow shrink-0 rounded-full bg-tile px-2 py-1 text-ink-soft">{a.role}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Tile>
        </aside>
      </div>
    </div>
  );
}
