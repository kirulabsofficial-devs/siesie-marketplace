/*
 * Sends queued emails (Resend) and SMS messages (Arkesel). Database triggers queue a
 * notification (kind + snapshot) at each key moment of a booking, verification, waitlist
 * sign-up, team invite, missed call, or support case; the siesie-mail Edge Function runs
 * flushEmails straight after (pg_net) and every 5 minutes (pg_cron).
 *
 * Each email has an id that doubles as Resend's Idempotency-Key, so a send retried
 * after a timeout is never delivered twice. Failures retry up to 6 times over 3 days;
 * a 4xx answer other than 429 is permanent.
 */
import type { Rpc } from "../payments.ts";
import { ghanaPhone } from "../alerts.ts";
import { renderEmail, type Brand } from "./layout.ts";
import { compose, composeSms } from "./templates.ts";

// Kept in step with BRAND in src/config.ts.
export const SUPPORT_WHATSAPP = "+233 59 263 6296";
export const SUPPORT_EMAIL = "support@siesie.app";
/** Links and images both come from the live site. */
export const siesieBrand = (site: string): Brand => ({ site, assets: site, whatsapp: SUPPORT_WHATSAPP, supportEmail: SUPPORT_EMAIL });

export interface MailConfig {
  resendKey?: string;
  /** e.g. "Siesie <hello@siesie.app>"; the domain must be verified in Resend. */
  from: string;
  /** Where replies go. */
  replyTo?: string;
  site: string;
  /** Optional Arkesel API key for transactional SMS delivery alongside emails. */
  arkeselKey?: string;
  /** Arkesel sender ID (up to 11 chars, defaults to "Siesie"). */
  smsSender?: string;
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
  phone?: string | null;
  name: string | null;
  emailSent?: boolean;
}
interface Result {
  id: string;
  ok?: boolean;
  skipped?: boolean;
  permanent?: boolean;
  providerId?: string;
  error?: string;
  smsOk?: boolean;
  smsRetry?: boolean;
  smsProviderId?: string;
  smsError?: string;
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
        subject: msg.subject.replace(/[\r\n]+/g, " ").trim(),
        html: msg.html,
        text: msg.text,
        tags: [{ name: "kind", value: msg.tag }],
      }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new SendError("Resend could not be reached.", false);
  }
  const json = (await res.json().catch(() => null)) as { id?: string; message?: string } | null;
  if (!res.ok) throw new SendError(`Resend ${res.status}: ${json?.message ?? "no details"}`.slice(0, 300), res.status >= 400 && res.status < 500 && res.status !== 429);
  return String(json?.id ?? "");
}

export async function sendSmsViaArkesel(
  f: typeof fetch,
  key: string,
  sender: string,
  to: string,
  message: string,
): Promise<string> {
  let res: Response;
  try {
    res = await f("https://sms.arkesel.com/api/v2/sms/send", {
      method: "POST",
      headers: {
        "api-key": key.trim(),
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        sender: (sender || "Siesie").trim().slice(0, 11),
        message,
        recipients: [to],
      }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (err) {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    throw new SendError(`Arkesel could not be reached (${detail}).`.slice(0, 300), false);
  }
  const json = (await res.json().catch(() => null)) as {
    status?: string;
    message?: string;
    data?: Array<{ id?: string; recipient?: string }>;
  } | null;
  if (!res.ok || json?.status !== "success") {
    throw new SendError(
      `Arkesel ${res.status}: ${json?.message ?? "no confirmation"}`.slice(0, 300),
      res.status >= 400 && res.status < 500 && res.status !== 429,
    );
  }
  return String(json?.data?.[0]?.id ?? "arkesel_ok");
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function flushEmails(deps: MailDeps, config: MailConfig) {
  const summary = { claimed: 0, sent: 0, skipped: 0, retry: 0, failed: 0 };
  if (!config.resendKey && !config.arkeselKey) return summary;
  const f = deps.fetch ?? fetch;
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const brand = siesieBrand(config.site);
  const claimed = ((await deps.rpc("claim", { limit: 20 })) ?? []) as Claimed[];
  summary.claimed = claimed.length;
  const results: Result[] = [];
  let sends = 0;

  for (const mail of claimed) {
    const hasEmail = Boolean(config.resendKey && mail.email && EMAIL.test(mail.email));
    const phone = config.arkeselKey ? ghanaPhone(mail.phone) : null;

    if (!hasEmail && !phone) {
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

    const resItem: Result = { id: mail.id };
    let emailDelivered = Boolean(mail.emailSent);
    let emailPermanent = false;

    if (!emailDelivered && hasEmail && config.resendKey && mail.email) {
      const { subject, html, text } = renderEmail(content, brand);
      if (sends++) await pause(600);
      try {
        const providerId = await sendViaResend(f, config.resendKey, {
          from: config.from,
          to: mail.email,
          replyTo: config.replyTo,
          subject,
          html,
          text,
          idempotencyKey: `siesie-email-${mail.id}`,
          tag: mail.kind,
        });
        resItem.ok = true;
        resItem.providerId = providerId;
        emailDelivered = true;
      } catch (error) {
        emailPermanent = error instanceof SendError && error.permanent;
        resItem.permanent = emailPermanent;
        resItem.error = error instanceof Error ? error.message : String(error);
        deps.log?.(`Email ${mail.id} (${mail.kind}) ${emailPermanent ? "failed" : "will retry"}: ${resItem.error}`);
      }
    }

    let smsDelivered = false;
    if (phone && config.arkeselKey) {
      const smsText = composeSms(mail.kind, mail.data ?? {}, { name: mail.name }, config.site);
      if (smsText) {
        try {
          const smsId = await sendSmsViaArkesel(f, config.arkeselKey, config.smsSender || "Siesie", phone, smsText);
          resItem.smsOk = true;
          resItem.smsProviderId = smsId;
          smsDelivered = true;
        } catch (error) {
          const smsPermanent = error instanceof SendError && error.permanent;
          resItem.smsRetry = !smsPermanent;
          resItem.smsError = error instanceof Error ? error.message : String(error);
          deps.log?.(`SMS ${mail.id} (${mail.kind}) ${smsPermanent ? "failed" : "will retry"}: ${resItem.smsError}`);
        }
      }
    }

    if (emailDelivered || (!hasEmail && smsDelivered)) {
      resItem.ok = true;
      if (!resItem.providerId && resItem.smsProviderId) resItem.providerId = resItem.smsProviderId;
      summary.sent++;
    } else if (!hasEmail && !smsDelivered) {
      resItem.error = resItem.smsError || "SMS delivery failed.";
      summary.retry++;
    } else if (emailPermanent) {
      summary.failed++;
    } else {
      summary.retry++;
    }

    results.push(resItem);
  }

  if (results.length) await deps.rpc("finish", { results });
  return summary;
}
