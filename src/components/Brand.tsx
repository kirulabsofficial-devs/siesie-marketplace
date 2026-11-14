import { Link } from "react-router";
import { BRAND } from "../config";
import { cn } from "../lib/cn";

/** The supplied symbol in kente colours, with a monochrome option for watermarks. */
export function BrandMark({ className, onBrand }: { className?: string; onBrand?: boolean }) {
  return (
    <span className={cn("brand-mark", onBrand && "brand-mark-light", className)} aria-hidden="true" />
  );
}

export function Brand({ to = "/", onBrand, suffix }: { to?: string; onBrand?: boolean; suffix?: string }) {
  return (
    <Link to={to} aria-label={`${BRAND.name}${suffix ? ` ${suffix}` : ""} home`} className={cn("brand-lockup", onBrand && "brand-lockup-light")}>
      <span className="brand-signature" aria-hidden="true">
        <BrandMark onBrand={onBrand} />
        <span className="brand-wordmark">{BRAND.name}</span>
      </span>
      {suffix && <span className={cn("rounded-full border px-2 py-0.5 text-xs font-bold", onBrand ? "border-white/40 text-white/85" : "border-grout-deep text-ink-soft")}>{suffix}</span>}
    </Link>
  );
}
