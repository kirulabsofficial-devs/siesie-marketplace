import { useEffect, useRef, useState } from "react";
import { ArrowClockwiseIcon, CameraIcon, CheckCircleIcon, EyeClosedIcon, ArrowLeftIcon, ArrowRightIcon, SmileyIcon } from "@phosphor-icons/react";
import { livenessRun, randomChallenges, type Capture, type Challenge, type Phase } from "../lib/liveness";
import type { FaceTracker } from "../lib/faceTracker";
import { generateQrSvg } from "../lib/qr";
import { cn } from "../lib/cn";
import { Button } from "./ui";

export interface LivenessResult {
  /** The straight-on photo, as a JPEG data URL. */
  selfie: string;
  /** Turned to their left, then to their right. */
  frames: [string, string];
  challenges: Challenge[];
  seconds: number;
}

const SAY: Record<Phase, { text: string; icon: typeof CameraIcon }> = {
  straight: { text: "Look straight at the camera", icon: SmileyIcon },
  blink: { text: "Blink slowly", icon: EyeClosedIcon },
  // The preview is a mirror, so "your left" is the way they'd turn in front of one.
  turn_left: { text: "Turn your head to your left", icon: ArrowLeftIcon },
  turn_right: { text: "Turn your head to your right", icon: ArrowRightIcon },
};

type Stage = "intro" | "starting" | "running" | "failed" | "blocked" | "busy" | "nocamera" | "unsupported";

/**
 * The face check on the worker's own phone: a straight look, a blink and a head turn each way, in a random
 * order. Frames are taken by the browser from the live camera, never chosen from the phone's photos.
 */
export function LivenessCheck({ onDone, onFallback, onStart }: { onDone: (result: LivenessResult) => void; onFallback: () => void; onStart?: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const tracker = useRef<FaceTracker | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [stage, setStage] = useState<Stage>("intro");
  const [failure, setFailure] = useState("");
  const [tries, setTries] = useState(0);
  const [view, setView] = useState<{ phases: Phase[]; step: number; hint: string | null }>({ phases: [], step: 0, hint: null });

  function stopCamera() {
    window.clearTimeout(timer.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }
  useEffect(() => () => { stopCamera(); tracker.current?.close(); tracker.current = null; }, []);

  async function start() {
    onStart?.();
    setStage("starting");
    setFailure("");
    if (!navigator.mediaDevices?.getUserMedia) { setStage("nocamera"); return; }
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 720 } }, audio: false });
    } catch (e) {
      const name = (e as DOMException).name;
      setStage(name === "NotAllowedError" || name === "SecurityError" ? "blocked" : name === "NotReadableError" || name === "AbortError" ? "busy" : "nocamera");
      return;
    }
    const v = video.current!;
    v.srcObject = stream.current;
    try {
      await v.play();
      tracker.current ??= await (await import("../lib/faceTracker")).loadFaceTracker();
    } catch {
      stopCamera();
      setStage("unsupported");
      return;
    }
    const challenges = randomChallenges();
    const run = livenessRun(challenges);
    const phases: Phase[] = ["straight", ...challenges];
    const frames: Partial<Record<Capture, string>> = {};
    const began = performance.now();
    setView({ phases, step: 0, hint: null });
    setStage("running");
    const tick = () => {
      const now = performance.now();
      if (v.readyState >= 2 && tracker.current) {
        const update = run.next(tracker.current.sample(v, now), now);
        if (update.capture) frames[update.capture] = grab(v);
        setView({ phases, step: update.step, hint: update.hint });
        if (update.phase === "done") {
          stopCamera();
          onDone({ selfie: frames.selfie!, frames: [frames.turn_left!, frames.turn_right!], challenges, seconds: Math.max(1, Math.round((now - began) / 1000)) });
          return;
        }
        if (update.phase === "failed") {
          stopCamera();
          setFailure(update.failure ?? "");
          setTries((n) => n + 1);
          setStage("failed");
          return;
        }
      }
      timer.current = window.setTimeout(tick, 80);
    };
    tick();
  }

  const live = stage === "starting" || stage === "running";
  const current = view.phases[view.step];
  const Icon = current ? SAY[current].icon : CameraIcon;
  return (
    <div className="lv">
      <div className={cn("lv-frame", !live && "is-hidden")}>
        <video ref={video} playsInline muted aria-hidden />
        <span className="lv-oval" aria-hidden />
        {stage === "starting" && <p className="lv-loading">Starting the camera…</p>}
      </div>

      {stage === "running" && current && (
        <div className="lv-say" aria-live="assertive">
          <p className="lv-prompt"><Icon size={26} weight="bold" aria-hidden />{SAY[current].text}</p>
          <p className="lv-hint" role="status">{view.hint ?? "\u00a0"}</p>
          <ol className="lv-steps" aria-label="Steps">
            {view.phases.map((p, i) => <li key={p} className={cn(i < view.step && "is-done", i === view.step && "is-now")}><span className="sr-only">{SAY[p].text}{i < view.step ? ", done" : i === view.step ? ", now" : ""}</span></li>)}
          </ol>
        </div>
      )}

      {stage === "intro" && (
        <div className="lv-intro">
          <ul>
            <li><CameraIcon size={20} aria-hidden />Hold your phone at arm's length, in good light.</li>
            <li><SmileyIcon size={20} aria-hidden />Follow the steps on screen: look straight, blink, and turn your head each way.</li>
            <li><CheckCircleIcon size={20} aria-hidden />The check runs on your phone. Only three photos from it are sent to Siesie's team.</li>
          </ul>
          <Button type="button" size="lg" onClick={() => void start()}><CameraIcon size={20} aria-hidden />Start the face check</Button>
          <p className="ob-quiet">The first time, your phone downloads about 6 MB to run it.</p>
        </div>
      )}

      {stage === "failed" && (
        <Problem title="Let's try that again" body={failure} retry={() => void start()} fallback={tries >= 2 ? onFallback : undefined} />
      )}
      {stage === "blocked" && (
        <Problem title="Siesie can't use your camera" body="Allow camera access for siesie.app in your browser's settings (tap the icon beside the address), then try again." retry={() => void start()} fallback={onFallback} />
      )}
      {stage === "busy" && (
        <Problem title="Your camera is busy" body="Close any other app or call that is using the camera, then try again." retry={() => void start()} fallback={onFallback} />
      )}
      {stage === "unsupported" && (
        <Problem title="This phone couldn't run the face check" body="Try again in Chrome, or let our team check you on a WhatsApp video call instead." retry={() => void start()} fallback={onFallback} />
      )}
      {stage === "nocamera" && <NoCamera onFallback={onFallback} />}
    </div>
  );
}

function Problem({ title, body, retry, fallback }: { title: string; body: string; retry: () => void; fallback?: () => void }) {
  return (
    <div className="lv-problem" role="alert">
      <p className="lv-problem-title">{title}</p>
      <p>{body}</p>
      <div>
        <Button type="button" onClick={retry}><ArrowClockwiseIcon size={18} aria-hidden />Try again</Button>
        {fallback && <button type="button" className="ob-link" onClick={fallback}>Verify on a WhatsApp video call instead</button>}
      </div>
    </div>
  );
}

/** On a computer without a camera: carry on on the phone, by scanning this page's address. */
function NoCamera({ onFallback }: { onFallback: () => void }) {
  const [qr, setQr] = useState("");
  useEffect(() => { void generateQrSvg(`${window.location.origin}/verify-id`).then(setQr).catch(() => setQr("")); }, []);
  return (
    <div className="lv-problem" role="alert">
      <p className="lv-problem-title">No camera found</p>
      <p>Scan this with your phone's camera and finish there. You'll be asked to log in, then to take the photos again.</p>
      {qr && <span className="lv-qr" role="img" aria-label={`QR code for ${window.location.origin}/verify-id`} dangerouslySetInnerHTML={{ __html: qr }} />}
      <div><button type="button" className="ob-link" onClick={onFallback}>Verify on a WhatsApp video call instead</button></div>
    </div>
  );
}

/** The frame as the camera saw it (not mirrored), small enough to send on a phone connection. */
function grab(v: HTMLVideoElement): string {
  const scale = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(v.videoWidth * scale);
  canvas.height = Math.round(v.videoHeight * scale);
  canvas.getContext("2d")!.drawImage(v, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}
