import { createClient } from "npm:@supabase/supabase-js@2.116.0";
import { paystackApi, PaystackError, type Deps } from "./payments.ts";
import type { AlertConfig, AlertDeps } from "./alerts.ts";
import type { FileDeps } from "./files.ts";
import type { PushDeps } from "./push.ts";
import type { VoiceDeps } from "./voice.ts";
import { SUPPORT_EMAIL, type MailConfig, type MailDeps } from "./mail/outbox.ts";
import { listedOrigins, originAllowed } from "./origin.ts";
import { explainDbError } from "./errors.ts";


// Secrets live in Edge Function secrets, never in VITE_ variables:
//   PAYSTACK_SECRET_KEY  sk_test_… or sk_live_…
//   SITE_ORIGINS         comma-separated origins allowed to call from a browser
//   SIESIE_CRON_SECRET   shared with the pg_cron job in supabase/cron.sql
//   Admin alerts (optional): RESEND_API_KEY, ALERT_EMAIL_FROM, ARKESEL_API_KEY, ARKESEL_SENDER_ID
//   Feedback assistant (optional): ANTHROPIC_API_KEY. Without it, keyword rules read written answers.
//   Push notifications: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (base64url), VAPID_SUBJECT (optional, mailto: or https:)

export class ConfigError extends Error {}
export class DbError extends Error {
  forbidden: boolean;
  /** A fault on our side (not something the person can correct), answered with a 500. */
  internal: boolean;
  constructor(message: string, forbidden: boolean, internal = false) {
    super(message);
    this.forbidden = forbidden;
    this.internal = internal;
  }
}

/**
 * Only messages our SQL functions raise on purpose reach the browser. Anything else (a
 * constraint, a cast, a timeout) is logged here and replaced with wording a person can act on.
 */
export function dbError(error: { message: string; code?: string }): DbError {
  const explained = explainDbError(error);
  if (explained.internal) console.error("Database error:", error.code, error.message);
  return new DbError(explained.message, explained.forbidden, explained.internal);
}

/** A Supabase client with the service role key, for Edge Functions only. */
export const service = () =>
  createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });

export function paymentDeps(): Deps {
  const secret = Deno.env.get("PAYSTACK_SECRET_KEY");
  if (!secret) throw new ConfigError("PAYSTACK_SECRET_KEY is not set.");
  const client = service();
  return {
    rpc: async (action, input) => {
      const { data, error } = await client.rpc("siesie_payments", { action, input });
      if (error) throw dbError(error);
      return data;
    },
    paystack: paystackApi(secret),
    log: (message) => console.error(message),
  };
}

/**
 * Per-key cooldown kept in the database (`siesie_throttle`), so it holds across function
 * instances. Returns true when the caller may go ahead. It fails open: a limiter that is
 * missing or broken must never be the reason a payment or payout is held up.
 */
export async function allowedNow(key: string, seconds: number): Promise<boolean> {
  try {
    const { data, error } = await service().rpc("siesie_throttle", { throttle_key: key, window_seconds: seconds });
    if (error) { console.error("Rate limiter unavailable:", error.code, error.message); return true; }
    return data !== false;
  } catch (error) {
    console.error("Rate limiter unavailable:", error);
    return true;
  }
}

/** The site's public address: the first https origin in SITE_ORIGINS. */
const siteUrl = () => listedOrigins(Deno.env.get("SITE_ORIGINS")).find((s) => s.startsWith("https://")) || "https://siesie.app";

/** Customer and pro emails + Arkesel SMS. */
export function mailConfig(): MailConfig {
  return {
    resendKey: Deno.env.get("RESEND_API_KEY") || undefined,
    from: Deno.env.get("MAIL_FROM") || "Siesie <hello@siesie.app>",
    replyTo: Deno.env.get("MAIL_REPLY_TO") || SUPPORT_EMAIL,
    site: siteUrl(),
    arkeselKey: Deno.env.get("ARKESEL_API_KEY") || undefined,
    smsSender: Deno.env.get("ARKESEL_SENDER_ID") || "Siesie",
  };
}

export function mailDeps(): MailDeps {
  const client = service();
  return {
    rpc: async (action, input) => {
      const { data, error } = await client.rpc("siesie_mail", { action, input });
      if (error) throw dbError(error);
      return data;
    },
    log: (message) => console.error(message),
  };
}

/** Admin alert settings. Each channel is off until its key is set. */
export function alertConfig(): AlertConfig {
  return {
    siteUrl: siteUrl(),
    resendKey: Deno.env.get("RESEND_API_KEY") || undefined,
    emailFrom: Deno.env.get("ALERT_EMAIL_FROM") || "Siesie <alerts@siesie.app>",
    arkeselKey: Deno.env.get("ARKESEL_API_KEY") || undefined,
    smsSender: Deno.env.get("ARKESEL_SENDER_ID") || "Siesie",
  };
}

export function alertDeps(): AlertDeps {
  const client = service();
  return {
    rpc: async (action, input) => {
      const { data, error } = await client.rpc("siesie_alerts", { action, input });
      if (error) throw dbError(error);
      return data;
    },
    log: (message) => console.error(message),
  };
}

/** Makes queued phone calls through Arkesel (siesie-push). Off until ARKESEL_API_KEY is set. */
export function voiceDeps(): VoiceDeps {
  const client = service();
  return {
    rpc: async (action, input) => {
      const { data, error } = await client.rpc("siesie_push_queue", { action, input });
      if (error) throw dbError(error);
      return data;
    },
    fetch: (input, init) => fetch(input, init),
    arkeselKey: Deno.env.get("ARKESEL_API_KEY")?.trim() || undefined,
    site: siteUrl(),
    log: (message) => console.error(message),
  };
}

/** Sends queued push notifications (siesie-push). The public key is the one the app subscribes with. */
export function pushDeps(): PushDeps {
  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY")?.trim();
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY")?.trim();
  if (!publicKey || !privateKey) throw new ConfigError("Push notifications are not set up: set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.");
  const client = service();
  return {
    rpc: async (action, input) => {
      const { data, error } = await client.rpc("siesie_push_queue", { action, input });
      if (error) throw dbError(error);
      return data;
    },
    fetch: (input, init) => fetch(input, init),
    vapid: { publicKey, privateKey, subject: Deno.env.get("VAPID_SUBJECT")?.trim() || `mailto:${SUPPORT_EMAIL}` },
    log: (message) => console.error(message),
  };
}

/** Deletes ID check files once an admin has decided (siesie-files). */
export function fileDeps(): FileDeps {
  const client = service();
  return {
    rpc: async (action, input) => {
      const { data, error } = await client.rpc("siesie_file_queue", { action, input });
      if (error) throw dbError(error);
      return data;
    },
    remove: async (bucket, paths) => {
      const { error } = await client.storage.from(bucket).remove(paths);
      return error ? { error: error.message } : {};
    },
    log: (message) => console.error(message),
  };
}

export async function userFrom(req: Request) {
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  const { data, error } = await service().auth.getUser(authorization.slice(7));
  return error ? null : data.user;
}

export function browserHeaders(req: Request) {
  const origin = req.headers.get("Origin") || "";
  const allowed = originAllowed(origin, listedOrigins(Deno.env.get("SITE_ORIGINS")));
  const headers = {
    "Content-Type": "application/json", "Cache-Control": "no-store", "Vary": "Origin",
    "Access-Control-Allow-Origin": allowed ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
  return { origin, allowed, headers };
}

export async function readJson(req: Request, maxLength: number): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > maxLength) throw new DbError("Request is too large.", false);
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    throw new DbError("Send a JSON request.", false);
  }
}

export function sameSecret(given: string | null, expected: string) {
  if (!given || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/** Turns an error into a reply a customer or admin can act on. No money moved unless the reply says so. */
export function failure(error: unknown, headers: Record<string, string>) {
  const reply = (status: number, message: string) => Response.json({ error: message }, { status, headers });
  if (error instanceof DbError) return reply(error.forbidden ? 403 : error.internal ? 500 : 400, error.message);
  if (error instanceof ConfigError) return reply(503, "Payments have not been set up yet.");
  if (error instanceof PaystackError) return reply(502, error.ambiguous ? "Paystack did not answer. Please try again in a few minutes." : `Paystack: ${error.message}`);
  console.error(error);
  return reply(500, "Something went wrong. Please try again.");
}
