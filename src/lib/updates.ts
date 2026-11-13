/*
 * Pages and the calling code are downloaded as separate files when first needed. After a
 * new release those files have new names, so a tab left open from before the release can
 * ask for one that no longer exists. The cure is to reload once and pick up the new site.
 */

const KEY = "siesie.reloaded-at";

/** True when an error means this tab's code is older than what the server now has. */
export function isStaleCode(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /dynamically imported module|module script failed|unable to preload css/i.test(message);
}

/**
 * Reloads the page to pick up a new release. It never loops: if it already reloaded within
 * the last minute it leaves the page as it is and returns false, so the error stays visible.
 */
export function reloadForUpdate(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY) || 0) < 60_000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    // Without storage a first attempt cannot be told from a loop.
    return false;
  }
  window.location.reload();
  return true;
}
