import { useState, type ReactNode } from "react";
import { CrosshairIcon } from "@phosphor-icons/react";
import type { Worker } from "../data/types";
import { AREAS, BANKS, MOMO_NETWORKS, SERVICE_IDS, SERVICES, WEEKDAYS } from "../config";
import { type WorkerProfileInput } from "../data/store";
import { areaCoords, areasWithinRadius, coarsenCoords, DEFAULT_SERVICE_RADIUS_KM, detectLocation, SERVICE_RADIUS_OPTIONS, useGeoState } from "../lib/geo";
import { normalizePhone, type ProfileFields, validateWorkerProfile } from "../lib/validation";
import { Button, ChoiceChip, Field, Tile } from "./ui";

const empty: ProfileFields = {
  name: "", phone: "", services: [], baseArea: "", areas: [],
  serviceRadiusKm: DEFAULT_SERVICE_RADIUS_KM,
  bio: "", yearsExperience: 0,
  pricing: { mode: "quote", from: 100, to: 500, unit: "per job" },
  availability: { days: [1, 2, 3, 4, 5], note: "", online: true, locationSharing: true },
  payout: { type: "momo", network: "mtn", number: "", name: "" },
};

/**
 * The professional's profile, in Settings. Signing up is a different thing, one question at a
 * time: see pages/worker/WorkerOnboarding.tsx.
 *
 * `before` is shown as the form's first section (the profile photo, which saves on its own).
 */
export function WorkerProfileForm({
  worker,
  onSave,
  before,
}: {
  worker: Worker;
  onSave: (value: WorkerProfileInput) => unknown | Promise<unknown>;
  before?: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [value, setValue] = useState<ProfileFields>(() => ({
    ...empty,
    ...worker,
    serviceRadiusKm: worker.serviceRadiusKm ?? DEFAULT_SERVICE_RADIUS_KM,
  }));
  const { status: geoStatus, error: geoError } = useGeoState();
  const [error, setError] = useState<string | null>(null);
  function update<K extends keyof ProfileFields>(key: K, next: ProfileFields[K]) { setValue((v) => ({ ...v, [key]: next })); }
  const toggle = <T,>(items: T[], item: T) => items.includes(item) ? items.filter((i) => i !== item) : [...items, item];
  const payout = value.payout;
  const radius = value.serviceRadiusKm ?? DEFAULT_SERVICE_RADIUS_KM;

  async function useLocation() {
    const loc = await detectLocation();
    if (!loc) return;
    const center = coarsenCoords({ lat: loc.lat, lng: loc.lng });
    const nearby = areasWithinRadius(center, Math.min(radius, 10));
    setValue((v) => ({
      ...v,
      baseArea: loc.area,
      serviceCenter: center,
      areas: Array.from(new Set([...v.areas, loc.area, ...nearby])),
    }));
  }

  const nameField = <Field label="Full name">{(p) => <input {...p} className="field" autoComplete="name" value={value.name} readOnly onChange={(e) => update("name", e.target.value)} />}</Field>;
  const phoneField = <Field label="Phone number">{(p) => <input {...p} className="field figure" autoComplete="tel" inputMode="tel" value={value.phone} readOnly onChange={(e) => update("phone", e.target.value)} />}</Field>;
  const servicesField = <fieldset><legend className="mb-2 font-bold">Services you offer</legend><div className="flex flex-wrap gap-2">{SERVICE_IDS.map((s) => <ChoiceChip key={s} checked={value.services.includes(s)} onChange={() => update("services", toggle(value.services, s))}>{SERVICES[s].label}</ChoiceChip>)}</div></fieldset>;
  const bioField = <Field label="About your work" hint="Summarize your skills and experience.">{(p) => <textarea {...p} className="field" maxLength={1200} value={value.bio} onChange={(e) => update("bio", e.target.value)} />}</Field>;
  const yearsField = <Field label="Years of experience">{(p) => <input {...p} type="number" min="0" max="60" className="field figure" value={value.yearsExperience} readOnly onChange={(e) => update("yearsExperience", Number(e.target.value))} />}</Field>;
  const baseAreaField = <Field label="Base area">{(p) => <select {...p} className="field" value={value.baseArea} onChange={(e) => {
    const baseArea = e.target.value;
    const center = areaCoords(baseArea);
    setValue((v) => ({
      ...v,
      baseArea,
      serviceCenter: center ? coarsenCoords(center) : v.serviceCenter,
      areas: baseArea && !v.areas.includes(baseArea) ? [...v.areas, baseArea] : v.areas,
    }));
  }}><option value="">Choose your base</option>{AREAS.map((a) => <option key={a}>{a}</option>)}</select>}</Field>;
  const radiusField = <Field label="Operating radius (km)" hint="Your discovery range on the map.">{(p) => (
    <select {...p} className="field figure" value={radius} onChange={(e) => update("serviceRadiusKm", Number(e.target.value))}>
      {SERVICE_RADIUS_OPTIONS.map((km) => <option key={km} value={km}>Within {km} km</option>)}
    </select>
  )}</Field>;
  const modeField = <Field label="Pricing approach">{(p) => <select {...p} className="field" value={value.pricing.mode} onChange={(e) => update("pricing", { ...value.pricing, mode: e.target.value as "fixed" | "quote" })}><option value="quote">Quote for each job</option><option value="fixed">Fixed rate</option></select>}</Field>;
  const fromField = <Field label="Starting price (GH₵)">{(p) => <input {...p} type="number" min="0.01" step="0.01" className="field figure" value={value.pricing.from} onChange={(e) => update("pricing", { ...value.pricing, from: Number(e.target.value) })} />}</Field>;
  const toField = <Field label="Upper price (GH₵)">{(p) => <input {...p} type="number" min="0.01" step="0.01" className="field figure" value={value.pricing.to} onChange={(e) => update("pricing", { ...value.pricing, to: Number(e.target.value) })} />}</Field>;
  const payoutFields = <>
    <Field label="Payout method">{(p) => <select {...p} className="field" value={payout.type} onChange={(e) => update("payout", e.target.value === "momo" ? { type: "momo", network: "mtn", number: "", name: payout.name } : { type: "bank", bank: BANKS[0], number: "", name: payout.name })}><option value="momo">Mobile money</option><option value="bank">Bank account</option></select>}</Field>
    {payout.type === "momo" ? <Field label="Network">{(p) => <select {...p} className="field" value={payout.network} onChange={(e) => update("payout", { ...payout, network: e.target.value as typeof payout.network })}>{Object.entries(MOMO_NETWORKS).map(([id, n]) => <option key={id} value={id}>{n.label}</option>)}</select>}</Field> : <Field label="Bank">{(p) => <select {...p} className="field" value={payout.bank} onChange={(e) => update("payout", { ...payout, bank: e.target.value })}>{BANKS.map((b) => <option key={b}>{b}</option>)}</select>}</Field>}
    <Field label={payout.type === "momo" ? "Payout phone number" : "Bank account number"}>{(p) => <input {...p} className="field figure" inputMode="numeric" value={payout.number} onChange={(e) => update("payout", { ...payout, number: e.target.value.replace(/[^\d+]/g, "") })} />}</Field>
    <Field label="Account holder name">{(p) => <input {...p} className="field" value={payout.name} onChange={(e) => update("payout", { ...payout, name: e.target.value })} />}</Field>
  </>;

  return <form className="flex flex-col gap-6" noValidate onSubmit={async (e) => {
    e.preventDefault();
    if (saving) return;
    const normalizedPhone = normalizePhone(value.phone);
    const normalizedPayout = value.payout.type === "momo"
      ? { ...value.payout, number: normalizePhone(value.payout.number) }
      : value.payout;
    const nextValue: ProfileFields = { ...value, phone: normalizedPhone, payout: normalizedPayout };
    const problem = validateWorkerProfile(nextValue);
    setError(problem);
    if (!problem) {
      setSaving(true);
      try { await onSave(nextValue); }
      catch (error) { setError(error instanceof Error ? error.message : "Your profile could not be saved."); }
      finally { setSaving(false); }
    }
  }}>
    {before}
    <Tile className="p-5 sm:p-7">
      <h2 className="text-xl font-bold">Your work</h2>
      <div className="mt-5 grid gap-5 sm:grid-cols-2">{nameField}{phoneField}</div>
      <div className="mt-5">{servicesField}</div>
      <div className="mt-5 grid gap-5 sm:grid-cols-[1fr_10rem]">{bioField}{yearsField}</div>
    </Tile>
    <Tile className="p-5 sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold">Where and when</h2>
        <button
          type="button"
          disabled={geoStatus === "locating"}
          onClick={useLocation}
          className="press inline-flex min-h-10 items-center gap-1.5 rounded-full border border-brand-edge bg-brand-wash px-3.5 text-xs font-bold text-brand hover:bg-brand-edge/60"
        >
          <CrosshairIcon className="size-3.5" aria-hidden />
          {geoStatus === "locating" ? "Detecting location…" : value.serviceCenter ? `GPS set (${value.baseArea || "Active"})` : "Use current location"}
        </button>
      </div>
      {geoError && <p role="status" className="mt-3 rounded-xl bg-kiln-wash px-3.5 py-2.5 text-xs font-bold text-kiln-deep">{geoError}</p>}
      <div className="mt-5 grid gap-5 sm:grid-cols-2">{baseAreaField}{radiusField}</div>
      <fieldset className="mt-5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <legend className="font-bold">Areas you cover</legend>
          {value.baseArea && (
            <button
              type="button"
              onClick={() => {
                const center = value.serviceCenter ?? areaCoords(value.baseArea);
                if (!center) return;
                const nearby = areasWithinRadius(center, value.serviceRadiusKm ?? DEFAULT_SERVICE_RADIUS_KM);
                setValue((v) => ({ ...v, areas: Array.from(new Set([...v.areas, v.baseArea, ...nearby])) }));
              }}
              className="text-xs font-bold text-brand hover:underline"
            >
              + Add areas within {value.serviceRadiusKm ?? DEFAULT_SERVICE_RADIUS_KM} km
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">{AREAS.map((a) => <ChoiceChip key={a} checked={value.areas.includes(a)} onChange={() => update("areas", toggle(value.areas, a))}>{a}</ChoiceChip>)}</div>
      </fieldset>
      <fieldset className="mt-5"><legend className="mb-2 font-bold">Working days</legend><div className="flex flex-wrap gap-2">{WEEKDAYS.map((day, i) => <ChoiceChip key={day} checked={value.availability.days.includes(i)} onChange={() => update("availability", { ...value.availability, days: toggle(value.availability.days, i) })}>{day}</ChoiceChip>)}</div></fieldset>
      <div className="mt-5 flex flex-wrap gap-3">
        <ChoiceChip
          checked={value.availability.online !== false}
          onChange={(checked) => update("availability", { ...value.availability, online: checked })}
        >
          Available for immediate map discovery
        </ChoiceChip>
        <ChoiceChip
          checked={value.availability.locationSharing !== false}
          onChange={(checked) => update("availability", { ...value.availability, locationSharing: checked })}
        >
          Share service location on live map
        </ChoiceChip>
      </div>
      <Field label="Availability note" optional className="mt-5">{(p) => <input {...p} className="field" maxLength={200} placeholder="For example, mornings only on Saturdays" value={value.availability.note} onChange={(e) => update("availability", { ...value.availability, note: e.target.value })} />}</Field>
    </Tile>
    <Tile className="p-5 sm:p-7">
      <h2 className="text-xl font-bold">Pricing</h2><p className="mt-1 text-sm text-ink-soft">Your starting price guide.</p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        {modeField}
        <Field label="Pricing unit">{(p) => <input {...p} className="field" value={value.pricing.unit} maxLength={30} onChange={(e) => update("pricing", { ...value.pricing, unit: e.target.value })} />}</Field>
        {fromField}
        {toField}
      </div>
    </Tile>
    <Tile className="p-5 sm:p-7">
      <h2 className="text-xl font-bold">Where you get paid</h2>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">{payoutFields}</div>
      <p className="mt-3 text-xs text-ink-soft">Applies to future payouts.</p>
    </Tile>
    {error && <p role="alert" className="rounded bg-kiln-wash p-4 font-bold text-kiln-deep">{error}</p>}
    <Button type="submit" size="lg" busy={saving} className="self-start">Save profile</Button>
  </form>;
}
