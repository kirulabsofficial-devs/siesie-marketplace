/*
 * Push notifications (see supabase/migrations/202612240002_push_notifications.sql).
 *
 * The database queues a notification when a call starts, a call is missed, a booking request arrives, or
 * someone sends a test. This takes the queue, writes the words, sends each one to every device the person
 * turned notifications on for, and tells the database which devices are gone. The service worker
 * (public/sw.js) shows what arrives.
 */
import { sendPush, type PushTarget, type VapidKeys } from "./webpush.ts";

export type PushKind = "call" | "missed_call" | "new_request" | "test";

export interface QueuedPush {
  id: number;
  kind: PushKind;
  data: Record<string, unknown>;
  topic: string | null;
  urgency: "high" | "normal";
  ttl: number;
  subscriptions: (PushTarget & { id: number })[];
}

/** What the service worker shows. The words are written here, so the app and the server never disagree. */
export interface PushNotice {
  kind: PushKind;
  title: string;
  body: string;
  /** A page on Siesie, opened when the notification is tapped. */
  url: string;
  /** One notification per call or request: a missed call replaces the ringing one. */
  tag: string;
  /** For a call: when it stops ringing (ms). A call that arrives later shows as missed. */
  expiresAt?: number;
  missed?: { title: string; body: string };
}

export interface PushDeps {
  rpc: (action: "take" | "done", input: Record<string, unknown>) => Promise<unknown>;
  fetch: typeof fetch;
  vapid: VapidKeys;
  log?: (message: string) => void;
}

const BATCH = 50;
const AT_ONCE = 10;

const text = (value: unknown, max: number) => String(value ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const segment = (value: unknown) => encodeURIComponent(text(value, 80));

export function composePush(kind: string, data: Record<string, unknown>): PushNotice | null {
  const conversation = (role: unknown) => `${role === "worker" ? "/work/messages/" : "/messages/"}${segment(data.conversationId)}`;
  const mode = data.mode === "video" ? "video" : "voice";
  const from = text(data.from, 60) || "Someone";
  const missed = { title: `Missed ${mode} call`, body: `${from} called you on Siesie. Tap to call back or send a message.` };
  switch (kind) {
    case "call": {
      const expiresAt = Number(data.expiresAt);
      return {
        kind, title: `Incoming ${mode} call`, body: `${from} is calling you on Siesie. Tap to answer.`,
        url: conversation(data.role), tag: `call-${text(data.callId, 40)}`, missed,
        ...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
      };
    }
    case "missed_call":
      return { kind, ...missed, url: conversation(data.role), tag: `call-${text(data.callId, 40)}` };
    case "new_request": {
      const customer = text(data.customer, 40) || "A customer";
      const area = text(data.area, 60);
      const title = text(data.title, 80);
      return {
        kind, title: "New job request",
        body: `${customer}${area ? ` in ${area}` : ""} sent you a request${title ? `: "${title}"` : ""}. Tap to send your quote.`,
        url: `/work/jobs/${segment(data.jobId)}`, tag: `job-${text(data.jobId, 40)}`,
      };
    }
    case "test":
      return {
        kind, title: "Notifications are on",
        body: "This is how Siesie will ring for calls and tell you about new requests, even when Siesie is closed.",
        url: data.role === "worker" ? "/work/profile" : "/account", tag: "siesie-test",
      };
    default:
      return null;
  }
}

async function eachLimited<T>(items: T[], limit: number, run: (item: T) => Promise<void>) {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await run(items[next++]);
  });
  await Promise.all(lanes);
}

export async function sendQueuedPushes(deps: PushDeps, rounds = 5) {
  let sent = 0;
  let failed = 0;
  let gone = 0;
  for (let round = 0; round < rounds; round++) {
    const items = (await deps.rpc("take", { limit: BATCH })) as QueuedPush[] | null;
    if (!Array.isArray(items) || items.length === 0) break;
    const ok: number[] = [];
    const goneIds: number[] = [];
    const failedIds: number[] = [];
    const counts = new Map(items.map((item) => [item.id, { id: item.id, sent: 0, failed: 0 }]));
    const sends = items.flatMap((item) => {
      const notice = composePush(item.kind, item.data ?? {});
      const subscriptions = Array.isArray(item.subscriptions) ? item.subscriptions : [];
      if (!notice) {
        counts.get(item.id)!.failed = subscriptions.length;
        deps.log?.(`Push ${item.id}: unknown kind "${item.kind}", not sent.`);
        return [];
      }
      return subscriptions.map((device) => ({ item, device, notice }));
    });
    await eachLimited(sends, AT_ONCE, async ({ item, device, notice }) => {
      const outcome = await sendPush(deps.fetch, device, { ttl: item.ttl, urgency: item.urgency, topic: item.topic, payload: notice }, deps.vapid);
      const count = counts.get(item.id)!;
      if (outcome.result === "ok") { ok.push(device.id); count.sent++; sent++; return; }
      count.failed++;
      // Push addresses are secret, so the log names only the service.
      const service = (() => { try { return new URL(device.endpoint).hostname; } catch { return "unknown service"; } })();
      if (outcome.result === "gone") { goneIds.push(device.id); gone++; deps.log?.(`Push ${item.id}: device ${device.id} at ${service} is gone (${outcome.error}).`); }
      else { failedIds.push(device.id); failed++; deps.log?.(`Push ${item.id}: device ${device.id} at ${service} failed (${outcome.error}).`); }
    });
    await deps.rpc("done", { items: [...counts.values()], ok, gone: goneIds, failed: failedIds });
    if (items.length < BATCH) break;
  }
  return { sent, failed, gone };
}
