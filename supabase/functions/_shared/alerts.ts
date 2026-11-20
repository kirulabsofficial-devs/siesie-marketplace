/*
 * Admin alerts: a short email (Resend) and/or SMS (Arkesel) to each admin about
 * notices they haven't been alerted about yet, such as a payout to send or a new
 * dispute. Runs with the scheduled payout job, so alerts go out within 10 minutes.
 *
 * Plain TypeScript with no Deno or npm imports, so tests can run it in Node.
 * Database access goes through the service-role `siesie_alerts` function.
 */

import type { Rpc } from "./payments.ts";
import { renderEmail, type Brand } from "./mail/layout.ts";
import { firstName, when } from "./mail/templates.ts";
import { siesieBrand } from "./mail/outbox.ts";

export interface AlertConfig {
  /** Base URL for links in alerts, e.g. https://siesie.app */
  siteUrl: string;
  resendKey?: string;
  /** e.g. "Siesie <alerts@siesie.app>"; the domain must be verified in Resend. */
  emailFrom?: string;
  arkeselKey?: string;
  /** Sender ID approved by Arkesel, at most 11 characters. */
  smsSender?: string;
}
export interface AlertDeps {
  rpc: Rpc;
  fetch?: typeof fetch;
  log?: (message: string) => void;
}
interface AdminNotices {
  userId: string;
  name: string;
  phone: string;
  email: string | null;
  notices: { id: string; text: string; at: string; path: string }[];
}

export const alertChannels = (c: AlertConfig) => ({ email: !!(c.resendKey && c.emailFrom), sms: !!(c.arkeselKey && c.smsSender) });

/** Ghana numbers in the 233XXXXXXXXX form Arkesel expects, or null. */
export function ghanaPhone(phone: string | null | undefined): string | null {
  const d = String(phone ?? "").replace(/\D/g, "");
  if (/^0[2-5]\d{8}$/.test(d)) return "233" + d.slice(1);
  if (/^233[2-5]\d{8}$/.test(d)) return d;
  return null;
}

const clip = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1).trimEnd() + "…");
/** Plain GSM-7 text keeps an SMS to one 160-character part; curly quotes and ₵ would halve that. */
const gsm = (s: string) => s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/GH₵\s?/g, "GHS ").replace(/₵/g, "GHS").replace(/…/g, "...").replace(/[^\x20-\x7E\n]/g, "");

/** The admin email: every new notice, each linking to the page where the admin acts on it. */
export function adminDigest(admin: Pick<AdminNotices, "name" | "notices">, brand: Brand) {
  const n = admin.notices.length;
  const first = firstName(admin.name);
  return renderEmail(
    {
      subject: n === 1 ? `Siesie: ${clip(admin.notices[0].text, 80)}` : `Siesie: ${n} things need your attention`,
      preheader: n === 1 ? admin.notices[0].text : `${clip(admin.notices[n - 1].text, 90)} And ${n - 1} more.`,
      category: "admin",
      title: n === 1 ? "This needs you" : `${n} things need you`,
      greeting: first ? `Hi ${first},` : "Hello,",
      body: [n === 1 ? "This came up on Siesie and needs an admin." : "These came up on Siesie and need an admin. Each one opens the page where you deal with it."],
      list: admin.notices.map((x) => ({ text: x.text, href: brand.site + x.path, meta: when(x.at) })),
      reason: "You're getting this because you're a Siesie admin.",
    },
    brand,
  );
}

export function smsFor(admin: AdminNotices, siteUrl: string) {
  const n = admin.notices.length;
  const link = ` ${siteUrl.replace(/^https?:\/\//, "")}/admin`;
  const head = n === 1 ? "Siesie admin: " : `Siesie admin: ${n} new alerts. Latest: `;
  const body = gsm(admin.notices[n - 1].text);
  const room = 160 - head.length - link.length;
  return head + (body.length <= room ? body : body.slice(0, room - 3).trimEnd() + "...") + link;
}

async function sha256Hex(s: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sendEmail(f: typeof fetch, config: AlertConfig, admin: AdminNotices) {
  const { subject, text, html } = adminDigest(admin, siesieBrand(config.siteUrl));
  // Resend drops a repeat of the same request for 24 hours, so a retry after a timeout can't send twice.
  const key = await sha256Hex(admin.userId + admin.notices.map((x) => x.id).sort().join(","));
  const res = await f("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.resendKey}`, "Content-Type": "application/json", "Idempotency-Key": `siesie-alert-${key}` },
    body: JSON.stringify({ from: config.emailFrom, to: [admin.email], subject, text, html }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
}

async function sendSms(f: typeof fetch, config: AlertConfig, admin: AdminNotices, to: string) {
  const res = await f("https://sms.arkesel.com/api/v2/sms/send", {
    method: "POST",
    headers: { "api-key": config.arkeselKey!.trim(), "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ sender: (config.smsSender || "Siesie").trim().slice(0, 11), message: smsFor(admin, config.siteUrl), recipients: [to] }),
    signal: AbortSignal.timeout(25_000),
  });
  const json = (await res.json().catch(() => null)) as { status?: string; message?: string } | null;
  if (!res.ok || json?.status !== "success") throw new Error(`Arkesel ${res.status}: ${json?.message ?? "no confirmation"}`);
}

/**
 * Sends each admin one email and/or SMS covering their new notices. An alert that
 * couldn't be delivered by any channel is released and retried on the next run;
 * one that reached the admin by at least one channel is not sent again.
 */
export async function sendAdminAlerts(deps: AlertDeps, config: AlertConfig) {
  const summary = { admins: 0, email: 0, sms: 0, failed: 0 };
  const channels = alertChannels(config);
  if (!channels.email && !channels.sms) return summary;
  const f = deps.fetch ?? fetch;
  const admins = ((await deps.rpc("claim", {})) ?? []) as AdminNotices[];
  summary.admins = admins.length;
  for (const admin of admins) {
    let attempted = false;
    let delivered = false;
    if (channels.email && admin.email) {
      attempted = true;
      try {
        await sendEmail(f, config, admin);
        summary.email++;
        delivered = true;
      } catch (error) {
        deps.log?.(`Alert email failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const phone = ghanaPhone(admin.phone);
    if (channels.sms && phone) {
      attempted = true;
      try {
        await sendSms(f, config, admin, phone);
        summary.sms++;
        delivered = true;
      } catch (error) {
        deps.log?.(`Alert SMS failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (attempted && !delivered) {
      summary.failed++;
      await deps.rpc("release", { ids: admin.notices.map((x) => x.id) });
    }
  }
  return summary;
}
