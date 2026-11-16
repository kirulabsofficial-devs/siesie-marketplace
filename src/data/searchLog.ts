import { SERVICE_IDS } from "../config";
import { anonymizeQuery } from "../lib/serviceSearch";
import { LIVE_BACKEND } from "./runtime";
import { rpc } from "./supabaseStore";
import type { ServiceId } from "./types";

/*
 * What customers search for, kept anonymously so admins can see demand and where more pros
 * are needed. A row is the words (with emails and phone numbers stripped), the service they
 * matched, the neighbourhood and how many pros were shown: no account, no device. Live builds
 * send it to siesie_log_search(); the prototype keeps it in this browser.
 */

export interface SearchLogEntry { query: string; service: ServiceId | null; area: string | null; results: number }
interface StoredRow { query: string | null; service: ServiceId | null; area: string | null; results: number; at: string }

const KEY = "siesie.searches.v1";
const sent = new Set<string>();

/** Records one settled search, once per session for the same words, place and outcome. Never throws. */
export function logSearch(entry: SearchLogEntry) {
  const query = anonymizeQuery(entry.query);
  if (!query && !entry.service) return;
  const results = Math.max(0, Math.min(10_000, Math.round(entry.results)));
  const key = [query, entry.service ?? "", entry.area ?? "", results === 0 ? "none" : "some"].join("|");
  if (sent.has(key)) return;
  sent.add(key);
  const row = { query: query || null, service: entry.service, area: entry.area || null, results };
  if (LIVE_BACKEND) {
    void rpc("siesie_log_search", { input: row }).catch(() => { /* telemetry never gets in the way */ });
    return;
  }
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]") as StoredRow[];
    list.push({ ...row, at: new Date().toISOString() });
    localStorage.setItem(KEY, JSON.stringify(list.slice(-500)));
  } catch { /* storage may be disabled */ }
}

export interface SearchInsights {
  days: number; total: number; zero: number;
  queries: { query: string; count: number; zero: number; service: ServiceId | null }[];
  unmet: { query: string | null; service: ServiceId | null; area: string | null; count: number }[];
  services: { service: ServiceId; count: number; zero: number }[];
  areas: { area: string; count: number }[];
}

/** The same summary siesie_search_insights() returns, from rows held in the browser. */
export function summarizeSearches(rows: StoredRow[], days: number, now = Date.now()): SearchInsights {
  const recent = rows.filter((r) => now - Date.parse(r.at) <= days * 86_400_000);
  const tally = <K extends string>(list: StoredRow[], keyOf: (r: StoredRow) => K | null) => {
    const m = new Map<K, StoredRow[]>();
    for (const r of list) { const k = keyOf(r); if (k !== null) m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length || String(a[0]).localeCompare(String(b[0])));
  };
  const zeroRows = recent.filter((r) => r.results === 0);
  const commonest = (list: StoredRow[]) => tally(list, (r) => r.service)[0]?.[0] ?? null;
  return {
    days,
    total: recent.length,
    zero: zeroRows.length,
    queries: tally(recent, (r) => r.query).slice(0, 15).map(([query, list]) => ({ query, count: list.length, zero: list.filter((r) => r.results === 0).length, service: commonest(list) })),
    unmet: tally(zeroRows, (r) => JSON.stringify([r.query, r.service, r.area])).slice(0, 15).map(([key, list]) => {
      const [query, service, area] = JSON.parse(key) as [string | null, ServiceId | null, string | null];
      return { query, service, area, count: list.length };
    }),
    services: tally(recent, (r) => (r.service && SERVICE_IDS.includes(r.service) ? r.service : null)).map(([service, list]) => ({ service, count: list.length, zero: list.filter((r) => r.results === 0).length })),
    areas: tally(zeroRows, (r) => r.area).slice(0, 12).map(([area, list]) => ({ area, count: list.length })),
  };
}

/** For admins: what customers searched for over the last `days` days. */
export async function searchInsights(days = 30): Promise<SearchInsights> {
  if (LIVE_BACKEND) return rpc<SearchInsights>("siesie_search_insights", { days });
  let rows: StoredRow[] = [];
  try { rows = JSON.parse(localStorage.getItem(KEY) ?? "[]") as StoredRow[]; } catch { /* storage may be disabled */ }
  return summarizeSearches(rows, days);
}
