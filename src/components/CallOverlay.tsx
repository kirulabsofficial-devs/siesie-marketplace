import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import {
  ArrowsOutIcon, CameraRotateIcon, CaretDownIcon, LockSimpleIcon, MicrophoneIcon, MicrophoneSlashIcon, PhoneDisconnectIcon, PhoneIcon,
  SealCheckIcon, SpeakerHighIcon, VideoCameraIcon, VideoCameraSlashIcon, WifiSlashIcon, type Icon,
} from "@phosphor-icons/react";
import {
  acceptCall, callDuration, cycleAudioOutput, dismissCallMessage, endCall, flipCamera, minimizeCall, muteCall, startCall, startCallSync,
  toggleCamera, useCallState, type Call, type CallQuality,
} from "../data/calls";
import { LIVE_BACKEND } from "../data/runtime";
import { closeCallNotification, keepPushDevice } from "../lib/push";
import { useDb } from "../data/store";
import { SERVICES } from "../config";
import { cn } from "../lib/cn";
import { startRingback, startRingtone, stopRingback, stopRingtone } from "../lib/sounds";
import { Avatar } from "./ui";
import "../styles/calls.css";

/**
 * Plays a stream. Video is always muted: the other person's voice plays through one
 * <audio> (direct connections; Agora plays its own), so minimising never cuts the sound
 * and it is never heard twice. `sinkId` routes it to the chosen speaker where allowed.
 */
function CallMedia({ stream, local = false, video, mirrored = true, sinkId, className }: { stream: MediaStream | null; local?: boolean; video: boolean; mirrored?: boolean; sinkId?: string | null; className?: string }) {
  const ref = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || !stream) return;
    element.srcObject = stream;
    void element.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
    return () => { element.srcObject = null; };
  }, [stream]);
  useEffect(() => {
    const element = ref.current as (HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!local && sinkId && element?.setSinkId) void element.setSinkId(sinkId).catch(() => {});
  }, [sinkId, local]);
  const resume = () => void ref.current?.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
  return <>
    {video
      ? <video ref={ref} autoPlay playsInline muted className={cn(local ? "call-local-video" : "call-remote-video", local && mirrored && "is-mirrored", className)} aria-label={local ? "Your camera" : "Other person's camera"} />
      : <audio ref={ref} autoPlay aria-label="Call audio" />}
    {blocked && !local && <button type="button" className="call-resume" onClick={resume}>Tap to hear the call</button>}
  </>;
}

const QUALITY: Record<CallQuality, string> = { 3: "Good connection", 2: "Fair connection", 1: "Poor connection" };
/** Three bars, as on a phone. Shown once the call has measured something. */
function QualityBars({ quality }: { quality: CallQuality | null }) {
  if (!quality) return null;
  return (
    <span className={cn("call-quality", `is-q${quality}`)} title={QUALITY[quality]}>
      <span className="call-quality-bars" aria-hidden><i /><i /><i /></span>
      <span className="call-quality-label">{QUALITY[quality]}</span>
    </span>
  );
}

/** Counts up from when the call first connected. Not a live region: a ticking clock would be read out every second. */
function CallTimer({ since, className }: { since: number; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return <span className={cn("call-timer figure", className)} aria-label={`Call time ${callDuration(seconds)}`}>{callDuration(seconds)}</span>;
}

function Control({ icon: IconEl, label, onClick, pressed, danger, ariaLabel, disabled }: { icon: Icon; label: string; onClick: () => void; pressed?: boolean; danger?: boolean; ariaLabel: string; disabled?: boolean }) {
  return (
    <button type="button" className={cn("call-control", danger && "is-danger")} onClick={onClick} aria-label={ariaLabel} aria-pressed={pressed} disabled={disabled}>
      <span className="call-control-face"><IconEl size={26} weight={pressed ? "fill" : "regular"} /></span>
      <span className="call-control-label">{label}</span>
    </button>
  );
}

/** Who is on the other end, with what links them: their trade or "Customer", and the booking they share. */
function usePeer(call: Call | null) {
  const me = useDb((d) => d.session?.userId);
  const peerId = call ? (call.callerId === me ? call.calleeId : call.callerId) : null;
  return useDb((d) => {
    if (!peerId) return null;
    const worker = d.workers.find((w) => w.id === peerId);
    const customer = d.customers.find((c) => c.id === peerId);
    const shared = d.jobs.filter((j) => (j.workerId === peerId && j.customerId === me) || (j.customerId === peerId && j.workerId === me))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const job = shared.find((j) => !["closed", "cancelled", "declined"].includes(j.status)) ?? shared[0];
    return {
      id: peerId,
      avatar: worker?.avatar ?? customer?.avatar,
      role: worker ? `${SERVICES[worker.services[0]]?.worker ?? "Skilled worker"} · Siesie worker` : "Customer",
      verified: worker?.verification === "verified",
      job: job ? { id: job.id, title: job.title } : null,
    };
  });
}

function CallScreen() {
  const state = useCallState();
  const session = useDb((d) => d.session);
  const { call, busy, phase } = state;
  const peer = usePeer(call);
  const dialog = useRef<HTMLDialogElement>(null);
  const [swapped, setSwapped] = useState(false);
  const incoming = phase === "incoming" || (call?.state === "ringing" && call.calleeId === session?.userId && phase !== "accepting");
  const video = call?.mode === "video";
  const remoteVideo = video && !!state.remote?.getVideoTracks().length;
  const name = call?.peerName || "One moment…";
  const canMinimize = !!call && !incoming && phase !== "starting" && phase !== "accepting";
  const ringing = phase === "calling" || phase === "ringing" || incoming;

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) { d.showModal(); d.focus({ preventScroll: true }); }
    return () => { if (d?.open) d.close(); };
  }, []);

  const mainIsLocal = video && swapped && remoteVideo;
  return (
    <dialog
      ref={dialog}
      className={cn("call-screen", video && "is-video", remoteVideo && "has-video")}
      aria-labelledby="call-peer-name"
      tabIndex={-1}
      onCancel={(e) => { e.preventDefault(); if (canMinimize) minimizeCall(true); }}
    >
      <div className="call-shell">
        {/* The other person's picture fills the screen; yours sits in the corner. Tap the corner to swap. */}
        {video && (
          <div className="call-video-stage">
            {remoteVideo && <CallMedia stream={mainIsLocal ? state.local : state.remote} local={mainIsLocal} mirrored={state.mirrored} video />}
            {state.local && (
              <button type="button" className={cn("call-pip", state.cameraOff && !mainIsLocal && "is-off")} onClick={() => remoteVideo && setSwapped((s) => !s)} aria-label={remoteVideo ? (mainIsLocal ? "Show their video full screen" : "Show your video full screen") : "Your camera"} disabled={!remoteVideo}>
                <CallMedia stream={mainIsLocal ? state.remote : state.local} local={!mainIsLocal} mirrored={state.mirrored} video />
                <span className="call-pip-label">{mainIsLocal ? name.split(" ")[0] : state.cameraOff ? "Camera off" : "You"}</span>
              </button>
            )}
          </div>
        )}
        {state.remote && <CallMedia stream={state.remote} video={false} sinkId={state.outputId} />}

        <header className="call-top">
          <span className="call-kind">
            {video ? <VideoCameraIcon size={16} /> : <PhoneIcon size={16} />}
            {video ? "Video call" : "Voice call"}
            <span className="call-private"><LockSimpleIcon size={13} />In-app · not recorded</span>
          </span>
          <span className="call-top-actions">
            {state.connected && <QualityBars quality={state.quality} />}
            {canMinimize && <button type="button" className="call-minimize" onClick={() => minimizeCall(true)} aria-label="Minimise call"><CaretDownIcon size={22} /></button>}
          </span>
        </header>

        <div className={cn("call-identity", remoteVideo && "is-compact")}>
          {!remoteVideo && (
            <span className={cn("call-avatar", ringing && "is-ringing")}>
              <Avatar name={call?.peerName || "Siesie"} id={peer?.id} src={peer?.avatar} size="2xl" />
            </span>
          )}
          <h2 id="call-peer-name">{name}</h2>
          {peer && !remoteVideo && (
            <p className="call-role">
              {peer.role}
              {peer.verified && <span className="call-verified"><SealCheckIcon size={14} weight="fill" aria-hidden />Ghana Card verified</span>}
            </p>
          )}
          {peer?.job && !remoteVideo && <p className="call-booking">In-app Siesie call · Linked to booking <span className="reference">#{peer.job.id}</span><span className="call-booking-title">{peer.job.title}</span></p>}
          <p className="call-status" role="status">{incoming && !busy ? `Incoming ${video ? "video" : "voice"} call` : state.status}</p>
          {state.connectedAt && (phase === "connected" || phase === "reconnecting") && <CallTimer since={state.connectedAt} />}
        </div>

        <div className="call-bottom">
          {phase === "reconnecting" && <p className="call-banner is-warning" role="status"><WifiSlashIcon size={16} weight="bold" aria-hidden />Reconnecting… the connection dropped for a moment. Stay on the line.</p>}
          {state.peerVideoPaused && <p className="call-banner" role="status">Their video is paused to keep the call going on a weak connection.</p>}
          {state.error && <p className="call-banner is-error" role="alert">{state.error}</p>}
          <div className={cn("call-controls", incoming && "is-incoming")}>
            {incoming ? <>
              <button type="button" className="call-answer is-decline" onClick={endCall} aria-label="Decline">
                <span className="call-control-face"><PhoneDisconnectIcon size={30} weight="fill" /></span><span className="call-control-label">Decline</span>
              </button>
              <button type="button" className="call-answer is-accept" disabled={busy} onClick={() => void acceptCall()} aria-label="Accept">
                <span className="call-control-face">{video ? <VideoCameraIcon size={30} weight="fill" /> : <PhoneIcon size={30} weight="fill" />}</span>
                <span className="call-control-label">{busy ? "Connecting…" : "Accept"}</span>
              </button>
            </> : <>
              {state.local && <Control icon={state.muted ? MicrophoneSlashIcon : MicrophoneIcon} label={state.muted ? "Unmute" : "Mute"} ariaLabel={state.muted ? "Unmute microphone" : "Mute microphone"} pressed={state.muted} onClick={muteCall} />}
              {state.outputs.length > 1 && (() => {
                const at = state.outputs.findIndex((o) => o.id === state.outputId);
                const current = state.outputs[at] ?? null;
                const next = state.outputs[(at + 1) % state.outputs.length];
                return <Control icon={SpeakerHighIcon} label={current ? current.label : "Speaker"} ariaLabel={`Play call audio through ${next.label}`} onClick={() => void cycleAudioOutput()} />;
              })()}
              {state.local && video && <Control icon={state.cameraOff ? VideoCameraSlashIcon : VideoCameraIcon} label="Camera" ariaLabel={state.cameraOff ? "Turn camera on" : "Turn camera off"} pressed={state.cameraOff} onClick={toggleCamera} />}
              {state.local && video && state.canFlip && <Control icon={CameraRotateIcon} label="Flip" ariaLabel="Switch camera" onClick={() => void flipCamera()} disabled={state.cameraOff} />}
              <button type="button" className="call-control is-end" onClick={endCall} aria-label="End call">
                <span className="call-control-face"><PhoneDisconnectIcon size={28} weight="fill" /></span><span className="call-control-label">End</span>
              </button>
            </>}
          </div>
          <p className="call-footnote">{incoming ? `Accept to share your microphone${video ? " and camera" : ""}.` : "Keep Siesie open while you talk."}</p>
        </div>
      </div>
    </dialog>
  );
}

/** The call, shrunk to a bar above the tab bar so the person can check their booking. */
function MiniCallBar() {
  const state = useCallState();
  const call = state.call!;
  return (
    <section className="call-mini" aria-label="Ongoing call">
      {state.remote && <CallMedia stream={state.remote} video={false} sinkId={state.outputId} />}
      <button type="button" className="call-mini-main" onClick={() => minimizeCall(false)} aria-label={`Return to your call with ${call.peerName}`}>
        <span className="call-mini-dot" aria-hidden />
        <span className="min-w-0">
          <strong>{call.peerName}</strong>
          <span>{state.connectedAt && state.phase === "connected" ? <CallTimer since={state.connectedAt} /> : state.status}</span>
        </span>
      </button>
      {state.local && <button type="button" className="call-mini-button" onClick={muteCall} aria-label={state.muted ? "Unmute microphone" : "Mute microphone"} aria-pressed={state.muted}>{state.muted ? <MicrophoneSlashIcon size={20} weight="fill" /> : <MicrophoneIcon size={20} />}</button>}
      <button type="button" className="call-mini-button" onClick={() => minimizeCall(false)} aria-label="Open call"><ArrowsOutIcon size={20} /></button>
      <button type="button" className="call-mini-button is-end" onClick={endCall} aria-label="End call"><PhoneDisconnectIcon size={20} weight="fill" /></button>
    </section>
  );
}

/** One line after a call: how long it lasted, a missed call to return, or what went wrong. */
function CallNotice() {
  const state = useCallState();
  const role = useDb((d) => d.session?.role);
  const { summary, error, status } = state;
  const base = role === "worker" ? "/work/messages" : "/messages";
  // A phone number is shown only where Siesie already shares it: after a booking is paid.
  const phoneNumber = useDb((d) => {
    const id = summary?.peerId;
    if (!id) return null;
    const shared = d.jobs.some((j) => (j.workerId === id || j.customerId === id) && ["in_progress", "completed", "confirmed", "disputed", "closed"].includes(j.status));
    const number = d.workers.find((w) => w.id === id)?.phone || d.customers.find((c) => c.id === id)?.phone;
    return shared && number ? number : null;
  });
  const message = summary && <Link to={`${base}/${summary.conversationId}`} onClick={dismissCallMessage}>{summary.failed ? "Message instead" : "Message"}</Link>;
  const again = summary && <button type="button" onClick={() => { dismissCallMessage(); void startCall(summary.conversationId, summary.mode); }}>{summary.missed ? "Call back" : summary.failed ? "Try again" : "Call again"}</button>;
  // A plain "Call ended" clears itself; missed calls and problems wait for the person.
  useEffect(() => {
    if (error || summary?.missed || summary?.failed || !status) return;
    const t = setTimeout(dismissCallMessage, 8000);
    return () => clearTimeout(t);
  }, [error, summary?.missed, status]);
  return (
    <div className={cn("call-notice", error && "is-error", summary && "has-actions")} role={error ? "alert" : "status"}>
      <span className="call-notice-text">
        <span>{error || status}</span>
        {!error && summary?.seconds ? <span className="call-notice-meta figure">{callDuration(summary.seconds)}</span> : null}
      </span>
      {summary && <>{again}{message}</>}
      {summary?.failed && phoneNumber && <a href={`tel:${phoneNumber.replace(/\s+/g, "")}`}>Call their phone</a>}
      <button type="button" onClick={dismissCallMessage}>Dismiss</button>
    </div>
  );
}

export function CallOverlay() {
  const session = useDb((db) => db.session);
  const state = useCallState();
  const { call, busy } = state;
  useEffect(() => {
    if (LIVE_BACKEND && session && session.role !== "admin") return startCallSync(session.userId);
  }, [session?.userId, session?.role]);
  // A device that had notifications on stays signed up for calls and requests.
  useEffect(() => {
    if (LIVE_BACKEND && session && session.role !== "admin") void keepPushDevice(session.userId);
  }, [session?.userId, session?.role]);
  // The ringtone while a call comes in; the caller hears a soft ringback once the other phone rings.
  const incoming = !busy && (state.phase === "incoming" || (call?.state === "ringing" && call.calleeId === session?.userId && state.phase !== "accepting"));
  const ringback = state.phase === "ringing";
  useEffect(() => { if (incoming) { startRingtone(); return stopRingtone; } }, [incoming]);
  // The call is on screen now, so its notification has done its job.
  const incomingId = incoming ? call?.id : undefined;
  useEffect(() => { if (incomingId) void closeCallNotification(incomingId); }, [incomingId]);
  useEffect(() => { if (ringback) { startRingback(); return stopRingback; } }, [ringback]);
  if (!LIVE_BACKEND) return null;
  const open = !!call || busy;
  return <>
    {open && !state.minimized && <CallScreen />}
    {open && state.minimized && call && <MiniCallBar />}
    {!open && (state.status || state.error) && <CallNotice />}
  </>;
}
