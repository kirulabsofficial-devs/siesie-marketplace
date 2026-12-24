/*
 * Siesie's face check: the rules, with no camera or model in them, so they can be tested on their own.
 * src/lib/faceTracker.ts turns camera frames into samples; src/components/LivenessCheck.tsx shows the steps.
 *
 * The check asks for a straight look (the selfie), a blink and a head turn each way, in a random order.
 * A printed photo can't blink, and turning a flat photo doesn't move the nose towards one cheek the way
 * turning a head does. It runs on the worker's phone, so on its own it proves nothing to the server: the
 * selfie and both head-turn frames go to a Siesie admin, who compares them with the ID before deciding.
 */

export type Challenge = "blink" | "turn_left" | "turn_right";
export const CHALLENGES: readonly Challenge[] = ["blink", "turn_left", "turn_right"];
/** The frames sent to the admin: a straight look, then each head turn. */
export type Capture = "selfie" | "turn_left" | "turn_right";

export interface FaceSample {
  /** How many faces are in the picture. */
  faces: number;
  /** The first face's box, as fractions of the frame. */
  box?: { x: number; y: number; w: number; h: number };
  /** -1 to 1. 0 is looking straight; above 0 is turned to their own left, below 0 to their right. */
  yaw?: number;
  /** How closed each eye is, 0 open to 1 shut. */
  eyes?: [number, number];
}

interface Point { x: number; y: number }
/** The parts of MediaPipe's FaceLandmarkerResult this reads. */
export interface FaceResult {
  faceLandmarks: Point[][];
  faceBlendshapes?: { categories: { categoryName: string; score: number }[] }[];
}

// Face mesh points: the tip of the nose, and the two sides of the face at the cheekbones.
const NOSE = 1, SIDE_A = 234, SIDE_B = 454;

/**
 * One frame, as the rules need it. The frame is as the camera saw it, not mirrored: when someone turns
 * to their own left, their nose moves to the right of the frame.
 */
export function sampleFrom(result: FaceResult): FaceSample {
  const faces = result.faceLandmarks.length;
  const points = result.faceLandmarks[0];
  if (!points?.[SIDE_B]) return { faces: 0 };
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const p of points) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const left = Math.min(points[SIDE_A].x, points[SIDE_B].x), right = Math.max(points[SIDE_A].x, points[SIDE_B].x);
  const yaw = right - left > 0.01 ? ((points[NOSE].x - left) / (right - left) - 0.5) * 2 : 0;
  const shapes = result.faceBlendshapes?.[0]?.categories ?? [];
  const score = (name: string) => shapes.find((c) => c.categoryName === name)?.score;
  const l = score("eyeBlinkLeft"), r = score("eyeBlinkRight");
  return { faces, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, yaw: Math.max(-1, Math.min(1, yaw)), ...(l !== undefined && r !== undefined ? { eyes: [l, r] as [number, number] } : {}) };
}

/** What stops a usable straight-on photo, in words for the worker. Null when there's nothing. */
export function framingProblem(s: FaceSample): string | null {
  if (s.faces === 0 || !s.box) return "We can't see your face. Face the camera in good light.";
  if (s.faces > 1) return "Only you should be in the picture.";
  const { x, y, w, h } = s.box;
  if (w < 0.28) return "Come a little closer.";
  if (w > 0.85 || x < 0.01 || y < 0.01 || x + w > 0.99 || y + h > 0.99) return "Move back a little so your whole face fits.";
  if (Math.abs(x + w / 2 - 0.5) > 0.2 || Math.abs(y + h / 2 - 0.5) > 0.25) return "Put your face in the middle of the frame.";
  return null;
}

/** Three challenges in a random order, so a recording made in advance can't follow along. */
export function randomChallenges(random: () => number = secureRandom): Challenge[] {
  const order = [...CHALLENGES];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}
function secureRandom() { return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32; }

export const TURN = 0.4;
const STRAIGHT = 0.2, SHUT = 0.5, OPEN = 0.35;

export type Phase = "straight" | Challenge;
export interface Update {
  phase: Phase | "done" | "failed";
  /** Which step is on screen: 0 for the straight look, then 1 to 3. */
  step: number;
  /** Something to fix before this step can go on. */
  hint: string | null;
  /** Take this frame now. */
  capture?: Capture;
  /** Why the check stopped, when it did. */
  failure?: string;
}

const FAILURES: Record<Phase, string> = {
  straight: "We couldn't get a clear look at your face. Find good light, hold your phone at arm's length and try again.",
  blink: "We didn't see you blink. Try again, and blink slowly.",
  turn_left: "We didn't see you turn your head. Try again, and turn it slowly until the step changes.",
  turn_right: "We didn't see you turn your head. Try again, and turn it slowly until the step changes.",
};

/**
 * Follows one try. Feed it a sample from each frame with the time in milliseconds; it says which step is
 * on screen, when to take a frame, and when the try is done or has run out of time.
 */
export function livenessRun(challenges: readonly Challenge[], { stepMs = 15_000, holdMs = 400 } = {}) {
  if (challenges.length !== CHALLENGES.length || CHALLENGES.some((c) => !challenges.includes(c))) throw new Error("Use each challenge once.");
  const phases: Phase[] = ["straight", ...challenges];
  let index = 0, started: number | null = null, held: number | null = null, closed = false, over: Update | null = null;

  function advance(now: number, capture?: Capture): Update {
    index++;
    started = now; held = null; closed = false;
    if (index === phases.length) over = { phase: "done", step: index, hint: null };
    return { ...(over ?? { phase: phases[index], step: index, hint: null }), ...(capture ? { capture } : {}) };
  }

  return {
    next(s: FaceSample, now: number): Update {
      if (over) return over;
      started ??= now;
      const phase = phases[index];
      if (now - started > stepMs) return (over = { phase: "failed", step: index, hint: null, failure: FAILURES[phase] });
      const stay = (hint: string | null): Update => { held = null; return { phase, step: index, hint }; };
      if (s.faces !== 1 || s.yaw === undefined) return stay(framingProblem(s));
      const yaw = s.yaw;
      if (phase === "straight") {
        const problem = framingProblem(s);
        if (problem) return stay(problem);
        if (Math.abs(yaw) > STRAIGHT) return stay("Look straight at the camera.");
        if (s.eyes && Math.max(...s.eyes) > OPEN) return stay("Keep your eyes open.");
        held ??= now;
        return now - held >= holdMs ? advance(now, "selfie") : { phase, step: index, hint: null };
      }
      if (phase === "blink") {
        if (!s.eyes) return stay(null);
        if (Math.abs(yaw) > TURN) return stay("Face the camera, then blink.");
        if (Math.min(...s.eyes) >= SHUT) closed = true;
        else if (closed && Math.max(...s.eyes) < OPEN) return advance(now);
        return { phase, step: index, hint: null };
      }
      const turned = phase === "turn_left" ? yaw >= TURN : yaw <= -TURN;
      if (!turned) return stay(null);
      held ??= now;
      return now - held >= holdMs / 2 ? advance(now, phase) : { phase, step: index, hint: null };
    },
  };
}
