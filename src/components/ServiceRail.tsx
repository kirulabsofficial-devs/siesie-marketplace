import { useEffect, useRef } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import type { ServiceId } from "../data/types";
import { cn } from "../lib/cn";

/**
 * Siesie's 3D service icons. Transparent PNGs exported at 160px from the 512px masters
 * in design-system/siesie/service-icons, so they stay sharp at 52px on 3x screens
 * while the full set weighs about 600 KB instead of 3.7 MB.
 */
export const SERVICE_ICON_SRC: Record<ServiceId, string> = {
  tiling: "/icons/services/tiling.png",
  cleaning: "/icons/services/cleaning.png",
  maintenance: "/icons/services/home-maintenance.png",
  plumbing: "/icons/services/plumbing.png",
  electrical: "/icons/services/electrical-services.png",
  painting: "/icons/services/painting.png",
  carpentry: "/icons/services/carpentry.png",
  air_conditioning: "/icons/services/air-conditioning.png",
  appliance_repair: "/icons/services/appliance-repair.png",
  gardening: "/icons/services/gardening-and-landscaping.png",
  moving: "/icons/services/moving-and-relocation.png",
  pest_control: "/icons/services/pest-control.png",
  security: "/icons/services/security-systems.png",
  welding: "/icons/services/welding-and-metalwork.png",
  interior_design: "/icons/services/interior-decoration.png",
  roofing: "/icons/services/roofing.png",
  handyman: "/icons/services/furniture-assembly-and-installation.png",
  laundry: "/icons/services/laundry-and-ironing.png",
  beauty: "/icons/services/beauty-and-grooming.png",
  photography: "/icons/services/photography-and-videography.png",
};

/**
 * A service's 3D icon. Decorative: the service name always sits beside it.
 * `fill` makes it fill its container edge to edge (the container sets the size);
 * otherwise it renders at `size` pixels.
 */
export function ServiceIcon({ service, size = 18, fill, className, eager }: { service: ServiceId; size?: number; fill?: boolean; className?: string; eager?: boolean }) {
  return (
    <img
      src={SERVICE_ICON_SRC[service]}
      width={fill ? 160 : size}
      height={fill ? 160 : size}
      alt=""
      aria-hidden
      draggable={false}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      className={cn("service-icon object-contain", fill && "h-full w-full", className)}
      style={fill ? undefined : { width: size, height: size }}
    />
  );
}

/** Four services in a small grid, standing in for "All services". */
export function ServiceMosaic({ size = 44, className }: { size?: number; className?: string }) {
  const cell = Math.round(size / 2);
  return (
    <span className={cn("service-mosaic", className)} style={{ width: size, height: size }} aria-hidden>
      {(["cleaning", "tiling", "plumbing", "electrical"] as const).map((s) => <ServiceIcon key={s} service={s} size={cell} />)}
    </span>
  );
}

/** The rail on the discovery page: every service, by the people who do it. */
const RAIL: { label: string; service?: ServiceId }[] = [
  { label: "All services" },
  { label: "Cleaners", service: "cleaning" },
  { label: "Tilers", service: "tiling" },
  { label: "Plumbers", service: "plumbing" },
  { label: "Electricians", service: "electrical" },
  { label: "Handymen", service: "maintenance" },
  { label: "Carpenters", service: "carpentry" },
  { label: "Painters", service: "painting" },
  { label: "AC technicians", service: "air_conditioning" },
  { label: "Appliance repair", service: "appliance_repair" },
  { label: "Gardeners", service: "gardening" },
  { label: "Movers", service: "moving" },
  { label: "Pest control", service: "pest_control" },
  { label: "Security systems", service: "security" },
  { label: "Welders", service: "welding" },
  { label: "Decorators", service: "interior_design" },
  { label: "Roofers", service: "roofing" },
  { label: "Furniture assembly", service: "handyman" },
  { label: "Laundry", service: "laundry" },
  { label: "Beauty", service: "beauty" },
  { label: "Photographers", service: "photography" },
];

/**
 * A shared, keyboard-accessible service selector. Every item opens a real filtered search.
 * `matched` lights up the service a typed search was read as, when none was picked.
 */
export function ServiceRail({ showAll = true, matched }: { showAll?: boolean; matched?: ServiceId | null }) {
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const rail = useRef<HTMLElement>(null);
  const service = params.get("service") || matched || undefined;
  useEffect(() => {
    const selected = rail.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (selected && rail.current) rail.current.scrollLeft = Math.max(0, selected.offsetLeft - rail.current.offsetLeft - (rail.current.clientWidth - selected.clientWidth) / 2);
  }, [service]);
  return (
    <nav ref={rail} className="service-rail" aria-label="Browse services">
      {RAIL.filter((c) => showAll || c.service).map(({ label, service: value }, i) => {
        const selected = pathname === "/search" && service === value;
        const next = new URLSearchParams(params);
        if (value) next.set("service", value); else next.delete("service");
        next.delete("q");
        return (
          <Link key={label} to={`/search${next.size ? `?${next}` : ""}`} aria-current={selected ? "page" : undefined} className="service-rail-link group">
            <span className="service-rail-icon">
              {value ? <ServiceIcon service={value} fill eager={i < 6} /> : <ServiceMosaic size={48} />}
            </span>
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
