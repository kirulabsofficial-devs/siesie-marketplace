// With its extension so Node (the tests) can load it as well as Vite.
import { AREAS, SERVICES } from "../config.ts";
import type { ServiceId, Worker } from "../data/types";

/*
 * Problem-based search: "leaking pipes" finds plumbers, "overgrown edges" gardeners,
 * "sparking socket" electricians, "cracked bathroom floor" tilers.
 *
 * Every word is reduced to a stem ("leaking", "leaks", "leaked" → "leak"), then scored
 * against a vocabulary per service: the trade's own names, the things it fixes and the
 * problems people describe. Trade names decide on their own; context words ("bathroom",
 * "kitchen") only tip a balance; filler ("fix", "broken", "my") never decides anything.
 * When one service clearly wins, only its pros are shown, so unrelated trades never
 * appear. When two are close, both are offered and the customer chooses.
 *
 * Pure and dependency-free (bar the service and area lists) so Explore, the map, the
 * home page and the tests all read a query the same way.
 */

// ── Words ──────────────────────────────────────────────────────────────────

/** Misspellings common enough to fix outright, before stemming ("tilling" is nearly always tiling). */
const MISSPELT: Record<string, string> = {
  tilling: "tiling", tiller: "tiler", tillers: "tilers", cleanup: "clean", plumba: "plumber", electrican: "electrician", carpinter: "carpenter",
  fumigator: "fumigation", aircondition: "aircon", airconditioning: "aircon", polytanks: "polytank",
};

/** Forms the suffix rules can't reach. */
const IRREGULAR: Record<string, string> = {
  broken: "break", broke: "break", leaky: "leak", leakage: "leak", overgrown: "overgrow", grown: "grow", blockage: "block",
  dirty: "dirt", dusty: "dust", mouldy: "mould", moldy: "mould", mold: "mould", rusty: "rust", faulty: "fault", noisy: "noise",
  messy: "mess", greasy: "grease", squeaky: "squeak", choked: "choke", mice: "mouse", shelves: "shelf", knives: "knife", leaves: "leaf", children: "child",
  ac: "aircon", "a/c": "aircon", aircon: "aircon", aircondition: "aircon", airconditioner: "aircon", hvac: "aircon",
  tv: "television", telly: "television", fridge: "fridge", refrigerator: "fridge", photos: "photo", pics: "photo", pictures: "photo",
  colour: "color", colours: "color", grey: "gray", centre: "center",
};

/** A light English stemmer: plurals, -ing, -ed, a final -e, and doubled consonants. */
export function stem(word: string): string {
  let w = word.toLowerCase().replace(/[’']/g, "");
  w = MISSPELT[w] ?? w;
  if (IRREGULAR[w]) return IRREGULAR[w];
  if (w.length <= 3) return w;
  if (w.endsWith("ies") && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (/(ss|us|is)$/.test(w)) { /* glass, bus, chassis */ }
  else if (/(ches|shes|xes|zes|sses)$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith("s")) w = w.slice(0, -1);
  if (w.endsWith("ing") && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith("ed") && w.length > 4) w = w.slice(0, -2);
  if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz|ff)$/.test(w)) w = w.slice(0, -1);
  if (w.endsWith("e") && w.length > 3) w = w.slice(0, -1);
  return IRREGULAR[w] ?? w;
}

/** Lower case, "a/c" kept whole, punctuation to spaces. */
export function normalize(text: string) {
  return text.toLowerCase().replace(/\ba\/c\b/g, "aircon").replace(/[’']/g, "").replace(/[^a-z0-9₵\s-]/g, " ").replace(/-/g, " ").replace(/\s+/g, " ").trim();
}
export const tokens = (text: string) => normalize(text).split(" ").filter(Boolean);

/** Words that say nothing about which trade is needed. */
const FILLER = new Set([
  "a", "an", "the", "my", "our", "your", "me", "i", "we", "us", "it", "its", "is", "are", "was", "be", "been", "am", "to", "of", "in", "on", "at", "for", "with", "and", "or", "from", "by", "up", "out", "off", "into", "this", "that", "there", "here", "some", "any", "all", "just",
  "need", "needs", "want", "looking", "look", "find", "get", "got", "have", "has", "had", "someone", "somebody", "person", "pro", "professional", "expert", "service", "services", "job", "work", "working", "works",
  "fix", "fixing", "fixed", "repair", "repairs", "repairing", "help", "please", "urgent", "urgently", "asap", "today", "tomorrow", "now", "quick", "quickly", "good", "best", "cheap", "near", "nearby", "around", "close",
  "broken", "break", "broke", "problem", "problems", "issue", "issues", "not", "no", "dont", "doesnt", "wont", "isnt", "cant", "can", "will", "would", "should", "could", "very", "too", "again", "new", "old",
  "home", "house", "room", "rooms", "place", "flat", "apartment", "building", "my", "do", "does", "done", "make", "made", "how", "what", "who", "where", "when", "which",
  "short", "long", "tall", "big", "large", "little", "small", "bit", "lot", "lots", "keep", "keeps", "still", "always", "every", "time", "times",
].map(stem));

// ── What each trade covers ─────────────────────────────────────────────────

/**
 * Terms per service with a weight: 10 names the trade itself, 7–9 is something only that
 * trade handles, 4–6 a strong hint, 1–3 context that only tips a balance. Multi-word terms
 * are matched as phrases. Every term is stemmed the same way as the query.
 */
const VOCABULARY: Record<ServiceId, Record<string, number>> = {
  plumbing: {
    plumber: 10, plumbing: 10, pipe: 8, pipework: 8, tap: 8, faucet: 8, drain: 8, toilet: 8, wc: 7, cistern: 8, flush: 6, sink: 7, basin: 6, shower: 6,
    "water heater": 9, geyser: 9, "water pressure": 8, "no water": 7, polytank: 9, "water tank": 8, borehole: 7, sewage: 6, septic: 5, gully: 6,
    leak: 4, drip: 6, block: 3, clog: 7, choke: 5, overflow: 5, burst: 6, water: 2, bathroom: 2, kitchen: 1, "water leak": 7, "leaking pipe": 9, "burst pipe": 9,
    "poly tank": 9, "overhead tank": 8, "water pump": 8, "pumping machine": 9, pump: 5, "water closet": 8, "kitchen sink": 8, "low pressure": 6,
  },
  electrical: {
    electrician: 10, wireman: 10, electrical: 10, electric: 7, electricity: 8, socket: 8, outlet: 7, plug: 6, switch: 7, wire: 7, wiring: 8, rewire: 9, spark: 7,
    fuse: 8, breaker: 8, trip: 6, "power cut": 6, "no power": 8, light: 5, bulb: 7, "light bulb": 8, lamp: 4, chandelier: 6, "ceiling fan": 7,
    meter: 6, "prepaid meter": 9, ecg: 8, voltage: 7, inverter: 7, "solar panel": 8, solar: 6, shock: 6, "electric shock": 9, earth: 3, cable: 5, power: 4,
    "short circuit": 10, circuit: 8, flicker: 7, changeover: 9, "changeover switch": 10, dumsor: 7, generator: 6, burn: 2, "burning smell": 6,
  },
  tiling: {
    tiler: 10, tiling: 10, tile: 10, grout: 8, regrout: 9, floor: 5, "floor tile": 10, "wall tile": 10, backsplash: 9, porcelain: 8, ceramic: 7, terrazzo: 8,
    paver: 7, paving: 6, "loose tile": 10, crack: 3, chip: 3, bathroom: 2, kitchen: 1, veranda: 3, porch: 3, "bathroom floor": 6, "kitchen floor": 6,
  },
  cleaning: {
    cleaner: 10, cleaning: 10, "house help": 9, househelp: 9, clean: 9, "deep clean": 10, housekeeping: 9, maid: 8, dust: 6, dirt: 5, mop: 7, sweep: 6, vacuum: 7, scrub: 6, stain: 5,
    sofa: 5, carpet: 5, rug: 5, upholstery: 7, "post construction": 8, "move out": 6, "end of tenancy": 8, window: 3, mould: 3, "office clean": 9, tidy: 4, mess: 4,
    grease: 7, "kitchen grease": 9, "move in clean": 12, "move out clean": 12, "after party": 7, "sofa clean": 10,
  },
  maintenance: {
    handyman: 9, maintenance: 10, "home maintenance": 10, "general repair": 9, "odd job": 9, "door lock": 6, lock: 4, hinge: 6, squeak: 5, "ceiling board": 6,
    "door handle": 6, latch: 5, "small job": 6, "small fix": 9, "small repair": 9, leak: 1, socket: 1, door: 2, ceiling: 2,
  },
  painting: {
    painter: 10, painting: 10, paint: 10, repaint: 10, emulsion: 8, primer: 7, varnish: 5, coat: 3, "peeling paint": 10, peel: 5, flake: 4, color: 4,
    wall: 3, "wall paint": 10, fence: 2, graffiti: 6, "exterior paint": 10, "interior paint": 10, mould: 2,
    damp: 5, "damp wall": 9, "water stain": 6, "exterior wall": 8, "interior wall": 7, skim: 9, "skim coat": 10, screed: 5,
  },
  carpentry: {
    carpenter: 10, carpentry: 10, joinery: 9, wood: 8, wooden: 8, timber: 8, plank: 6, door: 5, wardrobe: 8, cabinet: 8, "kitchen cabinet": 10, cupboard: 8, drawer: 7,
    shelf: 4, table: 5, chair: 5, "furniture repair": 9, "door frame": 8, "window frame": 7, ceiling: 3, termite: 1, "built in": 6, bed: 3,
    hinge: 3, "squeaky bed": 9, "bed frame repair": 9, "wooden door": 10,
  },
  air_conditioning: {
    aircon: 10, "air conditioning": 10, "air conditioner": 10, "air con": 10, "split unit": 9, "not cooling": 7, cool: 5, cooling: 5, "gas refill": 9, regas: 9,
    compressor: 7, "ac technician": 10, "ac service": 10, condenser: 7, hvac: 9, "warm air": 6, freon: 8, "air condition": 10, "aircon leak": 10,
  },
  appliance_repair: {
    appliance: 10, fridge: 9, freezer: 9, "deep freezer": 10, "washing machine": 10, washer: 6, dryer: 6, microwave: 9, cooker: 8, "gas cooker": 9, oven: 8,
    stove: 7, blender: 8, kettle: 7, television: 7, "water dispenser": 9, dispenser: 6, toaster: 7, "not cooling": 3, cool: 1, "ice maker": 8,
    "pressing iron": 10, "not cold": 4, "gas leak": 6,
  },
  gardening: {
    gardener: 10, gardening: 10, garden: 9, landscaping: 10, landscape: 9, lawn: 9, grass: 8, mow: 9, lawnmower: 9, hedge: 9, trim: 6, prune: 8, weed: 8,
    overgrow: 9, edge: 5, edging: 7, bush: 6, shrub: 7, tree: 5, plant: 6, flower: 6, compound: 4, yard: 5, palm: 5, soil: 5, "cut grass": 10,
    "garden maintenance": 12, "compound clean": 10, "clear compound": 10, "tall grass": 10, "grass cutting": 10, cutlass: 7, weedicide: 7,
  },
  moving: {
    mover: 10, moving: 9, move: 7, relocation: 10, relocate: 10, removal: 9, "moving house": 10, "house move": 10, pack: 6, packing: 7, unpack: 6,
    truck: 6, van: 5, transport: 6, shift: 4, box: 3, "office move": 10, haul: 6,
  },
  pest_control: {
    // The pest is the problem wherever it lives: it outweighs the place ("termites in the roof").
    pest: 10, "pest control": 10, exterminator: 10, fumigation: 10, fumigate: 10, termite: 14, cockroach: 14, roach: 14, "bed bug": 14, bedbug: 14, mosquito: 13,
    rat: 14, mouse: 13, rodent: 14, ant: 7, snake: 7, flea: 8, insect: 7, bug: 6, lizard: 5, infestation: 9, spray: 3, nest: 4, wasp: 8, bee: 6,
  },
  security: {
    security: 9, cctv: 10, camera: 7, "security camera": 10, alarm: 9, "burglar alarm": 10, intercom: 9, "electric fence": 10, "gate motor": 9, "access control": 10,
    doorbell: 7, "video doorbell": 9, "smart lock": 8, "razor wire": 9, "motion sensor": 9, surveillance: 9, sensor: 4,
  },
  welding: {
    welder: 10, welding: 10, weld: 10, metalwork: 10, metal: 7, steel: 7, "burglar proof": 10, "burglar bar": 10, gate: 6, "iron gate": 10, "metal gate": 10,
    railing: 8, rail: 5, fabrication: 9, fabricate: 9, grill: 6, rust: 4, balcony: 3, "window bar": 9, "metal door": 8,
  },
  interior_design: {
    "interior design": 10, "interior decoration": 10, interior: 7, decorator: 10, decor: 9, decorate: 9, decoration: 9, design: 5, curtain: 6, blind: 6,
    wallpaper: 8, furnish: 7, makeover: 8, styling: 6, "colour scheme": 8, "color scheme": 8, cushion: 5, rug: 1,
  },
  roofing: {
    roofer: 10, roofing: 10, roof: 8, "leaking roof": 10, "roof leak": 10, gutter: 8, downpipe: 7, fascia: 7, "roof sheet": 10, sheet: 3, shingle: 8, rafter: 7,
    truss: 7, "ceiling stain": 5, "water stain": 3, aluminium: 3, slate: 6, "rain coming in": 8, leak: 3,
  },
  handyman: {
    "furniture assembly": 10, assemble: 12, assembly: 12, "flat pack": 10, flatpack: 10, ikea: 9, mount: 7, "tv mount": 10, "mount tv": 10, "wall mount": 9,
    bracket: 7, "curtain rod": 9, "curtain rail": 8, "bed frame": 8, "hang picture": 9, install: 3, installation: 3, "put together": 9, shelf: 5, "furniture installer": 10,
  },
  laundry: {
    laundry: 10, wash: 5, "wash clothes": 10, washing: 3, iron: 6, ironing: 9, clothes: 8, "dry clean": 10, "dry cleaning": 10, starch: 8, fold: 5,
    bedsheet: 7, duvet: 6, uniform: 5, "laundry specialist": 10, garment: 7,
  },
  beauty: {
    beauty: 9, hair: 9, hairdresser: 10, braid: 10, braiding: 10, cornrow: 10, weave: 9, wig: 8, "hair do": 9, makeup: 10, "make up": 10, nail: 9, manicure: 10,
    pedicure: 10, barber: 10, haircut: 10, shave: 7, lash: 9, eyelash: 9, facial: 9, massage: 8, grooming: 8, salon: 8, "bridal makeup": 10,
  },
  photography: {
    photographer: 10, photography: 10, photo: 9, videographer: 10, videography: 10, video: 7, shoot: 6, "photo shoot": 10, wedding: 6, outdooring: 7,
    portrait: 8, drone: 7, "event coverage": 10, camera: 2, film: 5, birthday: 3, graduation: 4, headshot: 9,
  },
};

interface Term { stems: string[]; weights: Partial<Record<ServiceId, number>> }
const SINGLE = new Map<string, Partial<Record<ServiceId, number>>>();
const PHRASES: Term[] = [];
(function build() {
  const add = (text: string, service: ServiceId, weight: number) => {
    const stems = tokens(text).map(stem);
    if (stems.length === 1) {
      const entry = SINGLE.get(stems[0]) ?? {};
      entry[service] = Math.max(entry[service] ?? 0, weight);
      SINGLE.set(stems[0], entry);
      return;
    }
    const key = stems.join(" ");
    let phrase = PHRASES.find((p) => p.stems.join(" ") === key);
    if (!phrase) { phrase = { stems, weights: {} }; PHRASES.push(phrase); }
    phrase.weights[service] = Math.max(phrase.weights[service] ?? 0, weight);
  };
  for (const [service, terms] of Object.entries(VOCABULARY) as [ServiceId, Record<string, number>][]) {
    for (const [text, weight] of Object.entries(terms)) add(text, service, weight);
    // The labels customers see on Siesie always count as the trade itself.
    add(SERVICES[service].label, service, 10);
    add(SERVICES[service].worker, service, 10);
  }
  PHRASES.sort((a, b) => b.stems.length - a.stems.length);
})();

/** Edit distance, for forgiving small typos ("plumer", "electrition"). */
function distance(a: string, b: string, limit: number) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > limit) return limit + 1;
    prev = cur;
  }
  return prev[b.length];
}
/** The vocabulary word a misspelling most likely meant, if one is close enough. */
function nearest(word: string) {
  if (word.length < 5) return null;
  const limit = word.length >= 9 ? 2 : 1;
  let found: string | null = null;
  let best = limit + 1;
  for (const known of SINGLE.keys()) {
    if (known.length < 4 || known[0] !== word[0]) continue;
    // Two letters off only when the start agrees for a good stretch (electrition → electrician,
    // but never renovation → relocation).
    let common = 0;
    while (common < word.length && word[common] === known[common]) common++;
    if (common < (limit === 2 ? 5 : 2)) continue;
    const d = distance(word, known, limit);
    if (d < best) { best = d; found = known; }
  }
  return found;
}

// ── Reading a query ────────────────────────────────────────────────────────

export interface ServiceMatch { service: ServiceId; score: number }
export interface QueryReading {
  /** The words as typed, trimmed. */
  text: string;
  /** Services the words point to, strongest first. */
  candidates: ServiceMatch[];
  /** The one service the query is clearly about, or null when it's unclear or about none. */
  service: ServiceId | null;
  /** Two services both fit ("leak": plumbing or roofing): offer both. */
  ambiguous: boolean;
  /** A neighbourhood named in the query ("plumber in Osu"). */
  area: string | null;
  /** Words that point to no service: names, places or details, matched against profiles. */
  rest: string[];
  /** The words that decided the service, as typed, for the indicator. */
  matchedWords: string[];
  /** Words were corrected ("plumer" read as "plumber"). */
  corrected: boolean;
}

const AREA_TOKENS = AREAS.map((area) => ({ area, stems: tokens(area).map(stem) })).sort((a, b) => b.stems.length - a.stems.length);
const CONFIDENT = 5;

export function readQuery(query: string): QueryReading {
  const text = query.trim();
  const raw = tokens(text);
  const stems = raw.map(stem);
  const used = new Array(stems.length).fill(false);
  const scores = new Map<ServiceId, number>();
  const matched: number[] = [];
  let corrected = false;
  const credit = (weights: Partial<Record<ServiceId, number>>) => {
    for (const [s, w] of Object.entries(weights) as [ServiceId, number][]) scores.set(s, (scores.get(s) ?? 0) + w);
  };
  const at = (seq: string[], i: number) => seq.every((s, k) => stems[i + k] === s && !used[i + k]);

  let area: string | null = null;
  for (const a of AREA_TOKENS) {
    for (let i = 0; i + a.stems.length <= stems.length; i++) {
      if (at(a.stems, i)) { area ??= a.area; a.stems.forEach((_, k) => (used[i + k] = true)); }
    }
  }
  // Phrases first ("iron gate" is welding, not ironing), longest first; their words are spent.
  for (const phrase of PHRASES) {
    for (let i = 0; i + phrase.stems.length <= stems.length; i++) {
      if (!at(phrase.stems, i)) continue;
      credit(phrase.weights);
      phrase.stems.forEach((_, k) => { used[i + k] = true; matched.push(i + k); });
    }
  }
  const rest: string[] = [];
  stems.forEach((s, i) => {
    if (used[i]) return;
    if (FILLER.has(s) || /^\d+$/.test(s)) { used[i] = true; return; }
    let weights = SINGLE.get(s);
    if (!weights) {
      const guess = nearest(s);
      if (guess) { weights = Object.fromEntries(Object.entries(SINGLE.get(guess)!).map(([k, v]) => [k, v * 0.8])); corrected = true; }
    }
    if (weights) { credit(weights); used[i] = true; matched.push(i); }
    else rest.push(raw[i]);
  });

  const candidates = [...scores.entries()].map(([service, score]) => ({ service, score })).filter((c) => c.score > 0).sort((a, b) => b.score - a.score);
  const [top, second] = candidates;
  const clear = !!top && top.score >= CONFIDENT && (!second || top.score >= second.score * 1.5 || top.score - second.score >= 4);
  const ambiguous = !!top && !clear && !!second && second.score >= Math.min(CONFIDENT, top.score) * 0.6;
  return {
    text,
    candidates: candidates.filter((c) => c.score >= (top?.score ?? 0) * 0.34).slice(0, 4),
    service: clear ? top.service : null,
    ambiguous,
    area,
    rest,
    matchedWords: [...new Set(matched)].sort((a, b) => a - b).map((i) => raw[i]),
    corrected,
  };
}

/** Whole words people may be halfway through typing, the most telling first ("overg" → "overgrow"). */
const COMPLETIONS: string[] = (() => {
  const best = new Map<string, number>();
  for (const [service, terms] of Object.entries(VOCABULARY) as [ServiceId, Record<string, number>][]) {
    const all: Record<string, number> = { ...terms, [SERVICES[service].label]: 10, [SERVICES[service].worker]: 10 };
    for (const [text, weight] of Object.entries(all)) {
      for (const word of tokens(text)) {
        if (word.length < 4 || FILLER.has(stem(word))) continue;
        best.set(word, Math.max(best.get(word) ?? 0, weight));
      }
    }
  }
  return [...best.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).map(([word]) => word);
})();

/**
 * readQuery for words still being typed: an unfinished last word ("leaki", "overg", "electri")
 * is completed to the likeliest trade word first, so suggestions keep up with the typing.
 * Finished words, filler, names and places are read exactly as they are.
 */
export function readAsTyped(text: string): QueryReading {
  const reading = readQuery(text);
  if (/\s$/.test(text)) return reading;
  const words = tokens(text);
  const last = words.at(-1);
  if (!last || last.length < 3 || /^\d/.test(last)) return reading;
  const lastStem = stem(last);
  if (SINGLE.has(lastStem) || FILLER.has(lastStem)) return reading;
  const word = COMPLETIONS.find((w) => w.startsWith(last));
  if (!word) return reading;
  return { ...readQuery([...words.slice(0, -1), word].join(" ")), text: reading.text };
}

// ── Ranking pros ───────────────────────────────────────────────────────────

type Searchable = Pick<Worker, "id" | "name" | "bio" | "services" | "baseArea" | "areas">;
/**
 * How a pro fits the words, coarsest first: 3 the customer named them, 2 they lead with the
 * trade asked for, 1 they offer it as a side line, 0 only their profile mentions the words.
 */
export type MatchTier = 0 | 1 | 2 | 3;
export interface RankedWorker<W extends Searchable = Searchable> {
  worker: W; score: number; service: ServiceId | null; nameMatch: boolean;
  tier: MatchTier;
  /** How many of the customer's words the pro's own profile mentions ("water heaters"). */
  mentions: number;
}

const profileStems = (w: Searchable) => new Set(tokens([w.bio, w.baseArea, ...w.areas, ...w.services.flatMap((s) => [SERVICES[s].label, SERVICES[s].worker, ...SERVICES[s].examples])].join(" ")).map(stem));
const nameStems = (w: Searchable) => new Set(tokens(w.name).map(stem));

/**
 * Which pros fit a query, and how well. With a clear service, only pros who offer it; with
 * two close ones, pros of either; with none, a plain match on names, places and profiles.
 * An explicit service (the customer picked it) always narrows the list.
 */
export function rankWorkers<W extends Searchable>(workers: W[], reading: QueryReading, chosen?: ServiceId | null): RankedWorker<W>[] {
  const services = chosen ? [{ service: chosen, score: 10 }] : reading.service ? reading.candidates.filter((c) => c.service === reading.service) : reading.candidates;
  const words = tokens(reading.text).map(stem).filter((s) => !FILLER.has(s));
  const restStems = reading.rest.map(stem);
  const ranked: RankedWorker<W>[] = [];
  for (const worker of workers) {
    const names = nameStems(worker);
    const nameMatch = restStems.length > 0 && restStems.every((s) => names.has(s));
    const offered = services.filter((c) => worker.services.includes(c.service));
    if (chosen && !worker.services.includes(chosen)) continue;
    let score = 0;
    let service: ServiceId | null = null;
    let tier: MatchTier = 0;
    if (services.length) {
      if (!offered.length && !nameMatch) continue;
      // The trade they lead with counts most; a side line still counts.
      for (const c of offered) {
        const lead = worker.services[0] === c.service;
        const s = c.score * (lead ? 1 : 0.8);
        if (s > score) { score = s; service = c.service; }
        tier = Math.max(tier, lead ? 2 : 1) as MatchTier;
      }
    } else if (words.length) {
      // No trade in the words: everything left must appear in the name or profile.
      const profile = profileStems(worker);
      const left = restStems.length ? restStems : words;
      if (!left.every((s) => names.has(s) || profile.has(s))) continue;
      score = 5;
    }
    if (nameMatch) { score += 40; tier = 3; }
    // Profiles that mention the problem itself ("water heaters", "porch tiles") rank higher.
    const profile = profileStems(worker);
    const mentions = words.filter((s) => profile.has(s)).length;
    score += Math.min(6, mentions * 1.5);
    if (reading.area && (worker.baseArea === reading.area || worker.areas.includes(reading.area))) score += 8;
    ranked.push({ worker, score, service: service ?? chosen ?? null, nameMatch, tier, mentions });
  }
  return ranked.sort((a, b) => b.score - a.score);
}

// ── Ordering: what they asked for, then where, then trust, then who's free ─────

/** Where a pro stands relative to the customer: 2 serves their neighbourhood, 1 works nearby, 0 neither (or no place given). */
export function localness(coversTarget: boolean, distanceKm: number | null, hasTarget: boolean): 0 | 1 | 2 {
  if (!hasTarget) return 0;
  if (coversTarget) return 2;
  return distanceKm !== null && distanceKm <= 10 ? 1 : 0;
}

/**
 * Trust from real records only: the average rating weighed against how many reviews it rests
 * on (a single five-star review doesn't outrank forty good ones), plus finished jobs. A pro with
 * no reviews yet sits at the neutral middle. Used for ordering, never shown as a rating.
 */
export function trustScore(rating: number | null, reviews: number, jobsDone: number) {
  const PRIOR = 4.2, WEIGHT = 2;
  const average = rating === null || reviews === 0 ? PRIOR : (rating * reviews + PRIOR * WEIGHT) / (reviews + WEIGHT);
  return average + Math.min(jobsDone, 40) / 80;
}

export interface RelevanceFacts {
  tier: MatchTier; mentions: number; score: number;
  local: 0 | 1 | 2; trust: number;
  /** 2 online now, 1 works today, 0 not today. */
  availability: 0 | 1 | 2;
  distanceKm: number | null;
}
/**
 * "Best match" order. Intent first (named, then the trade they lead with, then a side line,
 * then a profile mention), then the neighbourhood, then whether their profile mentions the
 * problem, then trust, then who is free soonest, then distance.
 */
export function compareRelevance(a: RelevanceFacts, b: RelevanceFacts) {
  return b.tier - a.tier
    || b.local - a.local
    || Math.min(b.mentions, 3) - Math.min(a.mentions, 3)
    || b.trust - a.trust
    || b.availability - a.availability
    || b.score - a.score
    || (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999);
}

// ── Suggestions, places and logging ─────────────────────────────────────────

/** Shown when the search box is empty: the problems people bring most, in their words. */
export const SUGGESTED_PROBLEMS = ["Leaking pipes", "Deep cleaning", "AC not cooling", "Overgrown edges", "Socket sparking", "Cracked tiles"];

/** The city a neighbourhood belongs to, for "nearby areas in Accra". */
export function cityOf(area: string): "Accra" | "Tema" | "Kumasi" {
  if (/^kumasi/i.test(area)) return "Kumasi";
  if (/^(tema|ashaiman)/i.test(area)) return "Tema";
  return "Accra";
}

/**
 * What a search looks like once it is safe to keep: lower case, no email addresses, no phone
 * or account numbers, single spaces, 120 characters at most. Empty means nothing worth keeping.
 * The database applies the same rule; this keeps such details from leaving the browser at all.
 */
export function anonymizeQuery(text: string) {
  return text.toLowerCase()
    .replace(/\S+@\S+/g, " ")
    .replace(/\+?\d[\d\s-]{5,}\d/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, 120).trim();
}

/** "leaking pipes" → "Leaking pipes": a booking title from what the customer typed. */
export const titleFrom = (text: string) => {
  const t = text.trim().replace(/\s+/g, " ").slice(0, 120);
  return t ? t[0].toUpperCase() + t.slice(1) : "";
};
