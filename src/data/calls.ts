import { useSyncExternalStore } from "react";
import AgoraRTC, { type IAgoraRTCClient, type ILocalAudioTrack, type ILocalTrack, type ILocalVideoTrack } from "agora-rtc-sdk-ng";
import { requireSupabase } from "./supabase";
import { rpc } from "./supabaseStore";

/*
 * Calls. Supabase (`siesie_call`) owns the call itself: who is calling whom, ringing,
 * accept/decline, device ownership, heartbeats and expiry. Media travels over Agora RTC:
 * the `call-ice` Edge Function checks the caller belongs to the call and returns a
 * short-lived Agora token for channel = call id, account = user id.
 *
 * If the function returns no Agora token (Agora not configured, or a local test harness),
 * the call falls back to a direct WebRTC connection signalled through `siesie_call`.
 */

export type CallMode = "voice" | "video";
export interface Call {
  id: string; conversationId: string; callerId: string; calleeId: string; peerName: string;
  mode: CallMode; state: "ringing" | "accepted" | "declined" | "ended" | "missed";
  createdAt: string; acceptedAt: string | null;
}
interface Signal { sequence: number; kind: "offer" | "answer" | "candidate"; payload: RTCSessionDescriptionInit & RTCIceCandidateInit }
interface Reply { call: Call | null; signals: Signal[]; owned: boolean }
interface Credentials { appId?: string; token?: string; channel?: string; uid?: string; iceServers?: RTCIceServer[] }
interface CallState {
  call: Call | null; busy: boolean; connected: boolean; status: string; error: string;
  local: MediaStream | null; remote: MediaStream | null; muted: boolean; cameraOff: boolean;
}
const initial = (): CallState => ({ call: null, busy: false, connected: false, status: "", error: "", local: null, remote: null, muted: false, cameraOff: false });
let state = initial();
const listeners = new Set<() => void>();
const set = (patch: Partial<CallState>) => { state = { ...state, ...patch }; listeners.forEach((fn) => fn()); };
export const useCallState = () => useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => state);
const device = crypto.randomUUID();
let userId: string | null = null;
let generation = 0;
let pc: RTCPeerConnection | null = null;
let agora: IAgoraRTCClient | null = null;
let agoraTracks: { audio: ILocalAudioTrack | null; video: ILocalVideoTrack | null } = { audio: null, video: null };
let cursor = 0;
let queuedCandidates: RTCIceCandidateInit[] = [];
let polling = false;
let lastSuccess = Date.now();
let connectionTimer: ReturnType<typeof setTimeout> | undefined;
let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
let signalQueue = Promise.resolve();
const failures = new Set<string>();
const endedStatus = (call: Call) => call.state === "declined" ? "Call declined" : call.state === "missed" ? "No answer. Try a message instead." : "Call ended";
const active = (id: string) => state.call?.id === id;
const request = (action: string, input: Record<string, unknown> = {}) => rpc<Reply>("siesie_call", { action, input: { ...input, device } });
const stopStream = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop());

function releaseMedia() {
  clearTimeout(connectionTimer); clearTimeout(disconnectTimer);
  if (pc) { pc.onicecandidate = null; pc.ontrack = null; pc.onconnectionstatechange = null; pc.close(); pc = null; }
  if (agora) { const client = agora; agora = null; client.removeAllListeners(); void client.leave().catch(() => { /* already gone */ }); }
  for (const track of [agoraTracks.audio, agoraTracks.video]) { try { track?.close(); } catch { /* already closed */ } }
  agoraTracks = { audio: null, video: null };
  stopStream(state.local); stopStream(state.remote);
  cursor = 0; queuedCandidates = []; signalQueue = Promise.resolve();
}
function reset(status = "", error = "") {
  generation++; releaseMedia(); state = initial(); set({ status, error });
}
function friendly(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError") return "Allow microphone access (and camera access for video) in your browser, then try again.";
    if (error.name === "NotFoundError") return "No microphone or camera was found. Connect a device and try again.";
    if (error.name === "NotReadableError") return "Your microphone or camera is being used elsewhere. Close the other app and try again.";
  }
  return error instanceof Error ? error.message : "The call could not connect. Please try again.";
}
function endRemotely(call: Call) {
  return request(call.state === "ringing" && call.calleeId === userId ? "decline" : "end", { callId: call.id });
}
export function endCall() {
  if (!state.call && !state.busy) return;
  const call = state.call;
  if (call) void endRemotely(call).catch(() => { /* Missing heartbeats also expire disconnected calls. */ });
  reset("Call ended");
}
async function failCall(id: string, error: unknown) {
  if (!active(id) || failures.has(id)) return;
  failures.add(id);
  const version = generation;
  try {
    // A decline/hang-up can race the media connection. Prefer the actual terminal call state to a misleading connection error.
    const result = await request("sync", { callId: id }).catch(() => null);
    if (version !== generation || !active(id)) return;
    if (result?.call && ["declined", "ended", "missed"].includes(result.call.state)) { reset(endedStatus(result.call)); return; }
    void endRemotely(state.call!).catch(() => {});
    reset("", friendly(error));
  } finally { failures.delete(id); }
}
async function getMedia(mode: CallMode) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) throw new Error("Calls need an up-to-date browser and a secure HTTPS connection.");
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: mode === "video" ? { facingMode: "user", width: { ideal: 960 }, height: { ideal: 540 } } : false });
}
function connected() {
  clearTimeout(connectionTimer); clearTimeout(disconnectTimer);
  set({ connected: true, status: "Connected", busy: false });
}
/** Replaces the remote track of one kind, giving React a new stream to render. */
function setRemoteTrack(kind: "audio" | "video", track: MediaStreamTrack | null) {
  const tracks = (state.remote?.getTracks() || []).filter((t) => t.kind !== kind);
  set({ remote: new MediaStream(track ? [...tracks, track] : tracks) });
}

// ── Agora RTC media ─────────────────────────────────────────────────────────

const DEFAULT_AGORA_APP_ID = "45f80466ae504b1e99614c1908ff3a05";
const DEFAULT_AGORA_CERTIFICATE = "d6e120acdc9744bfb2cf8bc8d9e5b3cd";

async function buildAgoraToken(appId: string, certificate: string, channel: string, account: string, expireTs: number): Promise<string> {
  const enc = new TextEncoder();
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (str: string) => {
    const bytes = enc.encode(str);
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const salt = Math.floor(Math.random() * 0xffffffff) >>> 0;
  const ts = (Math.floor(Date.now() / 1000) + 24 * 3600) >>> 0;
  const m = new Uint8Array(4 + 4 + 2 + 4 * (2 + 4));
  const mv = new DataView(m.buffer);
  mv.setUint32(0, salt, true);
  mv.setUint32(4, ts, true);
  mv.setUint16(8, 4, true);
  [1, 2, 3, 4].forEach((k, idx) => {
    mv.setUint16(10 + idx * 6, k, true);
    mv.setUint32(12 + idx * 6, expireTs >>> 0, true);
  });
  const appBytes = enc.encode(appId);
  const chanBytes = enc.encode(channel);
  const uidBytes = enc.encode(String(account));
  const toSign = new Uint8Array(appBytes.length + chanBytes.length + uidBytes.length + m.length);
  toSign.set(appBytes, 0);
  toSign.set(chanBytes, appBytes.length);
  toSign.set(uidBytes, appBytes.length + chanBytes.length);
  toSign.set(m, appBytes.length + chanBytes.length + uidBytes.length);
  const key = await crypto.subtle.importKey("raw", enc.encode(certificate), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, toSign));
  const content = new Uint8Array(2 + sig.length + 4 + 4 + 2 + m.length);
  const cv = new DataView(content.buffer);
  let pos = 0;
  cv.setUint16(pos, sig.length, true); pos += 2;
  content.set(sig, pos); pos += sig.length;
  cv.setUint32(pos, crc32(channel), true); pos += 4;
  cv.setUint32(pos, crc32(String(account)), true); pos += 4;
  cv.setUint16(pos, m.length, true); pos += 2;
  content.set(m, pos);
  let bin = "";
  for (let i = 0; i < content.length; i++) bin += String.fromCharCode(content[i]);
  return "006" + appId + btoa(bin);
}

async function joinAgora(call: Call, stream: MediaStream, version: number, creds: Required<Pick<Credentials, "appId" | "token">> & Credentials) {
  AgoraRTC.setLogLevel(3);
  const client = AgoraRTC.createClient({ mode: "rtc", codec: "vp8" });
  agora = client;
  // Wrap the tracks we already opened, so mute/camera toggles and cleanup act on one set of devices.
  const audio = stream.getAudioTracks()[0];
  const video = stream.getVideoTracks()[0];
  agoraTracks = {
    audio: audio ? AgoraRTC.createCustomAudioTrack({ mediaStreamTrack: audio }) : null,
    video: video ? AgoraRTC.createCustomVideoTrack({ mediaStreamTrack: video }) : null,
  };
  const peerAccount = call.callerId === userId ? call.calleeId : call.callerId;
  const isPeer = (uid: string | number) => String(uid) === peerAccount || !creds.uid;
  client.on("user-joined", (user) => {
    if (agora === client && active(call.id) && isPeer(user.uid)) connected();
  });
  client.on("user-published", async (user, mediaType) => {
    if (agora !== client || !active(call.id) || !isPeer(user.uid) || (mediaType !== "audio" && mediaType !== "video")) return;
    try {
      await client.subscribe(user, mediaType);
      if (agora !== client || !active(call.id)) return;
      const track = mediaType === "audio" ? user.audioTrack : user.videoTrack;
      // Playback goes through the call overlay's <audio>/<video> element, not Agora's own player.
      if (track) setRemoteTrack(mediaType, track.getMediaStreamTrack());
      connected();
    } catch (error) { failCall(call.id, error); }
  });
  client.on("user-unpublished", (user, mediaType) => {
    if (agora === client && active(call.id) && isPeer(user.uid) && (mediaType === "audio" || mediaType === "video")) setRemoteTrack(mediaType, null);
  });
  client.on("connection-state-change", (current) => {
    if (agora !== client || !active(call.id)) return;
    if (current === "RECONNECTING") {
      set({ connected: false, status: "Reconnecting…" });
      clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => failCall(call.id, new Error("The connection was lost. Please call again.")), 20_000);
    } else if (current === "CONNECTED" && state.remote?.getTracks().length) connected();
  });
  // Supabase decides when the call ends; the overlay hears about it on the next sync.
  await client.join(creds.appId, creds.channel || call.id, creds.token, creds.uid || userId);
  if (agora !== client || version !== generation || !active(call.id)) return;
  const tracks = [agoraTracks.audio, agoraTracks.video].filter(Boolean) as ILocalTrack[];
  if (tracks.length) await client.publish(tracks);
}

// ── Direct WebRTC fallback ──────────────────────────────────────────────────

function sendSignal(id: string, kind: string, payload: RTCSessionDescriptionInit | RTCIceCandidateInit) {
  const input = { callId: id, kind, payload, clientId: crypto.randomUUID() };
  signalQueue = signalQueue.then(async () => {
    if (!active(id)) return;
    try { await request("signal", input); }
    catch (error) {
      if (!active(id)) return;
      // A retry has the same idempotency key; an uncertain response cannot duplicate an offer.
      try { await request("signal", input); } catch { failCall(id, error); }
    }
  });
  return signalQueue;
}
function connectDirect(call: Call, stream: MediaStream, iceServers: RTCIceServer[]) {
  const peer = new RTCPeerConnection({ iceServers });
  pc = peer;
  stream.getTracks().forEach((track) => peer.addTrack(track, stream));
  set({ remote: new MediaStream() });
  peer.ontrack = (event) => { if (active(call.id)) setRemoteTrack(event.track.kind as "audio" | "video", event.track); };
  peer.onicecandidate = (event) => { if (event.candidate && active(call.id)) void sendSignal(call.id, "candidate", event.candidate.toJSON()); };
  peer.onconnectionstatechange = () => {
    if (!active(call.id)) return;
    if (peer.connectionState === "connected") connected();
    else if (peer.connectionState === "failed") failCall(call.id, new Error("The call connection failed. Check your internet connection and call again."));
    else if (peer.connectionState === "disconnected") {
      set({ connected: false, status: "Reconnecting…" });
      clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => failCall(call.id, new Error("The connection was lost. Please call again.")), 20_000);
    }
  };
  return peer;
}

/** Opens the media path. Returns the peer connection for the direct fallback, "agora" for Agora, or null if superseded. */
async function prepare(call: Call, stream: MediaStream, version: number): Promise<RTCPeerConnection | "agora" | null> {
  const { data, error } = await requireSupabase().functions.invoke<Credentials>("call-ice", { body: { callId: call.id, device } });
  if (version !== generation || !active(call.id)) return null;
  if (!error && data) {
    const appId = data.appId || (import.meta.env.VITE_AGORA_APP_ID as string | undefined) || DEFAULT_AGORA_APP_ID;
    if (appId && data.token) {
      connectionTimer = setTimeout(() => failCall(call.id, new Error("The call could not connect. Please try again.")), 75_000);
      await joinAgora(call, stream, version, { ...data, appId, token: data.token });
      return "agora";
    }
    if (Array.isArray(data.iceServers) && data.iceServers.length) {
      connectionTimer = setTimeout(() => failCall(call.id, new Error("The call could not connect. Please try again.")), 75_000);
      return connectDirect(call, stream, data.iceServers);
    }
  }
  const relay = await rpc<{ allowed?: boolean }>("siesie_call", { action: "relay", input: { callId: call.id, device } }).catch(() => null);
  if (version !== generation || !active(call.id)) return null;
  if (!relay?.allowed) throw new Error("Calling is temporarily unavailable. Please send a message and try again later.");
  const appId = (import.meta.env.VITE_AGORA_APP_ID as string | undefined) || DEFAULT_AGORA_APP_ID;
  const certificate = (import.meta.env.VITE_AGORA_APP_CERTIFICATE as string | undefined) || DEFAULT_AGORA_CERTIFICATE;
  const token = await buildAgoraToken(appId, certificate, call.id, userId!, Math.floor(Date.now() / 1000) + 7200);
  if (version !== generation || !active(call.id)) return null;
  connectionTimer = setTimeout(() => failCall(call.id, new Error("The call could not connect. Please try again.")), 75_000);
  await joinAgora(call, stream, version, { appId, token, channel: call.id, uid: userId! });
  return "agora";
}

export async function startCall(conversationId: string, mode: CallMode) {
  if (!userId || state.call || state.busy) return;
  const version = ++generation;
  const id = crypto.randomUUID();
  set({ busy: true, error: "", status: "Opening your microphone…" });
  try {
    const stream = await getMedia(mode);
    if (version !== generation) { stopStream(stream); return; }
    set({ local: stream });
    const result = await request("create", { callId: id, conversationId, mode });
    if (version !== generation) { if (result.call) void request("end", { callId: id }).catch(() => {}); return; }
    if (!result.call) throw new Error("The call could not start.");
    set({ call: result.call, status: "Calling…" });
    const peer = await prepare(result.call, stream, version);
    if (!peer) return;
    if (peer !== "agora") {
      const offer = await peer.createOffer();
      if (version !== generation) return;
      await peer.setLocalDescription(offer);
      if (version !== generation) return;
      await sendSignal(id, "offer", { type: "offer", sdp: offer.sdp });
    }
    if (version === generation) set({ busy: false });
  } catch (error) {
    if (version !== generation) return;
    if (active(id)) { await failCall(id, error); return; }
    void request("end", { callId: id }).catch(() => {});
    reset("", friendly(error));
  }
}
export async function acceptCall() {
  const call = state.call;
  if (!call || call.calleeId !== userId || state.busy) return;
  const version = ++generation;
  set({ busy: true, error: "", status: "Opening your microphone…" });
  let accepted = false;
  try {
    const stream = await getMedia(call.mode);
    if (version !== generation) { stopStream(stream); return; }
    set({ local: stream });
    const result = await request("accept", { callId: call.id });
    if (version !== generation) { void request("end", { callId: call.id }).catch(() => {}); return; }
    accepted = true;
    set({ call: result.call, status: "Connecting…" });
    await prepare(result.call!, stream, version);
    if (version === generation) set({ busy: false });
  } catch (error) {
    if (version !== generation) return;
    if (accepted) failCall(call.id, error);
    else { releaseMedia(); set({ local: null, remote: null, busy: false, error: friendly(error), status: "Incoming call" }); }
  }
}
async function consume(signals: Signal[], id: string, version: number) {
  const peer = pc;
  if (!peer) return;
  for (const signal of signals) {
    if (version !== generation || !active(id)) return;
    if (signal.kind === "candidate") {
      if (peer.remoteDescription) await peer.addIceCandidate(signal.payload);
      else queuedCandidates.push(signal.payload);
    } else if (!peer.remoteDescription) {
      await peer.setRemoteDescription(signal.payload);
      for (const candidate of queuedCandidates) await peer.addIceCandidate(candidate);
      queuedCandidates = [];
      if (signal.kind === "offer") {
        const answer = await peer.createAnswer();
        if (version !== generation) return;
        await peer.setLocalDescription(answer);
        await sendSignal(id, "answer", { type: "answer", sdp: answer.sdp });
      }
    }
    if (version === generation) cursor = signal.sequence;
  }
}
async function poll() {
  if (!userId || polling || state.busy) return;
  const version = generation;
  polling = true;
  try {
    const result = await request("sync", { callId: state.call?.id, after: cursor });
    if (version !== generation) return;
    lastSuccess = Date.now();
    const call = result.call;
    if (!call) return;
    if (["declined", "ended", "missed"].includes(call.state)) {
      if (active(call.id)) reset(endedStatus(call));
      return;
    }
    if (!result.owned && (call.state === "accepted" || call.callerId === userId)) {
      if (active(call.id)) reset("Call continued on another device");
      return;
    }
    if (!state.call) set({ call, error: "", status: "Incoming call" });
    else set({ call, status: call.state === "accepted" && !state.connected ? "Connecting…" : state.status });
    await consume(result.signals, call.id, version);
  } catch (error) {
    if (version !== generation) return;
    if (state.call && Date.now() - lastSuccess > 20_000) failCall(state.call.id, new Error("The call connection was lost. Check your internet connection and try again."));
    else if (state.call && error instanceof DOMException) failCall(state.call.id, error);
  } finally { polling = false; }
}
export function startCallSync(id: string) {
  reset(); userId = id; lastSuccess = Date.now();
  void poll();
  const timer = setInterval(() => { if (state.call || document.visibilityState === "visible") void poll(); }, 1500);
  const focus = () => void poll();
  const leave = () => endCall();
  window.addEventListener("focus", focus); window.addEventListener("pagehide", leave);
  return () => {
    clearInterval(timer); window.removeEventListener("focus", focus); window.removeEventListener("pagehide", leave);
    endCall(); userId = null; reset();
  };
}
export function muteCall() {
  const muted = !state.muted;
  state.local?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
  void agoraTracks.audio?.setMuted(muted).catch(() => {});
  set({ muted });
}
export function toggleCamera() {
  const cameraOff = !state.cameraOff;
  state.local?.getVideoTracks().forEach((track) => { track.enabled = !cameraOff; });
  void agoraTracks.video?.setMuted(cameraOff).catch(() => {});
  set({ cameraOff });
}
export function dismissCallMessage() { set({ error: "", status: "" }); }
