import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { CalendarCheckIcon, CaretRightIcon, ChatCircleIcon, CheckCircleIcon, SignOutIcon, UserCircleIcon } from "@phosphor-icons/react";
import { AREAS, BRAND } from "../config";
import { findCustomer, liveAccountEmail, refreshSession, signOut, updateAccount, useDb, useSessionState } from "../data/store";
import { LIVE_BACKEND } from "../data/runtime";
import { Button, EmptyState, Field, LinkButton, PageHeader, Tile } from "../components/ui";
import { ThemeToggle } from "../components/ThemeSwitcher";
import { CareScheduleSection, FoldingSection, HomeTodoSection, PropertyMaintenancePassport, ShareProAndReferralCard, TierCard, TrustedProsSection } from "../components/HomeCare";
import { useToast } from "../components/Toast";
import { ProfilePhoto } from "../components/ProfilePhoto";
import { date, phone as formatPhone } from "../lib/format";
import { useTitle } from "../lib/hooks";
import { validateAccount, type AccountErrors } from "../lib/validation";
import type { Customer } from "../data/types";

export function Account() {
  useTitle(`Your account · ${BRAND.name}`);
  const session = useDb((d) => d.session);
  const customer = useDb((d) => (d.session?.role === "customer" ? findCustomer(d, d.session.userId) : undefined));
  const { ready, error } = useSessionState();

  if (!ready) return <h1 className="session-loading" role="status">Opening your account…</h1>;
  if (error && !session) return <div className="session-loading" role="alert">{error}<button className="message-link" onClick={() => void refreshSession()}>Try again</button></div>;
  if (session?.role === "worker") return <Navigate to="/work/profile" replace />;
  if (session?.role === "admin") return <Navigate to="/admin" replace />;
  if (!session) return <SignedOut />;
  if (!customer) return <h1 className="session-loading" role="status">Loading your details…</h1>;
  return <CustomerAccount customer={customer} />;
}

function SignedOut() {
  return (
    <div className="app-page max-w-2xl">
      <PageHeader title="Your account" />
      <EmptyState
        icon={<UserCircleIcon size={32} weight="duotone" />}
        title="Log in to see your account"
        body="Manage your details and bookings."
        action={<LinkButton to={`/login?as=customer&next=${encodeURIComponent("/account")}`}>Log in or sign up</LinkButton>}
      />
      <p className="mt-4 text-center text-sm text-ink-soft">
        Are you a worker? <Link to="/login?as=worker" className="font-bold text-brand underline-offset-4 hover:underline">Sign in to your workspace</Link>
      </p>
    </div>
  );
}

type Details = { name: string; phone: string; email: string; area: string };
const detailsOf = (c: Customer, email: string): Details => ({ name: c.name, phone: formatPhone(c.phone), email, area: AREAS.includes(c.area) ? c.area : "" });
const same = (a: Details, b: Details) => a.name.trim() === b.name.trim() && a.phone.replace(/\D/g, "") === b.phone.replace(/\D/g, "") && a.email.trim().toLowerCase() === b.email.trim().toLowerCase() && a.area === b.area;

function CustomerAccount({ customer }: { customer: Customer }) {
  const toast = useToast();
  const [email, setEmail] = useState<{ value: string; pending: string | null; loading: boolean }>({ value: customer.email ?? "", pending: null, loading: LIVE_BACKEND });
  const saved = detailsOf(customer, email.value);
  const [form, setForm] = useState<Details>(saved);
  const [errors, setErrors] = useState<AccountErrors>({});
  const [formError, setFormError] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const dirty = !same(form, saved);

  useEffect(() => {
    if (!LIVE_BACKEND) return;
    let alive = true;
    liveAccountEmail()
      .then((e) => { if (alive) { setEmail({ value: e.email, pending: e.pending, loading: false }); setForm((f) => (f.email ? f : { ...f, email: e.email })); } })
      .catch(() => { if (alive) setEmail((e) => ({ ...e, loading: false })); });
    return () => { alive = false; };
  }, []);

  const savedKey = JSON.stringify(saved);
  const lastSaved = useRef(savedKey);
  useEffect(() => {
    if (lastSaved.current === savedKey) return;
    setForm((f) => (same(f, JSON.parse(lastSaved.current) as Details) ? saved : f));
    lastSaved.current = savedKey;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  useEffect(() => {
    if (status !== "saved") return;
    const t = setTimeout(() => setStatus("idle"), 4000);
    return () => clearTimeout(t);
  }, [status]);

  const set = (key: keyof Details) => (value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    setFormError("");
    if (status === "saved") setStatus("idle");
  };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (status === "saving") return;
    const found = validateAccount(form, { emailRequired: LIVE_BACKEND });
    setErrors(found);
    const firstInvalid = (Object.keys(found) as (keyof Details)[])[0];
    if (firstInvalid) {
      document.getElementById(`account-${firstInvalid}`)?.focus();
      return;
    }
    setStatus("saving");
    setFormError("");
    try {
      const { emailPending } = await updateAccount(customer.id, form);
      if (emailPending) setEmail((e) => ({ ...e, pending: form.email.trim() }));
      setStatus("saved");
      toast(emailPending ? `Saved. Check ${form.email.trim()} for a confirmation link.` : "Saved.");
    } catch (error) {
      setStatus("idle");
      setFormError(error instanceof Error ? error.message : "Couldn't save changes.");
    }
  }

  return (
    <div className="app-page max-w-2xl overflow-x-hidden">
      <PageHeader title="Your account" />

      <ProfilePhoto
        person={customer}
        subtitle={customer.area || "Neighbourhood not set"}
        save={(avatar) => updateAccount(customer.id, { avatar })}
      />

      <HomeSections />

      <div className="mt-3">
        <FoldingSection
          id="details"
          titleId="details-title"
          icon={<UserCircleIcon size={22} className="text-icon" aria-hidden />}
          title="Personal details"
          summary={customer.area || customer.phone}
        >
          <form onSubmit={save} noValidate className="grid gap-4 sm:grid-cols-2">
            <Field id="account-name" label="Full name" error={errors.name} className="sm:col-span-2">
              {(p) => <input {...p} className="field" autoComplete="name" maxLength={100} value={form.name} onChange={(e) => set("name")(e.target.value)} />}
            </Field>
            <Field id="account-phone" label="Phone number" error={errors.phone}>
              {(p) => <input {...p} className="field figure" type="tel" inputMode="tel" autoComplete="tel" placeholder="024 123 4567" value={form.phone} onChange={(e) => set("phone")(e.target.value)} />}
            </Field>
            <Field
              id="account-email"
              label="Email"
              optional={!LIVE_BACKEND}
              hint={email.pending ? `Confirm ${email.pending}` : undefined}
              error={errors.email}
            >
              {(p) => <input {...p} className="field" type="email" inputMode="email" autoComplete="email" disabled={email.loading} placeholder={email.loading ? "Loading…" : "ama@example.com"} value={form.email} onChange={(e) => set("email")(e.target.value)} />}
            </Field>
            <Field id="account-area" label="Neighbourhood" error={errors.area} className="sm:col-span-2">
              {(p) => (
                <select {...p} className="field" value={form.area} onChange={(e) => set("area")(e.target.value)}>
                  <option value="" disabled>Choose your neighbourhood</option>
                  {AREAS.map((a) => <option key={a} value={a}>{a}</option>)}
                </select>
              )}
            </Field>
            {formError && <p role="alert" className="animate-rise rounded-[var(--radius-tile)] border border-kiln/30 bg-kiln-wash px-4 py-3 text-sm font-bold text-kiln-deep sm:col-span-2">{formError}</p>}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:col-span-2">
              <Button type="submit" busy={status === "saving"} disabled={!dirty && status !== "saving"}>
                {status === "saving" ? "Saving…" : "Save changes"}
              </Button>
              {status === "saved" && (
                <span role="status" className="inline-flex items-center gap-1.5 text-sm font-bold text-ink-mid">
                  <CheckCircleIcon size={18} weight="fill" className="text-icon" />Saved
                </span>
              )}
            </div>
          </form>
        </FoldingSection>
      </div>

      <Tile as="section" aria-label="More" className="mt-3 overflow-hidden">
        <ul className="divide-y divide-line">
          <li>
            <Link to="/jobs" className="account-row">
              <CalendarCheckIcon size={22} className="text-icon" />
              <span className="flex-1">My bookings</span>
              <CaretRightIcon size={18} className="text-nav-idle" />
            </Link>
          </li>
          <li>
            <Link to="/messages" className="account-row">
              <ChatCircleIcon size={22} className="text-icon" />
              <span className="flex-1">Messages</span>
              <CaretRightIcon size={18} className="text-nav-idle" />
            </Link>
          </li>
          <li className="account-row">
            <span className="flex-1">Appearance</span>
            <ThemeToggle />
          </li>
        </ul>
      </Tile>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-soft">Member since {date(customer.joinedAt, true)}</p>
        <SignOutButton />
      </div>
    </div>
  );
}

function HomeSections() {
  const { hash } = useLocation();
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash]);
  return (
    <div className="mt-4 flex min-w-0 flex-col gap-3">
      <TierCard />
      <ShareProAndReferralCard />
      <TrustedProsSection />
      <HomeTodoSection />
      <CareScheduleSection />
      <PropertyMaintenancePassport />
    </div>
  );
}

function SignOutButton() {
  const { pending } = useSessionState();
  return (
    <Button variant="danger" busy={pending} onClick={() => void signOut()}>
      {!pending && <SignOutIcon size={18} />}
      Log out
    </Button>
  );
}
