import { useSyncExternalStore } from "react";
import type { IAgoraRTCClient, ILocalAudioTrack, ILocalTrack, ILocalVideoTrack, IRemoteAudioTrack } from "agora-rtc-sdk-ng";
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
let signalQueue = Promise.resolve();
const failures = new Set<string>();
const UNAVAILABLE = "Calling is temporarily unavailable. Please send a message and try again later.";
const AUTOPLAY_HINT = "Tap anywhere on this page to hear the call.";
const endedStatus = (call: Call) => call.state === "declined" ? "Call declined" : call.state === "missed" ? "No answer. Try a message instead." : "Call ended";
const active = (id: string) => state.call?.id === id;
const request = (action: string, input: Record<string, unknown> = {}) => rpc<Reply>("siesie_call", { action, input: { ...input, device } });
const stopStream = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop());

function releaseMedia() {
  clearTimeout(connectionTimer); clearTimeout(disconnectTimer); clearTimeout(absenceTimer);
  if (pc) { pc.onicecandidate = null; pc.ontrack = null; pc.onconnectionstatechange = null; pc.close(); pc = null; }
  try { remoteAudio?.stop(); } catch { /* already stopped */ }
  remoteAudio = null; peerPresent = false;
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
  clearTimeout(connectionTimer); clearTimeout(disconnectTimer); clearTimeout(absenceTimer);
  set({ connected: true, status: "Connected", busy: false });
}
/** Replaces the remote track of one kind, giving React a new stream to render. */
function setRemoteTrack(kind: "audio" | "video", track: MediaStreamTrack | null) {
  const tracks = (state.remote?.getTracks() || []).filter((t) => t.kind !== kind);
  set({ remote: new MediaStream(track ? [...tracks, track] : tracks) });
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
    } else if (user.videoTrack) {
      setRemoteTrack("video", user.videoTrack.getMediaStreamTrack());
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
  client.on("user-left", (user) => {
    if (!live() || !isPeer(user.uid)) return;
    peerPresent = false; remoteAudio = null;
    set({ remote: null });
    // A hang-up reaches Supabase first, so ask straight away before suggesting a network problem.
    void poll();
    clearTimeout(absenceTimer);
    absenceTimer = setTimeout(() => { if (live() && !peerPresent) set({ connected: false, status: "Reconnecting…" }); }, 4000);
  });
  client.on("connection-state-change", (current) => {
    if (!live()) return;
    if (current === "RECONNECTING") {
      set({ connected: false, status: "Reconnecting…" });
      clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => failCall(call.id, new Error("The connection was lost. Please call again.")), 20_000);
    } else if (current === "CONNECTED" && peerPresent) connected();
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
  window.addEventListener("focus", focus); window.addEventListener("pagehide", leave);
  return () => {
    stopped = true; clearTimeout(timer); window.removeEventListener("focus", focus); window.removeEventListener("pagehide", leave);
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
