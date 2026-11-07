/*
 * Sends queued emails. Database triggers queue an email (kind + snapshot) at each key
 * moment of a booking; the siesie-mail Edge Function runs flushEmails straight after
 * (pg_net) and every 5 minutes (pg_cron), so a missed run is picked up later.
 *
 * Each email has an id that doubles as Resend's Idempotency-Key, so a send retried
 * after a timeout is never delivered twice. Failures retry up to 6 times over 3 days;
 * a 4xx answer other than 429 is permanent.
 */
import type { Rpc } from "../payments.ts";
import { renderEmail, type Brand } from "./layout.ts";
import { compose } from "./templates.ts";

// Kept in step with BRAND in src/config.ts.
export const SUPPORT_WHATSAPP = "+233 59 263 6296";
export const SUPPORT_EMAIL = "kirulabsofficial@gmail.com";
/** Links and images both come from the live site. */
export const siesieBrand = (site: string): Brand => ({ site, assets: site, whatsapp: SUPPORT_WHATSAPP, supportEmail: SUPPORT_EMAIL });

export interface MailConfig {
  resendKey?: string;
  /** e.g. "Siesie <hello@siesie.app>"; the domain must be verified in Resend. */
  from: string;
  /** Where replies go. */
  replyTo?: string;
  site: string;
}
export interface MailDeps {
  rpc: Rpc;
  fetch?: typeof fetch;
  log?: (message: string) => void;
  /** Resend allows 2 requests a second by default. Tests pass a no-op. */
  pause?: (ms: number) => Promise<void>;
}
interface Claimed {
  id: string;
  kind: string;
  data: Record<string, unknown>;
  email: string | null;
  name: string | null;
}
interface Result {
  id: string;
  ok?: boolean;
  skipped?: boolean;
  permanent?: boolean;
  providerId?: string;
  error?: string;
}

export class SendError extends Error {
  permanent: boolean;
  constructor(message: string, permanent: boolean) {
    super(message);
    this.permanent = permanent;
  }
}

export async function sendViaResend(
  f: typeof fetch,
  key: string,
  msg: { from: string; to: string; replyTo?: string; subject: string; html: string; text: string; idempotencyKey: string; tag: string },
) {
  let res: Response;
  try {
    res = await f("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": msg.idempotencyKey },
      body: JSON.stringify({
        from: msg.from,
        to: [msg.to],
        ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        tags: [{ name: "kind", value: msg.tag }],
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new SendError("Resend could not be reached.", false);
  }
  const json = (await res.json().catch(() => null)) as { id?: string; message?: string } | null;
  if (!res.ok) throw new SendError(`Resend ${res.status}: ${json?.message ?? "no details"}`.slice(0, 300), res.status >= 400 && res.status < 500 && res.status !== 429);
  return String(json?.id ?? "");
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function flushEmails(deps: MailDeps, config: MailConfig) {
  const summary = { claimed: 0, sent: 0, skipped: 0, retry: 0, failed: 0 };
  if (!config.resendKey) return summary;
  const f = deps.fetch ?? fetch;
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const brand = siesieBrand(config.site);
  const claimed = ((await deps.rpc("claim", { limit: 20 })) ?? []) as Claimed[];
  summary.claimed = claimed.length;
  const results: Result[] = [];
  let sends = 0;
  for (const mail of claimed) {
    if (!mail.email || !EMAIL.test(mail.email)) {
      results.push({ id: mail.id, skipped: true, error: "No email address on the account." });
      summary.skipped++;
      continue;
    }
    const content = compose(mail.kind, mail.data ?? {}, { name: mail.name }, config.site);
    if (!content) {
      results.push({ id: mail.id, permanent: true, error: `No template for ${mail.kind}.` });
      summary.failed++;
      continue;
    }
    const { subject, html, text } = renderEmail(content, brand);
    if (sends++) await pause(600);
    try {
      const providerId = await sendViaResend(f, config.resendKey, { from: config.from, to: mail.email, replyTo: config.replyTo, subject, html, text, idempotencyKey: `siesie-email-${mail.id}`, tag: mail.kind });
      results.push({ id: mail.id, ok: true, providerId });
      summary.sent++;
    } catch (error) {
      const permanent = error instanceof SendError && error.permanent;
      results.push({ id: mail.id, permanent, error: error instanceof Error ? error.message : String(error) });
      if (permanent) summary.failed++;
      else summary.retry++;
      deps.log?.(`Email ${mail.id} (${mail.kind}) ${permanent ? "failed" : "will retry"}: ${error instanceof Error ? error.message : error}`);
    }
  }
  if (results.length) await deps.rpc("finish", { results });
  return summary;
}
