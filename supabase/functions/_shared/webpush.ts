/*
 * Web Push, written against the standards with WebCrypto only, so the same code runs in the Edge
 * Function (Deno) and in the tests (Node), with no package to trust or update.
 *
 *  - RFC 8291 and RFC 8188 (aes128gcm): each message is encrypted for the one browser it is for, with
 *    the keys that browser gave when it subscribed. The push service (Google, Mozilla, Apple, Microsoft)
 *    carries it but can't read it.
 *  - RFC 8292 (VAPID): each request is signed with Siesie's key. The browser was given the public half
 *    when it subscribed, and its push service refuses anything not signed by the matching private key.
 */

export interface PushTarget {
  endpoint: string;
  /** The browser's P-256 public key, 65 bytes, base64url. */
  p256dh: string;
  /** The browser's 16-byte secret, base64url. */
  auth: string;
}

export interface VapidKeys {
  /** Siesie's P-256 public key, 65 bytes uncompressed, base64url (the key the app subscribes with). */
  publicKey: string;
  /** The private key's 32-byte scalar ("d"), base64url. */
  privateKey: string;
  /** How a push service can reach us: mailto: or https:. */
  subject: string;
}

export interface PushMessage {
  /** Seconds the push service should keep trying to deliver it. */
  ttl: number;
  urgency: "high" | "normal";
  /** A later message with the same topic replaces this one if it is still waiting. */
  topic?: string | null;
  payload: unknown;
}

export type PushOutcome =
  | { result: "ok"; status: number }
  /** The browser unsubscribed, or the address expired: forget it. */
  | { result: "gone"; status: number; error: string }
  | { result: "failed"; status: number; error: string };

const encoder = new TextEncoder();
const RECORD_SIZE = 4096;

export function base64urlDecode(text: string): Uint8Array {
  const plain = text.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  const binary = atob(plain + "=".repeat((4 - (plain.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function base64urlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/** The push services browsers use. Siesie sends to nothing else, whatever the database holds. */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && PUSH_HOSTS.test(url.hostname);
  } catch {
    return false;
  }
}

async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", secret as BufferSource, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource }, key, bytes * 8);
  return new Uint8Array(bits);
}

/** Only the RFC 8291 worked example passes these, to check the result byte for byte. */
export interface EncryptOptions {
  salt?: Uint8Array;
  serverKeys?: CryptoKeyPair;
}

/** RFC 8291: the message, encrypted for one browser, as a single aes128gcm record. */
export async function encryptPayload(target: Pick<PushTarget, "p256dh" | "auth">, plaintext: Uint8Array, options: EncryptOptions = {}): Promise<Uint8Array> {
  let uaPublic: Uint8Array;
  let authSecret: Uint8Array;
  try {
    uaPublic = base64urlDecode(target.p256dh);
    authSecret = base64urlDecode(target.auth);
  } catch {
    throw new Error("The device's notification keys are not valid.");
  }
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16) throw new Error("The device's notification keys are not valid.");
  if (plaintext.length > RECORD_SIZE - 17 - 86) throw new Error("The notification is too long.");
  const serverKeys = options.serverKeys ?? await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", serverKeys.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, serverKeys.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(encoder.encode("WebPush: info\x00"), uaPublic, asPublic), 32);
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\x00"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\x00"), 12);
  const key = await crypto.subtle.importKey("raw", cek as BufferSource, "AES-GCM", false, ["encrypt"]);
  // One record, so it ends with the last-record delimiter (2) and needs no padding.
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce as BufferSource }, key, concat(plaintext, new Uint8Array([2])) as BufferSource));
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

const signingKeys = new Map<string, Promise<CryptoKey>>();
function signingKey(keys: VapidKeys): Promise<CryptoKey> {
  const id = `${keys.publicKey}.${keys.privateKey}`;
  let key = signingKeys.get(id);
  if (!key) {
    const pub = base64urlDecode(keys.publicKey);
    if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY is not a P-256 public key.");
    const jwk = { kty: "EC", crv: "P-256", d: keys.privateKey, x: base64urlEncode(pub.slice(1, 33)), y: base64urlEncode(pub.slice(33)), ext: false };
    key = crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    key.catch(() => signingKeys.delete(id));
    signingKeys.set(id, key);
  }
  return key;
}

/** RFC 8292: the Authorization header for one push service, valid for 12 hours. */
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, now = Date.now()): Promise<string> {
  const head = base64urlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = base64urlEncode(encoder.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: keys.subject })));
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await signingKey(keys), encoder.encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${base64urlEncode(new Uint8Array(signature))}, k=${keys.publicKey}`;
}

/** Sends one notification to one device. Never throws: the outcome says what to do with the device. */
export async function sendPush(fetchFn: typeof fetch, target: PushTarget, message: PushMessage, keys: VapidKeys): Promise<PushOutcome> {
  if (!isPushEndpoint(target.endpoint)) return { result: "gone", status: 0, error: "Not a push service address." };
  let body: Uint8Array;
  try {
    body = await encryptPayload(target, encoder.encode(JSON.stringify(message.payload)));
  } catch (error) {
    // Keys that can't be used will never work: forget the device.
    return { result: "gone", status: 0, error: (error as Error).message };
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
    "Content-Encoding": "aes128gcm",
    TTL: String(Math.max(0, Math.round(message.ttl))),
    Urgency: message.urgency,
    Authorization: await vapidAuthorization(target.endpoint, keys),
  };
  if (message.topic) headers.Topic = message.topic;
  try {
    const res = await fetchFn(target.endpoint, { method: "POST", headers, body: body as BodyInit, signal: AbortSignal.timeout(10_000) });
    if (res.ok) return { result: "ok", status: res.status };
    const detail = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
    const error = `HTTP ${res.status}${detail ? `: ${detail}` : ""}`;
    return res.status === 404 || res.status === 410 ? { result: "gone", status: res.status, error } : { result: "failed", status: res.status, error };
  } catch (error) {
    return { result: "failed", status: 0, error: (error as Error).message || "The push service didn't answer." };
  }
}
