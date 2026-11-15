import { useSyncExternalStore } from "react";
import type { IAgoraRTCClient, ILocalAudioTrack, ILocalTrack, ILocalVideoTrack, IRemoteAudioTrack, NetworkQuality } from "agora-rtc-sdk-ng";
import { requireSupabase } from "./supabase";
import { rpc } from "./supabaseStore";
import { isStaleCode } from "../lib/updates";

/*
 * Calls. Supabase (`siesie_call`) owns the call itself: who is calling whom, ringing,
 * accept/decline, device ownership, heartbeats and expiry. Media travels over Agora RTC:
 * the `call-ice` Edge Function checks the caller belongs to the call and returns a
 * short-lived Agora token for channel = call id, account = user id.
 *
 * Tokens are only ever signed by that function. The Agora App Certificate is the signing
 * secret, so it must never appear in this file, a VITE_ variable or the browser bundle.
 *
 * If the function returns ICE servers instead of a token (a local test harness), the call
 * uses a direct WebRTC connection signalled through `siesie_call`.
 */

export type CallMode = "voice" | "video";
export interface Call {
  id: string; conversationId: string; callerId: string; calleeId: string; peerName: string;
  mode: CallMode; state: "ringing" | "accepted" | "declined" | "ended" | "missed";
  createdAt: string; acceptedAt: string | null;
  /** When the other person's device first had the call: the caller's "Calling…" becomes "Ringing…". */
  deliveredAt?: string | null;
  endedAt?: string | null;
}
/** One row of a conversation's call history, from the viewer's side. */
export interface CallRecord {
  id: string; mode: CallMode; state: Call["state"]; outgoing: boolean;
  createdAt: string; acceptedAt: string | null; endedAt: string | null; seconds: number | null;
}
/**
 * Where the call is, for the screen. `status` keeps the words shown to the person;
 * `phase` is what the interface switches on.
 */
export type CallPhase = "idle" | "starting" | "calling" | "ringing" | "incoming" | "accepting" | "connecting" | "connected" | "reconnecting";
/** Connection quality, worst of upload and download: 3 good, 2 fair, 1 poor. */
export type CallQuality = 1 | 2 | 3;
export interface AudioOutput { id: string; label: string }
/** What the person sees after a call closes: how long it lasted, or that they missed it. */
/** What a finished call leaves behind. `failed`: it never connected (no microphone, no network), so offer a message instead. */
export interface CallSummary { conversationId: string; mode: CallMode; peerName: string; peerId: string | null; seconds: number | null; missed: boolean; failed?: boolean }
interface Signal { sequence: number; kind: "offer" | "answer" | "candidate"; payload: RTCSessionDescriptionInit & RTCIceCandidateInit }
interface Reply { call: Call | null; signals: Signal[]; owned: boolean }
interface Credentials { appId?: string; token?: string; channel?: string; uid?: string; iceServers?: RTCIceServer[] }
interface CallState {
  call: Call | null; busy: boolean; connected: boolean; status: string; error: string;
  local: MediaStream | null; remote: MediaStream | null; muted: boolean; cameraOff: boolean;
  phase: CallPhase;
  /** Local clock time the call first connected; the timer counts from here and survives reconnects. */
  connectedAt: number | null;
  quality: CallQuality | null;
  /** Speakers and headsets the call audio can play through. Empty where the browser can't choose. */
  outputs: AudioOutput[]; outputId: string | null;
  /** Two or more cameras: the flip control appears. */
  canFlip: boolean;
  /** The front camera is mirrored in the preview; the rear one is not. */
  mirrored: boolean;
  /** The other person's video stopped to keep the call going on a weak connection. */
  peerVideoPaused: boolean;
  minimized: boolean;
  summary: CallSummary | null;
}
const initial = (): CallState => ({
  call: null, busy: false, connected: false, status: "", error: "", local: null, remote: null, muted: false, cameraOff: false,
  phase: "idle", connectedAt: null, quality: null, outputs: [], outputId: null, canFlip: false, mirrored: true, peerVideoPaused: false, minimized: false, summary: null,
});
let state = initial();
const listeners = new Set<() => void>();
const set = (patch: Partial<CallState>) => { state = { ...state, ...patch }; listeners.forEach((fn) => fn()); };
export const useCallState = () => useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => state);
const device = crypto.randomUUID();
let userId: string | null = null;
let generation = 0;
/** The conversation a call is being placed from, so a call that fails before it exists still offers "Message instead". */
let placing: { conversationId: string; mode: CallMode } | null = null;
let pc: RTCPeerConnection | null = null;
let agora: IAgoraRTCClient | null = null;
let agoraTracks: { audio: ILocalAudioTrack | null; video: ILocalVideoTrack | null } = { audio: null, video: null };
let remoteAudio: IRemoteAudioTrack | null = null;
/** Whether the other person is in the Agora channel right now. */
let peerPresent = false;
let cursor = 0;
let queuedCandidates: RTCIceCandidateInit[] = [];
let polling = false;
let lastSuccess = Date.now();
let connectionTimer: ReturnType<typeof setTimeout> | undefined;
let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
let absenceTimer: ReturnType<typeof setTimeout> | undefined;
let statsTimer: ReturnType<typeof setInterval> | undefined;
let lastLoss = { lost: 0, received: 0 };
let signalQueue = Promise.resolve();
const failures = new Set<string>();
const UNAVAILABLE = "Calling is temporarily unavailable. Please send a message and try again later.";
const AUTOPLAY_HINT = "Tap anywhere on this page to hear the call.";
const CALL_ENDED_EVENT = "siesie:call-ended";
const active = (id: string) => state.call?.id === id;
const request = (action: string, input: Record<string, unknown> = {}) => rpc<Reply>("siesie_call", { action, input: { ...input, device } });
const stopStream = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop());

/** The words for a call that has finished, from this person's side of it. */
function endedStatus(call: Call) {
  const callee = call.calleeId === userId;
  if (call.state === "declined") return "Call declined";
  if (call.state === "missed") return callee ? `Missed ${call.mode} call from ${call.peerName}` : "No answer. Try a message instead.";
  return "Call ended";
}

function releaseMedia() {
  clearTimeout(connectionTimer); clearTimeout(disconnectTimer); clearTimeout(absenceTimer); clearInterval(statsTimer);
  if (pc) { pc.onicecandidate = null; pc.ontrack = null; pc.onconnectionstatechange = null; pc.close(); pc = null; }
  try { remoteAudio?.stop(); } catch { /* already stopped */ }
  remoteAudio = null; peerPresent = false;
  if (agora) { const client = agora; agora = null; client.removeAllListeners(); void client.leave().catch(() => { /* already gone */ }); }
  for (const track of [agoraTracks.audio, agoraTracks.video]) { try { track?.close(); } catch { /* already closed */ } }
  agoraTracks = { audio: null, video: null };
  stopStream(state.local); stopStream(state.remote);
  cursor = 0; queuedCandidates = []; signalQueue = Promise.resolve(); lastLoss = { lost: 0, received: 0 };
}
/**
 * Closes everything and leaves one line of feedback. A call that had connected leaves a
 * summary with its length; the open conversation hears about it to refresh its history.
 */
function reset(status = "", error = "", missed = false) {
  const call = state.call;
  const peerId = call ? (call.callerId === userId ? call.calleeId : call.callerId) : null;
  const where = call ?? placing;
  const summary: CallSummary | null = where && (status || error) ? {
    conversationId: where.conversationId, mode: where.mode, peerName: call?.peerName ?? "", peerId,
    seconds: state.connectedAt ? Math.max(0, Math.round((Date.now() - state.connectedAt) / 1000)) : null, missed,
    ...(error ? { failed: true } : {}),
  } : null;
  placing = null;
  generation++; releaseMedia(); state = initial(); set({ status, error, summary });
  if (call) window.dispatchEvent(new CustomEvent(CALL_ENDED_EVENT, { detail: call.conversationId }));
}
function finish(call: Call) { reset(endedStatus(call), "", call.state === "missed" && call.calleeId === userId); }
function friendly(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError") return "Microphone access is needed to place a call. Allow it in your browser's site settings, then try again.";
    if (error.name === "NotFoundError") return "No microphone or camera was found. Connect a device and try again.";
    if (error.name === "NotReadableError") return "Your microphone or camera is being used elsewhere. Close the other app and try again.";
  }
  // After a new release, a tab that was left open can point at files that no longer exist.
  if (isStaleCode(error)) return "Calling needs the latest version of Siesie. Refresh this page and try again.";
  return error instanceof Error ? error.message : "The call could not connect. Please try again.";
}
function endRemotely(call: Call) {
  return request(call.state === "ringing" && call.calleeId === userId ? "decline" : "end", { callId: call.id });
}
export function endCall() {
  if (!state.call && !state.busy) return;
  const call = state.call;
  if (call) void endRemotely(call).catch(() => { /* Missing heartbeats also expire disconnected calls. */ });
  reset(call && call.state === "ringing" && call.calleeId === userId ? "Call declined" : "Call ended");
}
async function failCall(id: string, error: unknown) {
  if (!active(id) || failures.has(id)) return;
  failures.add(id);
  const version = generation;
  try {
    // A decline/hang-up can race the media connection. Prefer the actual terminal call state to a misleading connection error.
    const result = await request("sync", { callId: id }).catch(() => null);
    if (version !== generation || !active(id)) return;
    if (result?.call && ["declined", "ended", "missed"].includes(result.call.state)) { finish({ ...result.call, peerName: state.call!.peerName }); return; }
    void endRemotely(state.call!).catch(() => {});
    reset("", friendly(error));
  } finally { failures.delete(id); }
}
async function getMedia(mode: CallMode) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) throw new Error("Calls need an up-to-date browser and a secure HTTPS connection.");
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: mode === "video" ? { facingMode: "user", width: { ideal: 960 }, height: { ideal: 540 } } : false });
}
function connected() {
  clearTimeout(connectionTimer); clearTimeout(disconnectTimer); clearTimeout(absenceTimer);
  set({ connected: true, status: "Connected", phase: "connected", busy: false, connectedAt: state.connectedAt ?? Date.now() });
}
function reconnecting() { set({ connected: false, status: "Reconnecting…", phase: "reconnecting" }); }
/** Replaces the remote track of one kind, giving React a new stream to render. */
function setRemoteTrack(kind: "audio" | "video", track: MediaStreamTrack | null) {
  const tracks = (state.remote?.getTracks() || []).filter((t) => t.kind !== kind);
  set({ remote: new MediaStream(track ? [...tracks, track] : tracks) });
}

// ── Devices: audio output and cameras ───────────────────────────────────────

/** Only browsers that can route a media element to a chosen speaker get the control. */
export const canChooseOutput = () => typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;
const shortLabel = (label: string, fallback: string) => (label.replace(/\s*\([^)]*\)\s*$/, "").trim() || fallback).slice(0, 28);
/** Reads the devices once permission is granted (labels are blank before). */
async function readDevices(mode: CallMode) {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
  const outputs = canChooseOutput()
    ? all.filter((d) => d.kind === "audiooutput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications")
      .map((d, i) => ({ id: d.deviceId, label: shortLabel(d.label, `Speaker ${i + 1}`) }))
    : [];
  const cameras = all.filter((d) => d.kind === "videoinput" && d.deviceId);
  set({ outputs: outputs.length > 1 ? outputs : [], canFlip: mode === "video" && cameras.length > 1 });
}
/** Plays the call through the next speaker or headset. Every press really moves the sound. */
export async function cycleAudioOutput() {
  if (state.outputs.length < 2) return;
  const index = state.outputs.findIndex((o) => o.id === state.outputId);
  const next = state.outputs[(index + 1) % state.outputs.length];
  try {
    if (remoteAudio) await remoteAudio.setPlaybackDevice(next.id);
    // The direct-connection path plays through the overlay's <audio>, which follows outputId.
    set({ outputId: next.id });
  } catch {
    set({ error: "That speaker isn't available right now." });
  }
}
/** Switches between front and rear (or the next) camera without dropping the call. */
export async function flipCamera() {
  const current = state.local?.getVideoTracks()[0];
  if (!current || !state.canFlip) return;
  const cameras = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && d.deviceId);
  if (cameras.length < 2) return;
  const at = cameras.findIndex((d) => d.deviceId === current.getSettings().deviceId);
  const next = cameras[(at + 1) % cameras.length];
  const version = generation;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: next.deviceId }, width: { ideal: 960 }, height: { ideal: 540 } } });
  } catch (error) {
    set({ error: friendly(error) });
    return;
  }
  const track = stream.getVideoTracks()[0];
  if (version !== generation || !state.local) { track.stop(); return; }
  track.enabled = !state.cameraOff;
  try {
    if (agoraTracks.video) await agoraTracks.video.replaceTrack(track, false);
    else await pc?.getSenders().find((s) => s.track?.kind === "video")?.replaceTrack(track);
  } catch {
    track.stop();
    set({ error: "The other camera couldn't be switched on." });
    return;
  }
  current.stop();
  const facing = track.getSettings().facingMode;
  set({ local: new MediaStream([...state.local.getAudioTracks(), track]), mirrored: facing ? facing === "user" : !state.mirrored });
}

// ── Connection quality ─────────────────────────────────────────────────────

/** Agora scores 1 (excellent) to 6 (down); 0 is "not measured yet". */
function fromAgora(q: NetworkQuality): CallQuality | null {
  const worst = Math.max(q.uplinkNetworkQuality, q.downlinkNetworkQuality);
  if (!worst) return null;
  return worst <= 2 ? 3 : worst <= 4 ? 2 : 1;
}
/** The direct path measures round trip and packet loss itself, every two seconds. */
function watchStats(peer: RTCPeerConnection) {
  clearInterval(statsTimer);
  statsTimer = setInterval(async () => {
    if (pc !== peer || !state.connected) return;
    const stats = await peer.getStats().catch(() => null);
    if (!stats) return;
    let rtt: number | null = null; let lost = 0; let received = 0;
    stats.forEach((s) => {
      if (s.type === "candidate-pair" && s.state === "succeeded" && typeof s.currentRoundTripTime === "number") rtt = s.currentRoundTripTime;
      if (s.type === "inbound-rtp") { lost += s.packetsLost ?? 0; received += s.packetsReceived ?? 0; }
    });
    const loss = received - lastLoss.received > 0 ? (lost - lastLoss.lost) / Math.max(1, received - lastLoss.received + lost - lastLoss.lost) : 0;
    lastLoss = { lost, received };
    if (rtt === null) return;
    const quality: CallQuality = rtt < 0.25 && loss < 0.03 ? 3 : rtt < 0.6 && loss < 0.1 ? 2 : 1;
    if (quality !== state.quality) set({ quality });
  }, 2000);
}

// ── Agora RTC media ─────────────────────────────────────────────────────────

// The Agora SDK is large, so it is downloaded when a call starts, not with the rest of the site.
type AgoraSdk = typeof import("agora-rtc-sdk-ng")["default"];
let agoraSdk: Promise<AgoraSdk> | null = null;
function loadAgora() {
  agoraSdk ??= import("agora-rtc-sdk-ng").then((module) => module.default, (error) => { agoraSdk = null; throw error; });
  return agoraSdk;
}

async function joinAgora(call: Call, stream: MediaStream, version: number, creds: Required<Pick<Credentials, "appId" | "token">> & Credentials) {
  const AgoraRTC = await loadAgora();
  if (version !== generation || !active(call.id)) return;
  AgoraRTC.setLogLevel(3);
  // Some browsers hold audio back until the page is tapped; Agora resumes it on the next tap.
  AgoraRTC.onAutoplayFailed = () => {
    if (!state.call) return;
    set({ error: AUTOPLAY_HINT });
    window.addEventListener("pointerdown", () => { if (state.error === AUTOPLAY_HINT) set({ error: "" }); }, { once: true });
  };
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
  const live = () => agora === client && active(call.id);
  client.on("user-joined", (user) => {
    if (!live() || !isPeer(user.uid)) return;
    peerPresent = true;
    connected();
  });
  client.on("user-published", async (user, mediaType) => {
    if (!live() || !isPeer(user.uid) || (mediaType !== "audio" && mediaType !== "video")) return;
    try {
      await client.subscribe(user, mediaType);
    } catch {
      // The other person switched this track off again before we attached to it (a quick
      // mute or camera toggle). Their next publish brings it back, so the call carries on.
      return;
    }
    if (!live()) return;
    if (mediaType === "audio") {
      // Agora plays the other person's voice itself. It is deliberately not added to the
      // overlay's stream as well: one track through two players doubles the sound.
      remoteAudio = user.audioTrack ?? null;
      remoteAudio?.play();
      if (state.outputId) void remoteAudio?.setPlaybackDevice(state.outputId).catch(() => {});
    } else if (user.videoTrack) {
      setRemoteTrack("video", user.videoTrack.getMediaStreamTrack());
      // On a weak downlink, take their smaller stream first, then audio only, rather than freezing.
      void client.setStreamFallbackOption(user.uid, 2 as Parameters<IAgoraRTCClient["setStreamFallbackOption"]>[1]).catch(() => {});
    }
    peerPresent = true;
    connected();
  });
  client.on("user-unpublished", (user, mediaType) => {
    if (!live() || !isPeer(user.uid)) return;
    // With the camera off there is nothing to show, so the overlay returns to the person's name.
    if (mediaType === "video") set({ remote: null });
    else if (mediaType === "audio") remoteAudio = null;
  });
  client.on("stream-fallback", (uid, kind) => {
    if (live() && isPeer(uid)) set({ peerVideoPaused: kind === "fallback" });
  });
  client.on("network-quality", (quality) => {
    if (!live()) return;
    const next = fromAgora(quality);
    if (next !== state.quality) set({ quality: next });
  });
  client.on("user-left", (user) => {
    if (!live() || !isPeer(user.uid)) return;
    peerPresent = false; remoteAudio = null;
    set({ remote: null });
    // A hang-up reaches Supabase first, so ask straight away before suggesting a network problem.
    void poll();
    clearTimeout(absenceTimer);
    absenceTimer = setTimeout(() => { if (live() && !peerPresent) reconnecting(); }, 4000);
  });
  client.on("connection-state-change", (current) => {
    if (!live()) return;
    if (current === "RECONNECTING") {
      reconnecting();
      clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => failCall(call.id, new Error("The connection was lost. Please call again.")), 20_000);
    } else if (current === "CONNECTED" && peerPresent) connected();
  });
  // Supabase decides when the call ends; the overlay hears about it on the next sync.
  await client.join(creds.appId, creds.channel || call.id, creds.token, creds.uid || userId);
  if (agora !== client || version !== generation || !active(call.id)) return;
  // A second, smaller video stream lets the other side fall back on a weak connection.
  if (agoraTracks.video) await client.enableDualStream().catch(() => {});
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
    if (peer.connectionState === "connected") { connected(); watchStats(peer); }
    else if (peer.connectionState === "failed") failCall(call.id, new Error("The call connection failed. Check your internet connection and call again."));
    else if (peer.connectionState === "disconnected") {
      reconnecting();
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
  if (error || !data) {
    // For whoever is setting the site up: says which step is missing (origin, secrets or deployment).
    const reply = await (error as { context?: Response } | null)?.context?.json?.().catch(() => null);
    console.warn("Siesie calls: the call-ice function refused or failed.", reply?.error ?? error?.message ?? "No response");
    throw new Error(UNAVAILABLE);
  }
  const appId = data.appId || (import.meta.env.VITE_AGORA_APP_ID as string | undefined);
  if (appId && data.token) {
    connectionTimer = setTimeout(() => failCall(call.id, new Error("The call could not connect. Please try again.")), 75_000);
    await joinAgora(call, stream, version, { ...data, appId, token: data.token });
    return "agora";
  }
  if (Array.isArray(data.iceServers) && data.iceServers.length) {
    connectionTimer = setTimeout(() => failCall(call.id, new Error("The call could not connect. Please try again.")), 75_000);
    return connectDirect(call, stream, data.iceServers);
  }
  throw new Error(UNAVAILABLE);
}

export async function startCall(conversationId: string, mode: CallMode) {
  if (!userId || state.call || state.busy) return;
  const version = ++generation;
  const id = crypto.randomUUID();
  placing = { conversationId, mode };
  set({ busy: true, error: "", summary: null, status: mode === "video" ? "Opening your camera…" : "Opening your microphone…", phase: "starting" });
  try {
    const stream = await getMedia(mode);
    if (version !== generation) { stopStream(stream); return; }
    set({ local: stream });
    void readDevices(mode);
    const result = await request("create", { callId: id, conversationId, mode });
    if (version !== generation) { if (result.call) void request("end", { callId: id }).catch(() => {}); return; }
    if (!result.call) throw new Error("The call could not start.");
    set({ call: result.call, status: "Calling…", phase: "calling" });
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
  set({ busy: true, error: "", status: call.mode === "video" ? "Opening your camera…" : "Opening your microphone…", phase: "accepting" });
  let accepted = false;
  try {
    const stream = await getMedia(call.mode);
    if (version !== generation) { stopStream(stream); return; }
    set({ local: stream });
    void readDevices(call.mode);
    const result = await request("accept", { callId: call.id });
    if (version !== generation) { void request("end", { callId: call.id }).catch(() => {}); return; }
    accepted = true;
    set({ call: result.call, status: "Connecting…", phase: "connecting" });
    await prepare(result.call!, stream, version);
    if (version === generation) set({ busy: false });
  } catch (error) {
    if (version !== generation) return;
    if (accepted) failCall(call.id, error);
    else { releaseMedia(); set({ local: null, remote: null, busy: false, error: friendly(error), status: "Incoming call", phase: "incoming" }); }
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
/** What the screen should say for a live call that hasn't connected yet. */
function pendingStatus(call: Call): Pick<CallState, "status" | "phase"> | null {
  if (state.connected || state.phase === "reconnecting") return null;
  if (call.state === "accepted") return { status: "Connecting…", phase: "connecting" };
  if (call.callerId === userId) return call.deliveredAt ? { status: "Ringing…", phase: "ringing" } : { status: "Calling…", phase: "calling" };
  return null;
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
      if (active(call.id)) finish(call);
      return;
    }
    if (!result.owned && (call.state === "accepted" || call.callerId === userId)) {
      if (active(call.id)) reset("Call continued on another device");
      return;
    }
    if (!state.call) set({ call, error: "", summary: null, status: "Incoming call", phase: "incoming", minimized: false });
    else set({ call, ...(pendingStatus(call) ?? {}) });
    await consume(result.signals, call.id, version);
  } catch (error) {
    if (version !== generation) return;
    if (state.call && Date.now() - lastSuccess > 20_000) failCall(state.call.id, new Error("The call connection was lost. Check your internet connection and try again."));
    else if (state.call && error instanceof DOMException) failCall(state.call.id, error);
  } finally { polling = false; }
}
export function startCallSync(id: string) {
  reset(); userId = id; lastSuccess = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  // A ringing or live call needs quick signalling and heartbeats. An idle page only watches
  // for an incoming call, which rings for 45 seconds, so it can ask half as often.
  const tick = () => {
    if (stopped) return;
    if (state.call || document.visibilityState === "visible") void poll();
    timer = setTimeout(tick, state.call || state.busy ? 1500 : 3000);
  };
  tick();
  const focus = () => void poll();
  const leave = () => endCall();
  const devices = () => { if (state.call) void readDevices(state.call.mode); };
  window.addEventListener("focus", focus); window.addEventListener("pagehide", leave);
  navigator.mediaDevices?.addEventListener?.("devicechange", devices);
  return () => {
    stopped = true; clearTimeout(timer); window.removeEventListener("focus", focus); window.removeEventListener("pagehide", leave);
    navigator.mediaDevices?.removeEventListener?.("devicechange", devices);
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
/** Shrinks the call to a bar so the person can check their booking, and back. The call carries on. */
export function minimizeCall(minimized: boolean) { if (state.call) set({ minimized }); }
export function dismissCallMessage() { set({ error: "", status: "", summary: null }); }

/** A conversation's calls, newest first. Live accounts only; the prototype has no calling. */
export async function callHistory(conversationId: string): Promise<CallRecord[]> {
  const reply = await rpc<{ calls: CallRecord[] }>("siesie_call", { action: "history", input: { conversationId, device } });
  return reply.calls;
}
/** Fires when any call closes, with its conversation id, so an open thread can refresh its history. */
export function onCallEnded(fn: (conversationId: string) => void) {
  const handler = (event: Event) => fn((event as CustomEvent<string>).detail);
  window.addEventListener(CALL_ENDED_EVENT, handler);
  return () => window.removeEventListener(CALL_ENDED_EVENT, handler);
}
/** 2:05, or 1:02:05 past an hour. */
export function callDuration(seconds: number) {
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
