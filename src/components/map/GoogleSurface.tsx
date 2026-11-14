/// <reference types="google.maps" />
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { haversineKm, type GeoPoint } from "../../lib/geo";
import { MAP_STYLE, themeColor, watchForRefusal, type MapsApi } from "../../lib/googleMaps";
import { ClusterMarker, SearchPin, WorkerMarker, type MapSurfaceHandle, type MapWorker } from "./markers";

/*
 * The nearby-professionals map drawn on Google Maps.
 *
 * Google supplies the base map and its gestures. Everything on top of it (people, the
 * search point, the radius, the line to a selected professional) is our own markup,
 * positioned by Google's projection, so it matches the built-in vector map exactly.
 */

const MIN_ZOOM = 6;
const MAX_ZOOM = 19;
/** At this zoom and closer, everyone is shown individually. */
const CLUSTER_UNTIL_ZOOM = 17;
/** Faces closer together than this many pixels are gathered into one group. */
const CLUSTER_REACH_PX = 38;
/** Further out than this, markers show the face only. */
const COMPACT_BELOW_ZOOM = 13;

interface GoogleSurfaceProps {
  api: MapsApi;
  /** The point being searched around. */
  center: GeoPoint;
  radiusKm: number;
  centerLabel: string;
  workers: MapWorker[];
  selectedId: string | null;
  highlightedId?: string | null;
  satellite: boolean;
  /** Filling the screen: one finger pans the map instead of scrolling the page. */
  immersive: boolean;
  onSelect: (item: MapWorker | null) => void;
  onZoomChange: (zoom: number) => void;
  /** The person dragged the map well away from the search point (or came back: null). */
  onMoved: (center: GeoPoint | null) => void;
}

type Pane = "overlayLayer" | "overlayMouseTarget";

/** Places React content at a point on the map and keeps it there as the map moves. */
function MapOverlay({ api, map, position, pane, className, children }: {
  api: MapsApi;
  map: google.maps.Map;
  position: GeoPoint;
  pane: Pane;
  className?: string;
  children: ReactNode;
}) {
  // A zero-size anchor: the content centres itself on this point.
  const [anchor] = useState(() => {
    const element = document.createElement("div");
    element.style.position = "absolute";
    return element;
  });
  const overlay = useRef<google.maps.OverlayView | null>(null);
  const latest = useRef(position);
  latest.current = position;

  useEffect(() => {
    const view = new api.maps.OverlayView();
    view.onAdd = () => { view.getPanes()?.[pane].appendChild(anchor); };
    view.draw = () => {
      const point = view.getProjection()?.fromLatLngToDivPixel(new api.core.LatLng(latest.current.lat, latest.current.lng));
      if (!point) return;
      anchor.style.left = `${point.x}px`;
      anchor.style.top = `${point.y}px`;
    };
    view.onRemove = () => { anchor.remove(); };
    view.setMap(map);
    overlay.current = view;
    // A tap or drag that starts on a marker belongs to the marker, not to the map beneath it.
    if (pane === "overlayMouseTarget") api.maps.OverlayView.preventMapHitsAndGesturesFrom(anchor);
    return () => { view.setMap(null); overlay.current = null; };
  }, [api, map, pane, anchor]);

  useEffect(() => { overlay.current?.draw(); }, [position.lat, position.lng]);
  useEffect(() => { anchor.className = className ?? ""; }, [anchor, className]);
  return createPortal(children, anchor);
}

// Web Mercator, to measure how far apart two people are on screen at a given zoom.
const worldX = (lng: number, zoom: number) => ((lng + 180) / 360) * 256 * 2 ** zoom;
function worldY(lat: number, zoom: number) {
  const rad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 256 * 2 ** zoom;
}

interface Group {
  id: string;
  members: MapWorker[];
  center: GeoPoint;
}

/** Gathers faces that would overlap at this zoom. A selected professional always stands alone. */
function gather(workers: MapWorker[], zoom: number, selectedId: string | null): { singles: MapWorker[]; groups: Group[] } {
  if (zoom >= CLUSTER_UNTIL_ZOOM) return { singles: workers, groups: [] };
  const points = workers.map((item) => ({ item, x: worldX(item.coords.lng, zoom), y: worldY(item.coords.lat, zoom), taken: false }));
  const singles: MapWorker[] = [];
  const groups: Group[] = [];
  for (const seed of points) {
    if (seed.taken) continue;
    seed.taken = true;
    if (seed.item.w.id === selectedId) { singles.push(seed.item); continue; }
    const members = [seed];
    for (const other of points) {
      if (other.taken || other.item.w.id === selectedId) continue;
      if (Math.hypot(other.x - seed.x, other.y - seed.y) <= CLUSTER_REACH_PX) { other.taken = true; members.push(other); }
    }
    if (members.length === 1) { singles.push(seed.item); continue; }
    groups.push({
      id: members.map((m) => m.item.w.id).sort().join("|"),
      members: members.map((m) => m.item),
      center: {
        lat: members.reduce((sum, m) => sum + m.item.coords.lat, 0) / members.length,
        lng: members.reduce((sum, m) => sum + m.item.coords.lng, 0) / members.length,
      },
    });
  }
  return { singles, groups };
}

export const GoogleSurface = forwardRef<MapSurfaceHandle, GoogleSurfaceProps>(function GoogleSurface(
  { api, center, radiusKm, centerLabel, workers, selectedId, highlightedId = null, satellite, immersive, onSelect, onZoomChange, onMoved },
  ref,
) {
  const host = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<google.maps.Map | null>(null);
  const [zoom, setZoom] = useState(14);
  const circle = useRef<google.maps.Circle | null>(null);
  // The map's listeners are attached once; these keep them reading the latest values.
  const live = useRef({ center, radiusKm, onSelect, onZoomChange, onMoved });
  live.current = { center, radiusKm, onSelect, onZoomChange, onMoved };

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    // Each map gets an element of its own, removed with it. A map cannot be destroyed, so
    // anything a discarded one still does (React mounts twice in development) lands in an
    // element that is no longer on the page instead of in the live map.
    const element = document.createElement("div");
    element.style.cssText = "width:100%;height:100%";
    parent.appendChild(element);
    const instance = new api.maps.Map(element, {
      center: live.current.center,
      zoom: 14,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      disableDefaultUI: true,
      // Shops and stations on the base map are not what this map is for.
      clickableIcons: false,
      gestureHandling: "cooperative",
      styles: MAP_STYLE,
      backgroundColor: "#f2f4f1",
    });
    const listeners = [
      instance.addListener("zoom_changed", () => {
        const next = instance.getZoom();
        if (typeof next !== "number") return;
        parent.dataset.mapTiles = "loading";
        setZoom(next);
        live.current.onZoomChange(next);
      }),
      // Lets tests (and anything else) tell when the map has finished drawing.
      instance.addListener("tilesloaded", () => { parent.dataset.mapTiles = "loaded"; }),
      instance.addListener("maptypeid_changed", () => { parent.dataset.mapTiles = "loading"; }),
      // A tap on empty map closes whatever is open.
      instance.addListener("click", () => live.current.onSelect(null)),
      instance.addListener("dragend", () => {
        const at = instance.getCenter();
        if (!at) return;
        const here = { lat: at.lat(), lng: at.lng() };
        const away = haversineKm(live.current.center, here);
        live.current.onMoved(away > Math.max(live.current.radiusKm * 0.35, 0.25) ? here : null);
      }),
    ];
    // If Google refuses to show this map (billing, API not enabled), switch to the built-in one.
    const stopWatching = watchForRefusal(element);
    setMap(instance);
    return () => {
      stopWatching();
      listeners.forEach((listener) => listener.remove());
      api.core.event.clearInstanceListeners(instance);
      setMap(null);
      element.remove();
    };
  }, [api]);

  /** Shows the whole search radius, leaving room for the controls around the edge. */
  const frame = useCallback(() => {
    const bounds = circle.current?.getBounds();
    if (map && bounds) map.fitBounds(bounds, { top: 48, right: 56, bottom: 64, left: 56 });
  }, [map]);

  // The search radius.
  useEffect(() => {
    if (!map) return;
    const colour = themeColor("--color-cobalt-bright", "#244d68");
    const shape = new api.maps.Circle({
      map,
      center: live.current.center,
      radius: live.current.radiusKm * 1000,
      strokeColor: colour,
      strokeOpacity: 0.5,
      strokeWeight: 1.5,
      fillColor: colour,
      fillOpacity: 0.07,
      clickable: false,
    });
    circle.current = shape;
    return () => { shape.setMap(null); circle.current = null; };
  }, [api, map]);

  // A new search point or radius: move the ring and bring it all into view.
  useEffect(() => {
    if (!map || !circle.current) return;
    circle.current.setCenter(center);
    circle.current.setRadius(radiusKm * 1000);
    frame();
    live.current.onMoved(null);
  }, [map, frame, center.lat, center.lng, radiusKm]);

  useEffect(() => {
    if (!map) return;
    map.setMapTypeId(satellite ? "hybrid" : "roadmap");
    // The theme colour disappears against aerial photos, so the ring turns white there.
    const colour = satellite ? "#ffffff" : themeColor("--color-cobalt-bright", "#244d68");
    circle.current?.setOptions({ strokeColor: colour, fillColor: colour, strokeOpacity: satellite ? 0.9 : 0.5, strokeWeight: satellite ? 2 : 1.5 });
  }, [map, satellite]);

  useEffect(() => {
    if (!map) return;
    map.setOptions({ gestureHandling: immersive ? "greedy" : "cooperative" });
    // The map has just changed size; frame again once the layout has settled.
    const timer = window.setTimeout(frame, 80);
    return () => window.clearTimeout(timer);
  }, [map, immersive, frame]);

  // A moving dashed line from the search point to the selected professional.
  const selected = useMemo(() => workers.find((item) => item.w.id === selectedId) ?? null, [workers, selectedId]);
  const target = selected?.coords;
  useEffect(() => {
    if (!map || !target) return;
    const path = [center, target];
    const halo = new api.maps.Polyline({ map, path, geodesic: true, strokeColor: "#ffffff", strokeOpacity: 0.9, strokeWeight: 6, clickable: false, zIndex: 1 });
    const dash = { path: "M 0,-1 0,1", strokeOpacity: 1, strokeWeight: 3, scale: 3 };
    const line = new api.maps.Polyline({
      map, path, geodesic: true, clickable: false, zIndex: 2,
      strokeColor: themeColor("--color-ink", "#142e43"), strokeOpacity: 0,
      icons: [{ icon: dash, offset: "0", repeat: "16px" }],
    });
    let step = 0;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = still ? undefined : window.setInterval(() => {
      step = (step + 1) % 16;
      line.set("icons", [{ icon: dash, offset: `${step}px`, repeat: "16px" }]);
    }, 80);
    return () => { window.clearInterval(timer); halo.setMap(null); line.setMap(null); };
  }, [api, map, center.lat, center.lng, target?.lat, target?.lng]);

  useImperativeHandle(ref, () => ({
    zoomBy(delta) {
      if (map) map.setZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, (map.getZoom() ?? 14) + delta)));
    },
    recenter() {
      frame();
      live.current.onMoved(null);
    },
    focus(point) {
      map?.panTo(point);
    },
  }), [map, frame]);

  const { singles, groups } = useMemo(() => gather(workers, zoom, selectedId), [workers, zoom, selectedId]);
  const compact = zoom < COMPACT_BELOW_ZOOM;
  // Roughly 111.32 km to a degree of latitude: the top of the ring, for its label.
  const ringTop = useMemo(() => ({ lat: center.lat + radiusKm / 111.32, lng: center.lng }), [center.lat, center.lng, radiusKm]);

  const openGroup = (group: Group) => {
    if (!map) return;
    const bounds = new api.core.LatLngBounds();
    group.members.forEach((member) => bounds.extend(member.coords));
    const spread = haversineKm(group.members[0].coords, group.members[group.members.length - 1].coords);
    if (spread < 0.02) {
      // Practically the same spot: step closer instead of fitting a zero-size box.
      map.panTo(group.center);
      map.setZoom(Math.min(MAX_ZOOM, (map.getZoom() ?? 14) + 2));
    } else map.fitBounds(bounds, 96);
  };

  return (
    <>
      {/* Google restyles the element it is given, so it gets one of its own. */}
      {/* The site gives every image a placeholder background; Google's logo and tiles must not get one. */}
      <div className="absolute inset-0 [&_img]:bg-transparent" data-map-surface="google">
        <div ref={host} className="size-full" />
      </div>
      {map && (
        <>
          <MapOverlay api={api} map={map} position={center} pane="overlayLayer" className="z-10">
            <SearchPin label={centerLabel} />
          </MapOverlay>
          <MapOverlay api={api} map={map} position={ringTop} pane="overlayLayer" className="z-0">
            <span className="pointer-events-none absolute -translate-x-1/2 -translate-y-[135%] whitespace-nowrap rounded-full border border-white/80 bg-white/90 px-2 py-0.5 text-[10px] font-extrabold text-cobalt shadow-xs backdrop-blur-sm">
              {radiusKm} km radius
            </span>
          </MapOverlay>
          {groups.map((group) => (
            <MapOverlay key={group.id} api={api} map={map} position={group.center} pane="overlayMouseTarget" className="z-20 hover:z-40 focus-within:z-40">
              <ClusterMarker members={group.members} onOpen={() => openGroup(group)} />
            </MapOverlay>
          ))}
          {singles.map((item) => {
            const isSelected = item.w.id === selectedId;
            const isHighlighted = item.w.id === highlightedId;
            return (
              <MapOverlay
                key={item.w.id}
                api={api}
                map={map}
                position={item.coords}
                pane="overlayMouseTarget"
                className={isSelected || isHighlighted ? "z-30" : "z-20 hover:z-40 focus-within:z-40"}
              >
                <WorkerMarker item={item} selected={isSelected} highlighted={isHighlighted} compact={compact} onSelect={onSelect} />
              </MapOverlay>
            );
          })}
        </>
      )}
    </>
  );
});
