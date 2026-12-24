import type { FaceLandmarker } from "@mediapipe/tasks-vision";
import wasmLoaderPath from "@mediapipe/tasks-vision/vision_wasm_internal.js?url";
import wasmBinaryPath from "@mediapipe/tasks-vision/vision_wasm_internal.wasm?url";
import { sampleFrom, type FaceSample } from "./liveness";

/**
 * Google's MediaPipe face tracker, run on the worker's phone. Nothing it sees leaves the phone: it only
 * says where the face is, which way it points and whether the eyes are shut.
 *
 * Everything is served by Siesie itself: the engine from the build, the model from /models (Google's
 * face_landmarker.task, float16 version 1). About 6 MB the first time, then the browser keeps it.
 */
export const FACE_MODEL_PATH = "/models/face_landmarker.task";

export interface FaceTracker {
  sample(video: HTMLVideoElement, now: number): FaceSample;
  close(): void;
}

export async function loadFaceTracker(): Promise<FaceTracker> {
  const { FaceLandmarker } = await import("@mediapipe/tasks-vision");
  const create = (delegate: "GPU" | "CPU") => FaceLandmarker.createFromOptions(
    { wasmLoaderPath, wasmBinaryPath },
    { baseOptions: { modelAssetPath: FACE_MODEL_PATH, delegate }, runningMode: "VIDEO", numFaces: 2, outputFaceBlendshapes: true },
  );
  // Some phones can't run it on the graphics chip; the main processor is slower but works everywhere.
  let tracker: FaceLandmarker;
  try { tracker = await create("GPU"); } catch { tracker = await create("CPU"); }
  let last = -1;
  return {
    sample(video, now) {
      // The tracker needs each frame's time to go up.
      const at = Math.max(now, last + 1);
      last = at;
      return sampleFrom(tracker.detectForVideo(video, at));
    },
    close() { tracker.close(); },
  };
}
