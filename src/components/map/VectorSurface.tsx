import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { AREA_COORDS, type GeoPoint } from "../../lib/geo";
import { SearchPin, WorkerMarker, type MapSurfaceHandle, type MapWorker } from "./markers";

/*
 * The built-in map: a drawn outline of Greater Accra, Tema and Kumasi with the main roads,
 * coast and parks. It needs no network and no key, so it is what the test builds and the
 * static prototype show, and what the live site falls back to if Google Maps is not
 * configured, cannot be reached or refuses the key.
 */

const TILE_SIZE = 256;
const MIN_ZOOM = 7;
const MAX_ZOOM = 16;

function zoomForRadius(radiusKm: number): number {
  if (radiusKm <= 1) return 15;
  if (radiusKm <= 2) return 14;
  if (radiusKm <= 5) return 13;
  if (radiusKm <= 15) return 12;
  if (radiusKm <= 25) return 11;
  return 10;
}

function lngToWorldX(lng: number, zoom: number): number {
  return ((lng + 180) / 360) * TILE_SIZE * Math.pow(2, zoom);
}

function latToWorldY(lat: number, zoom: number): number {
  const clamped = Math.max(-85, Math.min(85, lat));
  const rad = (clamped * Math.PI) / 180;
  return (
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
    TILE_SIZE *
    Math.pow(2, zoom)
  );
}

function worldXToLng(wx: number, zoom: number): number {
  return (wx / (TILE_SIZE * Math.pow(2, zoom))) * 360 - 180;
}

function worldYToLat(wy: number, zoom: number): number {
  const n = Math.PI - (2 * Math.PI * wy) / (TILE_SIZE * Math.pow(2, zoom));
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/** Approximate meters per pixel at a given latitude and zoom. */
function metersPerPixel(lat: number, zoom: number): number {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);
}

// Major road corridors in Greater Accra / Tema & Kumasi for the architectural base map
const ROAD_ARTERIALS: Array<{ name: string; points: Array<[number, number]>; major?: boolean }> = [
  {
    name: "N1 · George Walker Bush Hwy",
    major: true,
    points: [
      [5.552, -0.36],
      [5.568, -0.31],
      [5.609, -0.249],
      [5.615, -0.205],
      [5.624, -0.172],
      [5.635, -0.155],
      [5.642, -0.11],
      [5.668, -0.03],
      [5.695, 0.015],
    ],
  },
  {
    name: "Spintex Road",
    major: true,
    points: [
      [5.612, -0.172],
      [5.628, -0.152],
      [5.625, -0.135],
      [5.631, -0.104],
      [5.642, -0.062],
      [5.654, -0.025],
    ],
  },
  {
    name: "Liberation Rd · N4",
    major: true,
    points: [
      [5.552, -0.198],
      [5.575, -0.188],
      [5.605, -0.178],
      [5.636, -0.165],
      [5.652, -0.162],
      [5.678, -0.167],
      [5.707, -0.16],
    ],
  },
  {
    name: "Lagos Avenue · East Legon",
    points: [
      [5.626, -0.172],
      [5.634, -0.161],
      [5.638, -0.151],
      [5.644, -0.141],
    ],
  },
  {
    name: "Boundary Road · American House",
    points: [
      [5.624, -0.154],
      [5.636, -0.156],
      [5.649, -0.158],
      [5.662, -0.16],
    ],
  },
  {
    name: "Ring Road Central",
    points: [
      [5.543, -0.265],
      [5.569, -0.216],
      [5.572, -0.195],
      [5.562, -0.175],
    ],
  },
  {
    name: "Haatso – Achimota Link",
    points: [
      [5.623, -0.226],
      [5.647, -0.236],
      [5.669, -0.204],
      [5.678, -0.167],
      [5.68, -0.133],
    ],
  },
  {
    name: "Coastal Road",
    points: [
      [5.534, -0.424],
      [5.543, -0.265],
      [5.556, -0.182],
      [5.584, -0.107],
      [5.6, -0.076],
      [5.64, -0.01],
    ],
  },
  {
    name: "Kumasi Southern Bypass",
    major: true,
    points: [
      [6.645, -1.655],
      [6.663, -1.623],
      [6.671, -1.602],
      [6.688, -1.585],
    ],
  },
];

// Gulf of Guinea coastline polygon south of Accra/Tema
const COASTLINE_POINTS: Array<[number, number]> = [
  [5.51, -0.46],
  [5.522, -0.34],
  [5.528, -0.26],
  [5.538, -0.205],
  [5.546, -0.178],
  [5.568, -0.11],
  [5.585, -0.07],
  [5.615, -0.01],
  [5.645, 0.05],
  [5.35, 0.08],
  [5.35, -0.48],
];

const KEY_HUBS = [
  "East Legon",
  "Spintex",
  "Osu",
  "Airport Residential",
  "Madina",
  "Adenta",
  "Dansoman",
  "Lapaz",
  "Achimota",
  "Haatso",
  "Tema Comm. 18",
  "Tema Comm. 25",
  "Kasoa",
  "Weija",
  "Kumasi – Ahodwo",
  "Kumasi – Asokwa",
];

export const VECTOR_ZOOM_LIMITS = { min: MIN_ZOOM, max: MAX_ZOOM };

interface VectorSurfaceProps {
  /** The point being searched around. */
  center: GeoPoint;
  radiusKm: number;
  centerLabel: string;
  /** The neighbourhood to emphasise among the labels. */
  activeArea: string;
  workers: MapWorker[];
  selectedId: string | null;
  highlightedId?: string | null;
  onSelect: (item: MapWorker | null) => void;
  onZoomChange: (zoom: number) => void;
}

export const VectorSurface = forwardRef<MapSurfaceHandle, VectorSurfaceProps>(function VectorSurface(
  { center: searchCenter, radiusKm, centerLabel, activeArea, workers, selectedId, highlightedId = null, onSelect, onZoomChange },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 880, height: 540 });

  // Map camera state: center + zoom
  const [center, setCenter] = useState<GeoPoint>(searchCenter);
  const [zoom, setZoom] = useState<number>(() => zoomForRadius(radiusKm));
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    startCenter: GeoPoint;
    moved: boolean;
  } | null>(null);

  // Measure container size responsively
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateSize) : null;
    ro?.observe(el);
    window.addEventListener("resize", updateSize);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", updateSize);
    };
  }, []);

  // Re-center map when the search point changes
  useEffect(() => {
    setCenter(searchCenter);
  }, [searchCenter.lat, searchCenter.lng]);

  // Adjust zoom when discovery radius changes
  useEffect(() => {
    setZoom(zoomForRadius(radiusKm));
  }, [radiusKm]);

  useEffect(() => {
    onZoomChange(zoom);
  }, [zoom]);

  useImperativeHandle(ref, () => ({
    zoomBy(delta) {
      setZoom((z) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z + delta)));
    },
    recenter() {
      setCenter(searchCenter);
      setZoom(zoomForRadius(radiusKm));
    },
    focus(point) {
      setCenter(point);
    },
  }), [searchCenter.lat, searchCenter.lng, radiusKm]);

  // Convert lat/lng to pixel [x, y] inside viewport
  const project = useCallback(
    (pt: GeoPoint): { x: number; y: number } => {
      const cx = lngToWorldX(center.lng, zoom);
      const cy = latToWorldY(center.lat, zoom);
      const wx = lngToWorldX(pt.lng, zoom);
      const wy = latToWorldY(pt.lat, zoom);
      return {
        x: viewportSize.width / 2 + (wx - cx),
        y: viewportSize.height / 2 + (wy - cy),
      };
    },
    [center.lat, center.lng, zoom, viewportSize.width, viewportSize.height],
  );

  // Green zones / parks for architectural map depth
  const greenZones = useMemo(
    () => [
      {
        name: "Achimota Forest",
        points: [
          [5.635, -0.228],
          [5.638, -0.208],
          [5.616, -0.205],
          [5.614, -0.226],
        ] as Array<[number, number]>,
      },
      {
        name: "Legon Botanical",
        points: [
          [5.665, -0.192],
          [5.668, -0.175],
          [5.648, -0.174],
          [5.646, -0.191],
        ] as Array<[number, number]>,
      },
      {
        name: "Kumasi Golf Park",
        points: [
          [6.678, -1.628],
          [6.681, -1.611],
          [6.666, -1.609],
          [6.664, -1.625],
        ] as Array<[number, number]>,
      },
    ],
    [],
  );

  // Pointer pan handlers
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-map-interactive]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startCenter: center,
      moved: false,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) drag.moved = true;
    const startWx = lngToWorldX(drag.startCenter.lng, zoom);
    const startWy = latToWorldY(drag.startCenter.lat, zoom);
    const nextLng = worldXToLng(startWx - dx, zoom);
    const nextLat = Math.max(4.5, Math.min(11.2, worldYToLat(startWy - dy, zoom)));
    setCenter({
      lat: Number(nextLat.toFixed(5)),
      lng: Number(Math.max(-3.5, Math.min(1.5, nextLng)).toFixed(5)),
    });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
    setIsDragging(false);
  };

  const selectedWorker = useMemo(() => workers.find((item) => item.w.id === selectedId) ?? null, [workers, selectedId]);
  const customerScreen = project(searchCenter);
  const selectedScreen = selectedWorker ? project(selectedWorker.coords) : null;
  const radiusPixels = useMemo(() => {
    const mpp = metersPerPixel(searchCenter.lat, zoom);
    return Math.min(1400, Math.max(28, (radiusKm * 1000) / mpp));
  }, [searchCenter.lat, radiusKm, zoom]);

  return (
    <div
      ref={containerRef}
      data-map-surface="vector"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={{ touchAction: "pan-y" }}
      className={cn(
        "absolute inset-0 select-none overflow-hidden bg-[#edf2f5]",
        isDragging ? "cursor-grabbing" : "cursor-grab",
      )}
    >
      {/* Architectural Vector Base Map & Route Overlay */}
      <svg
        aria-hidden
        viewBox={`0 0 ${viewportSize.width} ${viewportSize.height}`}
        className="pointer-events-none absolute inset-0 size-full"
      >
        <defs>
          <pattern id="siesie-map-grid" width="56" height="56" patternUnits="userSpaceOnUse">
            <path d="M 56 0 L 0 0 0 56" fill="none" stroke="#1c384c" strokeWidth="0.7" strokeOpacity="0.06" />
            <path d="M 28 0 L 28 56 M 0 28 L 56 28" fill="none" stroke="#1c384c" strokeWidth="0.4" strokeOpacity="0.035" />
          </pattern>
          <radialGradient id="siesie-radius-fill" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#244d68" stopOpacity="0.16" />
            <stop offset="75%" stopColor="#244d68" stopOpacity="0.07" />
            <stop offset="100%" stopColor="#244d68" stopOpacity="0.02" />
          </radialGradient>
        </defs>

        <rect width={viewportSize.width} height={viewportSize.height} fill="url(#siesie-map-grid)" />

        {/* Green Zones / Urban Parks */}
        {greenZones.map((zone) => (
          <polygon
            key={zone.name}
            points={zone.points
              .map(([lat, lng]) => {
                const p = project({ lat, lng });
                return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
              })
              .join(" ")}
            fill="#d8ebe0"
            fillOpacity="0.65"
            stroke="#b7d8c6"
            strokeWidth="1"
          />
        ))}

        {/* Gulf of Guinea Coastline */}
        <polygon
          points={COASTLINE_POINTS.map(([lat, lng]) => {
            const p = project({ lat, lng });
            return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
          }).join(" ")}
          fill="#cbe1ee"
          fillOpacity="0.55"
          stroke="#94b8ce"
          strokeWidth="1.5"
        />

        {/* Major Road Corridors */}
        {ROAD_ARTERIALS.map((road) => {
          const pts = road.points
            .map(([lat, lng]) => {
              const p = project({ lat, lng });
              return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
            })
            .join(" ");
          return (
            <g key={road.name}>
              <polyline
                points={pts}
                fill="none"
                stroke="#ffffff"
                strokeOpacity="0.85"
                strokeWidth={road.major ? 6 : 4}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <polyline
                points={pts}
                fill="none"
                stroke={road.major ? "#94a3b8" : "#cbd5e1"}
                strokeOpacity="0.7"
                strokeWidth={road.major ? 2.4 : 1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          );
        })}

        {/* Neighbourhood Hub Labels */}
        {KEY_HUBS.map((hub) => {
          const c = AREA_COORDS[hub];
          if (!c) return null;
          const p = project(c);
          if (p.x < -60 || p.x > viewportSize.width + 60 || p.y < -30 || p.y > viewportSize.height + 30) {
            return null;
          }
          const isSelectedHub = activeArea === hub;
          return (
            <g key={hub} transform={`translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`}>
              <circle r={isSelectedHub ? 3.5 : 2.2} fill={isSelectedHub ? "#244d68" : "#64748b"} opacity="0.6" />
              <text
                y={-8}
                textAnchor="middle"
                fill={isSelectedHub ? "#142e43" : "#475569"}
                fontSize={isSelectedHub ? "11" : "10"}
                fontWeight={isSelectedHub ? "700" : "600"}
                style={{
                  paintOrder: "stroke",
                  stroke: "rgba(255,255,255,0.9)",
                  strokeWidth: "3px",
                  strokeLinecap: "round",
                  strokeLinejoin: "round",
                }}
              >
                {hub}
              </text>
            </g>
          );
        })}

        {/* Customer Discovery Radius Ring (Default 2 km) */}
        <g transform={`translate(${customerScreen.x.toFixed(1)}, ${customerScreen.y.toFixed(1)})`}>
          <circle
            r={radiusPixels}
            fill="url(#siesie-radius-fill)"
            stroke="#244d68"
            strokeOpacity="0.4"
            strokeWidth="1.75"
            strokeDasharray="6 6"
          />
          {radiusPixels > 45 && (
            <text
              y={-radiusPixels + 16}
              textAnchor="middle"
              fill="#244d68"
              fontSize="10"
              fontWeight="700"
              style={{
                paintOrder: "stroke",
                stroke: "rgba(255,255,255,0.92)",
                strokeWidth: "3px",
              }}
            >
              {radiusKm} km radius
            </text>
          )}
        </g>

        {/* Uber-style Curved Route Line from Customer to Selected Worker */}
        {selectedScreen && (
          <g>
            {(() => {
              const mx = (customerScreen.x + selectedScreen.x) / 2;
              const my = (customerScreen.y + selectedScreen.y) / 2 - 26;
              const d = `M ${customerScreen.x.toFixed(1)} ${customerScreen.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${selectedScreen.x.toFixed(1)} ${selectedScreen.y.toFixed(1)}`;
              return (
                <>
                  <path d={d} fill="none" stroke="#ffffff" strokeWidth="6" strokeLinecap="round" opacity="0.9" />
                  <path
                    d={d}
                    fill="none"
                    stroke="#142e43"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeDasharray="7 6"
                  />
                </>
              );
            })()}
          </g>
        )}
      </svg>

      {/* Search point pin */}
      {customerScreen.x >= -40 &&
        customerScreen.x <= viewportSize.width + 40 &&
        customerScreen.y >= -40 &&
        customerScreen.y <= viewportSize.height + 40 && (
          <SearchPin glide label={centerLabel} style={{ left: `${customerScreen.x}px`, top: `${customerScreen.y}px` }} />
        )}

      {/* Circular Worker Profile Picture Markers (Strictly within radiusKm) */}
      {workers.map((item) => {
        const pos = project(item.coords);
        if (
          pos.x < -80 ||
          pos.x > viewportSize.width + 80 ||
          pos.y < -80 ||
          pos.y > viewportSize.height + 80
        ) {
          return null;
        }
        return (
          <WorkerMarker
            key={item.w.id}
            glide
            item={item}
            selected={selectedId === item.w.id}
            highlighted={highlightedId === item.w.id}
            onSelect={onSelect}
            style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
          />
        );
      })}
    </div>
  );
});
