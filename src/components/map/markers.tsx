import type { CSSProperties } from "react";
import { StarIcon } from "@phosphor-icons/react";
import type { NearbyWorkerResult } from "../../data/store";
import type { ServiceId } from "../../data/types";
import { cn } from "../../lib/cn";
import { firstName } from "../../lib/format";
import { formatDistance, type GeoPoint } from "../../lib/geo";

/*
 * The things drawn on the map. Both map surfaces (Google Maps and the built-in vector
 * map) use these same components, so a professional looks and behaves the same on either
 * and the tests can find them the same way.
 */

/** A professional as shown on the map: the search result plus what the marker needs. */
export interface MapWorker extends NearbyWorkerResult {
  avatarUrl: string;
  profession: { serviceId: ServiceId; roleLabel: string; serviceLabel: string };
}

/** What a map surface lets the surrounding controls do. */
export interface MapSurfaceHandle {
  zoomBy(delta: number): void;
  /** Back to the search point, framed to the search radius. */
  recenter(): void;
  /** Bring a point (a selected professional) into view. */
  focus(point: GeoPoint): void;
}

export function WorkerMarker({ item, selected, highlighted = false, compact = false, glide = false, onSelect, style }: {
  item: MapWorker;
  selected: boolean;
  /** Pointed at from the list beside the map. */
  highlighted?: boolean;
  /** Zoomed far out: show the face only, and the name on hover or selection. */
  compact?: boolean;
  /** Ease between positions. For the built-in map, which places markers itself; Google moves them with the map. */
  glide?: boolean;
  onSelect: (item: MapWorker) => void;
  style?: CSSProperties;
}) {
  const showLabel = !compact || selected || highlighted;
  return (
    <button
      type="button"
      data-map-interactive="true"
      data-worker-marker={item.w.id}
      data-worker-distance-km={item.distanceKm}
      aria-label={`${item.w.name}, ${item.profession.roleLabel}, ${formatDistance(item.distanceKm)}`}
      aria-pressed={selected}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(item);
      }}
      style={style}
      className={cn(
        "group absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer duration-500 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
        glide ? "transition-all" : "transition-transform",
        selected ? "z-30 scale-110" : highlighted ? "z-30 scale-105" : "z-20 hover:z-30 hover:scale-105",
      )}
    >
      <span className="relative flex flex-col items-center">
        {/* Circular Worker Profile Picture */}
        <span
          className={cn(
            "relative flex size-13 items-center justify-center rounded-full bg-tile p-0.5 shadow-[0_8px_20px_-4px_rgba(20,46,67,0.45)] transition-transform sm:size-14",
            selected
              ? "ring-3 ring-brand"
              : highlighted
                ? "ring-3 ring-brand/70"
                : "ring-2 ring-white group-hover:ring-brand/80",
          )}
        >
          <img
            src={item.avatarUrl}
            alt={item.w.name}
            className="size-full rounded-full object-cover"
            loading="eager"
            decoding="async"
            draggable={false}
          />
          {/* Online & Location Sharing Live Indicator Dot */}
          <span
            title="Available now · Live location shared"
            className="absolute -right-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-full border-2 border-white bg-celadon-fill text-white shadow-xs"
          >
            <span className="size-1.5 rounded-full bg-tile" />
          </span>
        </span>

        {/* Pointer Triangle */}
        <span
          aria-hidden
          className={cn(
            "-mt-1 size-2.5 rotate-45 rounded-[2px] shadow-xs",
            selected ? "bg-brand-fill" : "bg-tile",
          )}
        />

        {/* Compact Name + Profession + Distance Pill */}
        <span
          className={cn(
            "mt-0.5 inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-extrabold shadow-sm transition-[color,background-color,opacity]",
            selected
              ? "bg-ink text-canvas"
              : "border border-line-strong/90 bg-tile/95 text-ink group-hover:bg-ink group-hover:text-canvas",
            !showLabel && "pointer-events-none absolute top-full opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
          )}
        >
          <span>{firstName(item.w.name)}</span>
          <span className="text-xs font-semibold opacity-80">· {item.profession.roleLabel}</span>
          <span className={cn("text-xs font-bold", selected ? "text-canvas/80" : "text-celadon-deep group-hover:text-canvas/80")}>
            · {item.distanceKm.toFixed(1)} km
          </span>
          {item.stats.rating !== null && (
            <span className="inline-flex items-center gap-0.5 text-xs">
              <StarIcon weight="fill" className="size-2.5" aria-hidden />
              {item.stats.rating.toFixed(1)}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

/** The point being searched around: the person's location, or a spot they pinned on the map. */
export function SearchPin({ label, glide = false, style }: { label: string; glide?: boolean; style?: CSSProperties }) {
  return (
    <div
      data-customer-pin="true"
      style={style}
      className={cn("pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2", glide && "transition-all duration-300")}
      aria-label={`Search point: ${label}`}
    >
      <span className="relative mx-auto flex size-10 items-center justify-center">
        <span className="absolute size-10 animate-ping rounded-full bg-brand-fill/25" />
        <span className="relative flex size-5 items-center justify-center rounded-full border-2 border-white bg-brand-fill shadow-md">
          <span className="size-2 rounded-full bg-tile" />
        </span>
      </span>
      <span className="mt-0.5 block whitespace-nowrap rounded-full bg-ink/90 px-2.5 py-0.5 text-center text-xs font-bold text-canvas shadow-xs">
        {label}
      </span>
    </div>
  );
}

/** Several professionals too close together to show separately at this zoom. */
export function ClusterMarker({ members, onOpen }: { members: MapWorker[]; onOpen: () => void }) {
  const faces = members.slice(0, 3);
  return (
    <button
      type="button"
      data-map-interactive="true"
      data-worker-cluster={members.length}
      aria-label={`${members.length} professionals here. Zoom in to see them.`}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      className="group absolute z-20 -translate-x-1/2 -translate-y-1/2 cursor-pointer transition-transform duration-300 ease-out hover:z-30 hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
    >
      <span className="flex items-center rounded-full border border-line-strong/90 bg-tile/95 py-1 pr-3 pl-1 shadow-[0_8px_20px_-4px_rgba(20,46,67,0.45)] backdrop-blur-md group-hover:border-brand">
        <span className="flex -space-x-3">
          {faces.map((member) => (
            <img
              key={member.w.id}
              src={member.avatarUrl}
              alt=""
              draggable={false}
              className="size-9 rounded-full border-2 border-white object-cover"
            />
          ))}
        </span>
        <span className="ml-2 whitespace-nowrap text-xs font-extrabold text-ink">
          {members.length}
          <span className="ml-1 font-semibold text-ink-soft">nearby</span>
        </span>
      </span>
    </button>
  );
}
