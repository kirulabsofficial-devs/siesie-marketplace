/*
 * Sign-in and sign-up protections in the browser.
 *
 * The guards that hold against a determined script are on the server: Supabase Auth's per-address
 * rate limits, its password rules and (once configured) CAPTCHA, and the database's checks on every
 * new account. This adds a second layer for people and simple bots: one set of password rules,
 * clean inputs, a honeypot field, a minimum time to fill the form, a growing wait after failed
 * logins, and messages that never reveal whether an email address has an account.
 */

export const PASSWORD_RULES = "Use at least 10 characters, with upper and lower case letters and a number.";

/** Guessable at a glance, whatever the capitals or digits around them. */
const COMMON = ["password", "passw0rd", "qwerty", "123456", "abc123", "letmein", "welcome", "iloveyou", "siesie"];

/** What is wrong with a new password, or null. The same rules are set in Supabase Auth. */
export function passwordProblem(password: string, email = ""): string | null {
  if (password.length < 10) return "Use at least 10 characters for your password.";
  if (password.length > 72) return "Use 72 characters or fewer for your password.";
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) return "Use upper and lower case letters and at least one number in your password.";
  const lower = password.toLowerCase();
  const name = email.split("@")[0]?.toLowerCase() ?? "";
  if (name.length >= 4 && lower.includes(name)) return "Don't use your email address in your password.";
  if (COMMON.some((word) => lower.includes(word))) return "That password is easy to guess. Try a short phrase only you would know.";
  return null;
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
/** A real-looking address: one @, a domain with a dot, nothing exotic, 254 characters at most. */
export const isEmail = (email: string) =>
  email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}$/.test(email);
/** A name as text only: no control characters or angle brackets, single spaces. */
export const cleanName = (name: string) => name.replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim();

export type AuthMode = "login" | "signup" | "forgot" | "reset";

/**
 * A message for a failed request that is useful without being revealing: a failed login is always
 * "Invalid email or password", and a failed sign-up never says the address is already registered.
 */
export function authMessage(error: unknown, mode: AuthMode): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  if (status === 429 || code?.startsWith("over_") || /rate limit|too many|only request this after|for security purposes/i.test(message)) {
    return "Too many attempts. Wait a few minutes, then try again.";
  }
  if (/captcha/i.test(message)) return "We couldn't confirm you're a person. Reload the page and try again.";
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) return "Can't reach Siesie. Check your connection and try again.";
  if (mode === "login") {
    // Only someone with the right password gets this far, so it reveals nothing new.
    if (code === "email_not_confirmed" || /email not confirmed/i.test(message)) return "Confirm your email address first: open the link we sent you, then log in.";
    return "Invalid email or password.";
  }
  if (mode === "reset" && (code === "same_password" || /different from the old/i.test(message))) return "Choose a password you haven't used on Siesie before.";
  if (code === "weak_password" || /weak|pwned|leaked|password should/i.test(message)) return `Choose a stronger password. ${PASSWORD_RULES}`;
  if (mode === "signup") return "We couldn't create your account. Check your details and try again.";
  if (mode === "reset") {
    if (/session|expired|invalid/i.test(message)) return "This reset link has expired. Ask for a new one.";
    return "Your new password couldn't be saved. Ask for a new reset link and try again.";
  }
  return "We couldn't send a reset link just now. Try again in a few minutes.";
}

// ── A growing wait after failed logins, kept in this browser ─────────────────

const KEY = "siesie.auth.failures.v1";
let memory = { failures: 0, until: 0 };
const read = () => { try { return { ...memory, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") } as typeof memory; } catch { return memory; } };
const write = (next: typeof memory) => { memory = next; try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage may be disabled */ } };

/** Milliseconds before this browser may try to log in again; 0 when it may. */
export const loginWait = () => Math.max(0, read().until - Date.now());
/** Three tries freely, then 15 seconds, doubling each time up to 5 minutes. Returns the new wait. */
export function recordLoginFailure() {
  const failures = read().failures + 1;
  const wait = failures <= 3 ? 0 : Math.min(300_000, 15_000 * 2 ** (failures - 4));
  write({ failures, until: Date.now() + wait });
  return wait;
}
export const clearLoginFailures = () => write({ failures: 0, until: 0 });
export const waitText = (ms: number) => (ms >= 60_000 ? `${Math.ceil(ms / 60_000)} minute${ms > 60_000 ? "s" : ""}` : `${Math.ceil(ms / 1000)} seconds`);

// ── Bots ─────────────────────────────────────────────────────────────────────

/** People take a moment to fill a form; scripts don't. Too quick, and the request is held back. */
export const MIN_FILL_MS: Record<AuthMode, number> = { login: 1200, signup: 3000, forgot: 1200, reset: 1200 };
export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
