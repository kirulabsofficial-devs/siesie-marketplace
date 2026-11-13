import type { Worker } from "../data/types";

interface PortraitSpec {
  bgFrom: string;
  bgTo: string;
  skin: string;
  skinShadow: string;
  hair: string;
  hairStyle: "short" | "fade" | "headwrap" | "braids" | "afro" | "cap";
  shirt: string;
  collar: string;
  accent: string;
  glasses?: boolean;
  beard?: boolean;
  earrings?: boolean;
}

const WORKER_PORTRAITS: Record<string, PortraitSpec> = {
  w_kwame: {
    bgFrom: "#1e3a5f",
    bgTo: "#2d5a88",
    skin: "#7c4b2b",
    skinShadow: "#63391e",
    hair: "#1a1615",
    hairStyle: "fade",
    shirt: "#244d68",
    collar: "#f4f7f9",
    accent: "#38bdf8",
    beard: true,
  },
  w_abena: {
    bgFrom: "#1f4e43",
    bgTo: "#2e7363",
    skin: "#8a5232",
    skinShadow: "#6e3f24",
    hair: "#1b1614",
    hairStyle: "headwrap",
    shirt: "#0f766e",
    collar: "#fef3c7",
    accent: "#d97706",
    earrings: true,
  },
  w_yaw: {
    bgFrom: "#1e293b",
    bgTo: "#334155",
    skin: "#6d3f22",
    skinShadow: "#542e17",
    hair: "#171412",
    hairStyle: "cap",
    shirt: "#1d4ed8",
    collar: "#e2e8f0",
    accent: "#2563eb",
    glasses: true,
    beard: true,
  },
  w_efua: {
    bgFrom: "#312e81",
    bgTo: "#4338ca",
    skin: "#915938",
    skinShadow: "#754428",
    hair: "#1c1715",
    hairStyle: "braids",
    shirt: "#4f46e5",
    collar: "#ffffff",
    accent: "#a5b4fc",
    earrings: true,
  },
  w_kofi: {
    bgFrom: "#143829",
    bgTo: "#1f573f",
    skin: "#62371d",
    skinShadow: "#4b2813",
    hair: "#181513",
    hairStyle: "short",
    shirt: "#166534",
    collar: "#dcfce7",
    accent: "#22c55e",
    beard: true,
  },
  w_selorm: {
    bgFrom: "#172f42",
    bgTo: "#244d68",
    skin: "#78472a",
    skinShadow: "#5e351d",
    hair: "#181412",
    hairStyle: "fade",
    shirt: "#0284c7",
    collar: "#f0f9ff",
    accent: "#38bdf8",
  },
  w_akosua: {
    bgFrom: "#4c1d4b",
    bgTo: "#702963",
    skin: "#854e2e",
    skinShadow: "#693b20",
    hair: "#1b1615",
    hairStyle: "afro",
    shirt: "#86198f",
    collar: "#fdf4ff",
    accent: "#f0abfc",
    earrings: true,
  },
  w_emmanuel: {
    bgFrom: "#27374d",
    bgTo: "#3e54ac",
    skin: "#693b20",
    skinShadow: "#512c16",
    hair: "#181513",
    hairStyle: "short",
    shirt: "#1e40af",
    collar: "#eff6ff",
    accent: "#60a5fa",
    beard: true,
  },
  w_nana: {
    bgFrom: "#1f3a52",
    bgTo: "#2e577a",
    skin: "#7b4829",
    skinShadow: "#61361c",
    hair: "#171412",
    hairStyle: "fade",
    shirt: "#334155",
    collar: "#f8fafc",
    accent: "#94a3b8",
  },
  w_mawuli: {
    bgFrom: "#164e63",
    bgTo: "#0e7490",
    skin: "#704023",
    skinShadow: "#573019",
    hair: "#181412",
    hairStyle: "cap",
    shirt: "#0369a1",
    collar: "#e0f2fe",
    accent: "#38bdf8",
    glasses: true,
  },
  w_rita: {
    bgFrom: "#115e59",
    bgTo: "#0d9488",
    skin: "#8d5534",
    skinShadow: "#704124",
    hair: "#1a1514",
    hairStyle: "braids",
    shirt: "#0f766e",
    collar: "#f0fdfa",
    accent: "#5eead4",
    earrings: true,
  },
};

const FALLBACK_SPECS: PortraitSpec[] = Object.values(WORKER_PORTRAITS);

function buildPortraitSvg(spec: PortraitSpec, seedKey: string): string {
  const safeId = seedKey.replace(/[^a-zA-Z0-9_-]/g, "") || "pro";
  let hairBack = "";
  let hairFront = "";

  if (spec.hairStyle === "afro") {
    hairBack = `<circle cx="60" cy="44" r="27" fill="${spec.hair}"/>`;
    hairFront = `<path d="M36 44c3-14 14-21 24-21s21 7 24 21c-6-6-15-9-24-9s-18 3-24 9Z" fill="${spec.hair}"/>`;
  } else if (spec.hairStyle === "headwrap") {
    hairBack = `<path d="M34 48c0-18 11-28 26-28s26 10 26 28Z" fill="${spec.accent}"/>`;
    hairFront = `<path d="M35 45c5-11 15-16 25-16s20 5 25 16c-7-5-16-8-25-8s-18 3-25 8Z" fill="${spec.collar}" opacity="0.88"/><circle cx="60" cy="24" r="7" fill="${spec.accent}"/>`;
  } else if (spec.hairStyle === "braids") {
    hairBack = `<path d="M35 46c0-16 11-25 25-25s25 9 25 25v24c0 3-2 5-5 5s-4-2-4-5V50H44v20c0 3-2 5-4 5s-5-2-5-5V46Z" fill="${spec.hair}"/>`;
    hairFront = `<path d="M38 43c4-12 12-18 22-18s18 6 22 18c-6-5-14-8-22-8s-16 3-22 8Z" fill="${spec.hair}"/>`;
  } else if (spec.hairStyle === "cap") {
    hairFront = `<path d="M36 42c2-14 11-21 24-21s22 7 24 21H36Z" fill="${spec.accent}"/><path d="M33 41h56c2 0 3 3 0 4H33c-2 0-2-4 0-4Z" fill="${spec.shirt}"/>`;
  } else if (spec.hairStyle === "fade") {
    hairFront = `<path d="M39 43c2-13 10-19 21-19s19 6 21 19c-6-5-13-7-21-7s-15 2-21 7Z" fill="${spec.hair}"/>`;
  } else {
    hairFront = `<path d="M38 44c2-14 10-20 22-20s20 6 22 20c-6-6-14-8-22-8s-16 2-22 8Z" fill="${spec.hair}"/>`;
  }

  const beardSvg = spec.beard
    ? `<path d="M43 60c1 10 8 16 17 16s16-6 17-16c-3 4-9 7-17 7s-14-3-17-7Z" fill="${spec.hair}" opacity="0.9"/>`
    : "";

  const glassesSvg = spec.glasses
    ? `<g stroke="#e2e8f0" stroke-width="1.8" fill="none"><rect x="44" y="47" width="12" height="8" rx="2.5"/><rect x="64" y="47" width="12" height="8" rx="2.5"/><path d="M56 50h8"/></g>`
    : "";

  const earringsSvg = spec.earrings
    ? `<circle cx="37" cy="58" r="2.4" fill="#fbbf24"/><circle cx="83" cy="58" r="2.4" fill="#fbbf24"/>`
    : "";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" role="img" aria-label="Professional portrait">
    <defs>
      <linearGradient id="bg-${safeId}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${spec.bgFrom}"/>
        <stop offset="100%" stop-color="${spec.bgTo}"/>
      </linearGradient>
    </defs>
    <rect width="120" height="120" rx="60" fill="url(#bg-${safeId})"/>
    <circle cx="60" cy="60" r="56" fill="none" stroke="#ffffff" stroke-opacity="0.14" stroke-width="1.5"/>
    ${hairBack}
    <path d="M22 120c3-24 18-36 38-36s35 12 38 36H22Z" fill="${spec.shirt}"/>
    <path d="M46 84l14 15 14-15-6-4H52l-6 4Z" fill="${spec.collar}"/>
    <rect x="52" y="69" width="16" height="17" rx="7" fill="${spec.skinShadow}"/>
    <circle cx="38" cy="54" r="4.5" fill="${spec.skin}"/>
    <circle cx="82" cy="54" r="4.5" fill="${spec.skin}"/>
    ${earringsSvg}
    <ellipse cx="60" cy="52" rx="21" ry="24" fill="${spec.skin}"/>
    ${beardSvg}
    <circle cx="51" cy="51" r="2.3" fill="#181311"/>
    <circle cx="69" cy="51" r="2.3" fill="#181311"/>
    <path d="M47 45c2.5-2 6-2 8.5 0" stroke="#181311" stroke-width="1.8" stroke-linecap="round" fill="none"/>
    <path d="M64.5 45c2.5-2 6-2 8.5 0" stroke="#181311" stroke-width="1.8" stroke-linecap="round" fill="none"/>
    <path d="M58 53c0 3 1.5 5 3.5 5.5" stroke="${spec.skinShadow}" stroke-width="1.8" stroke-linecap="round" fill="none"/>
    <path d="M53 63c3.5 3 10.5 3 14 0" stroke="#fff" stroke-width="2.2" stroke-linecap="round" fill="none"/>
    ${glassesSvg}
    ${hairFront}
  </svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const AVATAR_CACHE = new Map<string, string>();

/**
 * Resolves a worker's profile picture URL:
 * 1. Explicit `worker.avatar` or `worker.availability?.avatar` or `worker.ghanaCard?.selfie` if uploaded
 * 2. Realistic SVG portrait tailored to the worker's ID/name
 */
export function workerAvatarUrl(
  workerOrId?: Pick<Worker, "id" | "name" | "avatar" | "availability" | "ghanaCard"> | string | null,
  fallbackName = "Siesie Pro",
): string {
  if (!workerOrId) {
    return getPortraitById("default", fallbackName);
  }
  if (typeof workerOrId === "string") {
    return getPortraitById(workerOrId, fallbackName);
  }
  const custom = workerOrId.avatar || workerOrId.availability?.avatar || workerOrId.ghanaCard?.selfie;
  if (custom && typeof custom === "string" && custom.trim().length > 0) {
    return custom;
  }
  return getPortraitById(workerOrId.id, workerOrId.name || fallbackName);
}

function getPortraitById(id: string, name: string): string {
  const key = `${id}:${name}`;
  const cached = AVATAR_CACHE.get(key);
  if (cached) return cached;

  const known = WORKER_PORTRAITS[id];
  if (known) {
    const uri = buildPortraitSvg(known, id);
    AVATAR_CACHE.set(key, uri);
    return uri;
  }

  // Only generate automatic portraits for worker IDs (starting with "w_") or when explicitly requested
  const hash = [...(id + name)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 11);
  const spec = FALLBACK_SPECS[hash % FALLBACK_SPECS.length];
  const uri = buildPortraitSvg(spec, id || "pro");
  AVATAR_CACHE.set(key, uri);
  return uri;
}
