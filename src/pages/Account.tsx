import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { CalendarCheckIcon, CameraIcon, CaretRightIcon, ChatCircleIcon, CheckCircleIcon, SignOutIcon, UserCircleIcon } from "@phosphor-icons/react";
import { AREAS, BRAND } from "../config";
import { findCustomer, liveAccountEmail, refreshSession, signOut, updateAccount, useDb, useSessionState } from "../data/store";
import { LIVE_BACKEND } from "../data/runtime";
import { Avatar, Button, EmptyState, Field, LinkButton, PageHeader, Tile } from "../components/ui";
import { ThemeToggle } from "../components/ThemeSwitcher";
import { CareScheduleSection, HomeTodoSection, TierCard, TrustedProsSection } from "../components/HomeCare";
import { useToast } from "../components/Toast";
import { squareAvatar } from "../lib/avatarImage";
import { date, phone as formatPhone } from "../lib/format";
import { useTitle } from "../lib/hooks";
import { AVATAR_MAX_BYTES, AVATAR_TYPES, validateAccount, type AccountErrors } from "../lib/validation";
import type { Customer } from "../data/types";

/**
 * The Account tab. Customers manage their photo, details and sign-in here. Pros and
 * admins already have a profile screen in their own workspace, so they go there.
 */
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
      <PageHeader title="Your account" lead="Your photo, details and bookings, in one place." />
      <EmptyState
        icon={<UserCircleIcon size={32} weight="duotone" />}
        title="Log in to see your account"
        body="Once you're signed in, you can add a photo, keep your phone number and neighbourhood up to date, and find every booking."
        action={<LinkButton to={`/login?as=customer&next=${encodeURIComponent("/account")}`}>Log in or sign up</LinkButton>}
      />
      <p className="mt-4 text-center text-sm text-ink-soft">
        A service pro? <Link to="/login?as=worker" className="font-bold text-brand underline-offset-4 hover:underline">Sign in to your workspace</Link>
      </p>
    </div>
  );
}

type Details = { name: string; phone: string; email: string; area: string };
const detailsOf = (c: Customer, email: string): Details => ({ name: c.name, phone: formatPhone(c.phone), email, area: AREAS.includes(c.area) ? c.area : "" });
const same = (a: Details, b: Details) => a.name.trim() === b.name.trim() && a.phone.replace(/\D/g, "") === b.phone.replace(/\D/g, "") && a.email.trim().toLowerCase() === b.email.trim().toLowerCase() && a.area === b.area;

function CustomerAccount({ customer }: { customer: Customer }) {
  const toast = useToast();
  // Live accounts keep their email with Supabase Auth; the prototype keeps it on the profile.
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

  // A newer copy of the profile (another tab, a refresh) replaces an untouched form.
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
      toast(emailPending ? `Saved. Check ${form.email.trim()} for a link to confirm your new email.` : "Your details are saved.");
    } catch (error) {
      setStatus("idle");
      setFormError(error instanceof Error ? error.message : "Your details couldn't be saved. Please try again.");
    }
  }

  return (
    <div className="app-page max-w-2xl">
      <PageHeader title="Your account" lead="Your pros, your home to-do list, reminders and your details." />

      <ProfilePhoto customer={customer} />
      <HomeSections />

      <Tile as="section" aria-labelledby="details-title" className="mt-4 p-5 sm:p-6">
        <h2 id="details-title" className="display-narrow text-lg text-ink sm:text-xl">Your details</h2>
        <p className="mt-1 text-sm text-ink-soft">Pros you book see your first name, and your phone number once a booking is paid.</p>
        <form onSubmit={save} noValidate className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field id="account-name" label="Full name" error={errors.name} className="sm:col-span-2">
            {(p) => <input {...p} className="field" autoComplete="name" maxLength={100} value={form.name} onChange={(e) => set("name")(e.target.value)} />}
          </Field>
          <Field id="account-phone" label="Phone number" hint="A Ghana mobile number." error={errors.phone}>
            {(p) => <input {...p} className="field figure" type="tel" inputMode="tel" autoComplete="tel" placeholder="024 123 4567" value={form.phone} onChange={(e) => set("phone")(e.target.value)} />}
          </Field>
          <Field
            id="account-email"
            label="Email"
            optional={!LIVE_BACKEND}
            hint={email.pending ? `Waiting for you to confirm ${email.pending}.` : LIVE_BACKEND ? "You log in with this address." : "For booking updates."}
            error={errors.email}
          >
            {(p) => <input {...p} className="field" type="email" inputMode="email" autoComplete="email" disabled={email.loading} placeholder={email.loading ? "Loading…" : "ama@example.com"} value={form.email} onChange={(e) => set("email")(e.target.value)} />}
          </Field>
          <Field id="account-area" label="Neighbourhood" hint="We show the pros who cover your area first." error={errors.area} className="sm:col-span-2">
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
            <span role="status" className="inline-flex items-center gap-1.5 text-sm font-bold text-ink-mid">
              {status === "saved" && <><CheckCircleIcon size={18} weight="fill" className="text-icon" />Saved</>}
              {status === "idle" && !dirty && <span className="font-semibold text-ink-faint">All changes saved</span>}
            </span>
          </div>
        </form>
      </Tile>

      <Tile as="section" aria-label="More" className="mt-4 overflow-hidden">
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

/** Coming back to Siesie: recognition, the pros you trust, your to-do list and reminders. /account#home-care and friends scroll to their section. */
function HomeSections() {
  const { hash } = useLocation();
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash]);
  return (
    <div className="mt-4 grid gap-4">
      <TierCard />
      <TrustedProsSection />
      <HomeTodoSection />
      <CareScheduleSection />
    </div>
  );
}

/** The avatar saves as soon as it's chosen; the details form below has its own Save. */
function ProfilePhoto({ customer }: { customer: Customer }) {
  const toast = useToast();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [error, setError] = useState("");
  const shown = preview ?? customer.avatar;

  // Only the photo is sent, so a half-typed form below never sneaks in with it.
  const persist = (avatar: string | null) => updateAccount(customer.id, { avatar });

  async function choose(file: File | undefined) {
    setError("");
    if (input.current) input.current.value = "";
    if (!file) return;
    if (!(AVATAR_TYPES as readonly string[]).includes(file.type)) { setError("Choose a JPG, PNG or WebP photo."); return; }
    if (file.size > AVATAR_MAX_BYTES) { setError(`That photo is ${(file.size / 1024 / 1024).toFixed(1)} MB. Choose one under 5 MB.`); return; }
    let next: string;
    try { next = await squareAvatar(file); }
    catch { setError("That photo couldn't be opened. Try another JPG or PNG."); return; }
    setPreview(next);
    setBusy("upload");
    try {
      await persist(next);
      toast("Your photo is saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your photo couldn't be saved. Please try again.");
    } finally {
      setPreview(null);
      setBusy(null);
    }
  }

  async function remove() {
    setError("");
    setBusy("remove");
    try {
      await persist(null);
      toast("Photo removed.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your photo couldn't be removed. Please try again.");
    } finally { setBusy(null); }
  }

  return (
    <Tile as="section" aria-labelledby="photo-title" className="p-5 sm:p-6">
      <h2 id="photo-title" className="sr-only">Profile photo</h2>
      <div className="flex items-center gap-4 sm:gap-5">
        <label htmlFor={inputId} className="account-avatar" aria-label={shown ? "Change your profile photo" : "Add a profile photo"}>
          <Avatar name={customer.name} id={customer.id} src={shown} size="2xl" className={busy ? "opacity-60" : undefined} />
          <span className="account-avatar-badge"><CameraIcon size={16} weight="bold" /></span>
          <input
            ref={input}
            id={inputId}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            disabled={!!busy}
            aria-describedby={`${inputId}-hint${error ? ` ${inputId}-error` : ""}`}
            onChange={(e) => void choose(e.target.files?.[0])}
          />
        </label>
        <div className="min-w-0">
          <p className="display-narrow truncate text-xl text-ink">{customer.name}</p>
          <p className="mt-0.5 truncate text-sm text-ink-soft">{customer.area || "Neighbourhood not set"}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" busy={busy === "upload"} disabled={!!busy} onClick={() => input.current?.click()}>
              {busy === "upload" ? "Saving…" : shown ? "Change photo" : "Add photo"}
            </Button>
            {customer.avatar && !preview && (
              <Button size="sm" variant="ghost" busy={busy === "remove"} disabled={!!busy} onClick={() => void remove()}>Remove</Button>
            )}
          </div>
        </div>
      </div>
      <p id={`${inputId}-hint`} className="mt-4 text-sm text-ink-soft">JPG, PNG or WebP, up to 5 MB. Only you and the Siesie team can see it; everyone else sees your initials.</p>
      {error && <p id={`${inputId}-error`} role="alert" className="animate-rise mt-2 text-sm font-bold text-kiln-deep">{error}</p>}
    </Tile>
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
