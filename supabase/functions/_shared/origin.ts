/*
 * Which browser origins may call the Edge Functions. Plain TypeScript with no Deno or
 * npm imports, so tests can run it in Node.
 *
 * SITE_ORIGINS is a comma-separated list of exact origins, for example
 *   https://siesie.app,http://localhost:5178
 * A site reachable both with and without "www." is one site, so listing either form
 * allows both. Without this, calls and payments work on one address and fail on the other.
 */

export function listedOrigins(value: string | undefined | null): string[] {
  return (value || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
}

function wwwTwin(origin: string): string | null {
  const match = /^(https?:\/\/)(www\.)?([^/]+)$/.exec(origin);
  if (!match) return null;
  const host = match[3];
  // Addresses without a domain name (localhost, IPs) have no "www." form.
  if (!host.includes(".") || /^[\d.:[\]]+$/.test(host)) return null;
  return match[2] ? match[1] + host : `${match[1]}www.${host}`;
}

/** True when `origin` is listed, or is the www/non-www form of a listed origin. An empty list allows nothing. */
export function originAllowed(origin: string | undefined | null, listed: string[]): boolean {
  if (!origin) return false;
  if (listed.includes(origin)) return true;
  const twin = wwwTwin(origin);
  return !!twin && listed.includes(twin);
}
