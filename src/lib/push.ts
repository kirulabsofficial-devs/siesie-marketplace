/*
 * Push notifications on this device: a call rings it and a new request shows up on it, even when Siesie
 * is closed. The browser subscribes with Siesie's public key; siesie_push keeps the subscription with the
 * account; the siesie-push Edge Function sends; public/sw.js shows. Live accounts only: the prototype has
 * no server to send from.
 */
import { LIVE_BACKEND } from "../data/runtime";
import { rpc } from "../data/supabaseStore";

/** The public half of Siesie's VAPID key. The private half is the VAPID_PRIVATE_KEY Edge Function secret. */
export const PUSH_PUBLIC_KEY: string = import.meta.env.VITE_PUSH_PUBLIC_KEY || "BE5w_ArTMa2CjvAa0jK7kqW5Nh3VTkhez-uQQlxg14_JHXTwU3HxkwG2wTKzUGvfOa4-L9tRQkdn1Mqs2t9doy0";

/**
 * - on: this device gets calls and requests.
 * - off: it could, once turned on.
 * - blocked: the person said no to notifications in the browser; only the browser's settings can undo it.
 * - install-first: an iPhone or iPad, where notifications need Siesie on the Home Screen.
 * - unsupported: this browser has no push notifications.
 */
export type PushStatus = "on" | "off" | "blocked" | "install-first" | "unsupported";

// Remembers who turned notifications on here, so a phone passed to someone else never signs them up.
const OWNER_KEY = "siesie.push.owner";

function isAppleMobile() {
  const ua = navigator.userAgent || "";
  return /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}
function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

export function pushSupport(): "ok" | "install-first" | "unsupported" {
  if (!LIVE_BACKEND || typeof window === "undefined") return "unsupported";
  const ready = window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (ready) return "ok";
  return isAppleMobile() && !isStandalone() ? "install-first" : "unsupported";
}

function keyBytes(base64url: string) {
  const plain = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(plain + "=".repeat((4 - (plain.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
const unpadded = (value: string | undefined) => (value || "").replace(/=+$/, "");

async function registration() {
  return (await navigator.serviceWorker.getRegistration("/")) ?? null;
}
async function currentSubscription() {
  return (await registration())?.pushManager.getSubscription() ?? null;
}
/** A subscription made with another key (an older one) can't be used: make a new one. */
function madeWithOurKey(subscription: PushSubscription) {
  const key = subscription.options?.applicationServerKey;
  if (!key) return true;
  const ours = keyBytes(PUSH_PUBLIC_KEY);
  const theirs = new Uint8Array(key);
  return theirs.length === ours.length && theirs.every((byte, i) => byte === ours[i]);
}
async function subscribe() {
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  let subscription = await reg.pushManager.getSubscription();
  if (subscription && !madeWithOurKey(subscription)) { await subscription.unsubscribe().catch(() => false); subscription = null; }
  if (!subscription) {
    try {
      subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(PUSH_PUBLIC_KEY) });
    } catch (error) {
      // Some browsers (Brave, for one) switch their push service off.
      if (error instanceof DOMException) throw new Error("This browser couldn't turn on notifications. Try Chrome, Edge, Firefox or Safari.");
      throw error;
    }
  }
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error("Turning on notifications didn't work. Please try again.");
  await rpc("siesie_push", { action: "subscribe", input: { endpoint, p256dh: unpadded(keys.p256dh), auth: unpadded(keys.auth) } });
  return subscription;
}

export async function readPushStatus(): Promise<PushStatus> {
  const support = pushSupport();
  if (support !== "ok") return support;
  if (Notification.permission === "denied") return "blocked";
  if (Notification.permission !== "granted") return "off";
  const subscription = await currentSubscription();
  if (!subscription) return "off";
  const { on } = await rpc<{ on: boolean }>("siesie_push", { action: "status", input: { endpoint: subscription.endpoint } });
  return on ? "on" : "off";
}

/** Asks the browser, then signs this device up. Call it from a tap: browsers only ask after one. */
export async function turnOnPush(userId: string): Promise<PushStatus> {
  const support = pushSupport();
  if (support !== "ok") return support;
  const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  if (permission === "denied") return "blocked";
  if (permission !== "granted") return "off";
  await subscribe();
  try { localStorage.setItem(OWNER_KEY, userId); } catch { /* private mode: it just won't come back by itself */ }
  return "on";
}

export async function turnOffPush(): Promise<PushStatus> {
  try { localStorage.removeItem(OWNER_KEY); } catch { /* nothing kept */ }
  const subscription = await currentSubscription();
  if (subscription) {
    await rpc("siesie_push", { action: "unsubscribe", input: { endpoint: subscription.endpoint } });
    await subscription.unsubscribe().catch(() => false);
  }
  return "off";
}

/**
 * Phone calls from Siesie, for workers: when they miss a Siesie call or get a new job request, Arkesel
 * phones their number and plays a short message. Not tied to a device, and on until they turn it off.
 * - on: the calls are on.
 * - number: the profile has a Ghana phone number to call.
 */
export interface VoiceStatus { on: boolean; number: boolean }

export const readVoiceStatus = () => rpc<VoiceStatus>("siesie_push", { action: "voice_status", input: {} });
export const setVoiceCalls = (on: boolean) => rpc<VoiceStatus>("siesie_push", { action: "voice", input: { on } });
/** Phones the worker now with the test message. Two an hour. */
export const testVoiceCall = () => rpc<VoiceStatus>("siesie_push", { action: "voice_test", input: {} });

/** Sends a test notification to this device only. */
export async function testPush() {
  const subscription = await currentSubscription();
  if (!subscription) throw new Error("Turn on notifications on this device first.");
  await rpc("siesie_push", { action: "test", input: { endpoint: subscription.endpoint } });
}

/**
 * When the person who turned notifications on opens Siesie again, keeps their device signed up: browsers
 * sometimes renew a subscription, and logging out takes the device off the account.
 */
export async function keepPushDevice(userId: string) {
  try {
    if (pushSupport() !== "ok" || Notification.permission !== "granted" || localStorage.getItem(OWNER_KEY) !== userId) return;
    await subscribe();
  } catch { /* tried again next time Siesie opens */ }
}

/** On logout: this device stops getting the account's calls and requests. Never holds up the logout. */
export async function forgetPushDevice() {
  if (pushSupport() !== "ok") return;
  try {
    const subscription = await Promise.race([currentSubscription(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000))]);
    if (!subscription) return;
    await Promise.race([
      rpc("siesie_push", { action: "unsubscribe", input: { endpoint: subscription.endpoint } }),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  } catch { /* the device is moved when someone else turns notifications on here */ }
}

/** Once the app is showing a call, its notification has done its job. */
export async function closeCallNotification(callId: string) {
  if (pushSupport() !== "ok") return;
  try {
    const notices = await (await registration())?.getNotifications({ tag: `call-${callId}` });
    notices?.forEach((notice) => notice.close());
  } catch { /* nothing to close */ }
}
