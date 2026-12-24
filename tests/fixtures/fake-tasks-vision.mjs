// Stands in for @mediapipe/tasks-vision in the live browser test (tests/live-browser.mjs builds with an
// alias to this file). The test's camera shows no face, so this "sees" whatever window.__fakeFace says,
// { faces, yaw, eyes }, drawn as a face mesh for the real rules in src/lib/liveness.ts to read.
const face = () => ({ faces: 1, yaw: 0, eyes: [0.05, 0.05], ...(window.__fakeFace || {}) });

function mesh(yaw) {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  points[10] = { x: 0.5, y: 0.25, z: 0 };   // forehead
  points[152] = { x: 0.5, y: 0.75, z: 0 };  // chin
  points[234] = { x: 0.3, y: 0.5, z: 0 };   // one cheek
  points[454] = { x: 0.7, y: 0.5, z: 0 };   // the other
  points[1] = { x: 0.3 + (yaw / 2 + 0.5) * 0.4, y: 0.55, z: 0 }; // the nose, towards the side they turn to
  return points;
}

export class FaceLandmarker {
  static async createFromOptions(fileset, options) {
    window.__faceTracker = { fileset, options, closed: false };
    return new FaceLandmarker();
  }
  detectForVideo() {
    const f = face();
    return {
      faceLandmarks: Array.from({ length: f.faces }, () => mesh(f.yaw)),
      faceBlendshapes: Array.from({ length: f.faces }, () => ({
        categories: [{ categoryName: 'eyeBlinkLeft', score: f.eyes[0] }, { categoryName: 'eyeBlinkRight', score: f.eyes[1] }],
      })),
      facialTransformationMatrixes: [],
    };
  }
  close() { window.__faceTracker.closed = true; }
}
