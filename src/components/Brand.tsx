import { useId } from "react";
import { Link } from "react-router";
import { BRAND } from "../config";
import { cn } from "../lib/cn";

/**
 * The Siesie symbol rendered inline with `fill="currentColor"` so it always shares
 * the exact same ink color as the "SIESIE" wordmark — solid dark in light mode and
 * automatically inverted in dark mode (`data-mode="dark"`, `prefers-color-scheme: dark`,
 * and `onBrand` dark surfaces) without any external SVG caching or CSS mask quirks.
 */
export function BrandMark({ className, onBrand }: { className?: string; onBrand?: boolean }) {
  const maskId = useId();
  return (
    <svg
      viewBox="130 32 300 480"
      fill="currentColor"
      aria-hidden="true"
      className={cn("brand-mark", onBrand && "brand-mark-light", className)}
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="130" y="32" width="300" height="480">
          <rect x="130" y="32" width="300" height="480" fill="white" />
          <path d="M249 135H319V196H249Z" fill="black" />
          <ellipse cx="284" cy="374" rx="43" ry="36.5" fill="black" />
        </mask>
      </defs>
      <g mask={`url(#${maskId})`}>
        <ellipse cx="285" cy="75" rx="43" ry="36" />
        <path
          fillRule="evenodd"
          d="M284 113C366 113 422 185 422 274S365 421 284 421S136 355 136 274S202 113 284 113ZM284 153C223 153 176 206 176 274S222 382 284 382S382 338 382 274S342 153 284 153Z"
        />
        <path d="M154 110H416L285 271Z" />
        <path d="M285 271L416 432H328V504H242V432H154Z" />
      </g>
    </svg>
  );
}

export function Brand({ to = "/", onBrand, suffix }: { to?: string; onBrand?: boolean; suffix?: string }) {
  return (
    <Link to={to} aria-label={`${BRAND.name}${suffix ? ` ${suffix}` : ""} home`} className={cn("brand-lockup", onBrand && "brand-lockup-light")}>
      <span className="brand-signature" aria-hidden="true">
        <BrandMark onBrand={onBrand} />
        <span className="brand-wordmark">{BRAND.name}</span>
      </span>
      {suffix && <span className={cn("brand-suffix", onBrand && "brand-suffix-light")}>{suffix}</span>}
    </Link>
  );
}
