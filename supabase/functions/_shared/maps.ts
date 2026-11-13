/*
 * Finds the Google Maps browser key among the Edge Function secrets. Plain TypeScript
 * with no Deno or npm imports, so tests can run it in Node.
 *
 * A Maps JavaScript key is public by design: the browser needs it to draw the map, and
 * anyone can read it from the page. What protects it is the restriction set on the key
 * in Google Cloud (which websites may use it, and for which APIs), not secrecy. Keeping
 * it in the secrets still helps: it is changed in one place without a rebuild, and it
 * never sits in the repository.
 *
 * Only a secret that is clearly the Maps key is ever returned: its NAME must mention
 * "MAP" and its VALUE must have the shape of a Google API key. No other secret can
 * leave through this, whatever it is called.
 */

/** Google API keys are "AIza" followed by 35 URL-safe characters. */
const GOOGLE_KEY = /^AIza[0-9A-Za-z_-]{35}$/;

/** Names tried first, in order. Any other name containing "MAP" is accepted after them. */
export const PREFERRED_NAMES = ["GOOGLE_MAPS_API_KEY", "GOOGLE_MAPS_KEY", "GOOGLE_MAP_API_KEY", "GOOGLE_MAPS_API", "MAPS_API_KEY"];

export function findMapsKey(env: Record<string, string | undefined>): string | null {
  const usable = (name: string) => {
    const value = (env[name] || "").trim();
    return /MAP/i.test(name) && GOOGLE_KEY.test(value) ? value : null;
  };
  for (const name of PREFERRED_NAMES) {
    const value = usable(name);
    if (value) return value;
  }
  for (const name of Object.keys(env).sort()) {
    const value = usable(name);
    if (value) return value;
  }
  return null;
}
