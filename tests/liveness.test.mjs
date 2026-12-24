// The face check's rules, fed made-up camera samples: no camera, model or browser needed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CHALLENGES, framingProblem, livenessRun, randomChallenges, sampleFrom, TURN } from '../src/lib/liveness.ts';

const face = (yaw = 0, eyes = [0.05, 0.05], extra = {}) => ({ faces: 1, box: { x: 0.3, y: 0.25, w: 0.4, h: 0.5 }, yaw, eyes, ...extra });
const shut = (yaw = 0) => face(yaw, [0.8, 0.75]);

/** Plays samples into a run, one every 80 ms like the camera loop, and returns every update. */
function play(run, samples, start = 0) {
  return samples.map((s, i) => run.next(s, start + i * 80));
}
const hold = (sample, ms) => Array(Math.ceil(ms / 80) + 1).fill(sample);

test('a face mesh becomes a sample: where the nose sits between the cheeks gives the turn', () => {
  const mesh = (noseX) => {
    const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
    points[234] = { x: 0.35, y: 0.5 }; points[454] = { x: 0.65, y: 0.5 }; points[10] = { x: 0.5, y: 0.2 }; points[152] = { x: 0.5, y: 0.8 };
    points[1] = { x: noseX, y: 0.55 };
    return points;
  };
  const blend = [{ categories: [{ categoryName: 'eyeBlinkLeft', score: 0.9 }, { categoryName: 'eyeBlinkRight', score: 0.7 }] }];
  const straight = sampleFrom({ faceLandmarks: [mesh(0.5)], faceBlendshapes: blend });
  assert.equal(straight.faces, 1);
  assert.ok(Math.abs(straight.yaw) < 1e-9);
  assert.deepEqual(straight.eyes, [0.9, 0.7]);
  for (const [key, want] of Object.entries({ x: 0.35, y: 0.2, w: 0.3, h: 0.6 })) assert.ok(Math.abs(straight.box[key] - want) < 1e-9, key);
  // Turned to their own left: in the unmirrored frame the nose moves right, towards x = 1.
  assert.ok(sampleFrom({ faceLandmarks: [mesh(0.62)] }).yaw >= TURN);
  assert.ok(sampleFrom({ faceLandmarks: [mesh(0.38)] }).yaw <= -TURN);
  assert.equal(sampleFrom({ faceLandmarks: [mesh(0.9)] }).yaw, 1, 'Clamped to -1..1');
  assert.equal(sampleFrom({ faceLandmarks: [mesh(0.5)] }).eyes, undefined, 'No blendshapes, no eyes');
  assert.equal(sampleFrom({ faceLandmarks: [mesh(0.5), mesh(0.5)] }).faces, 2);
  assert.deepEqual(sampleFrom({ faceLandmarks: [] }), { faces: 0 });
});

test('framing problems are said in plain words', () => {
  assert.match(framingProblem({ faces: 0 }), /can't see your face/);
  assert.match(framingProblem(face(0, undefined, { faces: 2 })), /Only you/);
  assert.match(framingProblem(face(0, undefined, { box: { x: 0.4, y: 0.4, w: 0.2, h: 0.25 } })), /closer/);
  assert.match(framingProblem(face(0, undefined, { box: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 } })), /Move back/);
  assert.match(framingProblem(face(0, undefined, { box: { x: 0.6, y: 0.25, w: 0.35, h: 0.5 } })), /middle/);
  assert.equal(framingProblem(face()), null);
});

test('challenges come in a random order, each once', () => {
  const seen = new Set();
  for (let i = 0; i < 300; i++) {
    const order = randomChallenges();
    assert.deepEqual([...order].sort(), [...CHALLENGES].sort());
    seen.add(order.join());
  }
  assert.equal(seen.size, 6, 'Every order turns up');
  assert.deepEqual(randomChallenges(() => 0), ['turn_left', 'turn_right', 'blink']);
  assert.throws(() => livenessRun(['blink', 'blink', 'turn_left']), /each challenge once/);
  assert.throws(() => livenessRun(['blink', 'turn_left']), /each challenge once/);
});

test('a real person passes: a straight look, then each challenge in the order asked, with the frames taken', () => {
  const run = livenessRun(['turn_right', 'blink', 'turn_left']);
  const updates = play(run, [
    ...hold(face(), 400),
    face(-0.1), face(-0.3), ...hold(face(-0.5), 200),
    face(), shut(), shut(), face(),
    face(0.2), ...hold(face(0.55), 200),
  ]);
  assert.deepEqual(updates.filter((u) => u.capture).map((u) => u.capture), ['selfie', 'turn_right', 'turn_left']);
  assert.deepEqual([...new Set(updates.map((u) => u.phase))], ['straight', 'turn_right', 'blink', 'turn_left', 'done']);
  assert.equal(updates.at(-1).phase, 'done');
  assert.equal(run.next(face(), 99_999).phase, 'done', 'Done stays done');
});

test('a held-up photo fails: no blink, and turning the wrong way does not count', () => {
  const blinkRun = livenessRun(['blink', 'turn_left', 'turn_right']);
  play(blinkRun, hold(face(), 400));
  const stillPhoto = play(blinkRun, Array(250).fill(face()), 1000);
  assert.equal(stillPhoto.at(-1).phase, 'failed');
  assert.match(stillPhoto.at(-1).failure, /blink/);
  assert.equal(blinkRun.next(shut(), 1e9).phase, 'failed', 'A failed try stays failed');

  const turnRun = livenessRun(['turn_left', 'blink', 'turn_right']);
  play(turnRun, hold(face(), 400));
  const wrongWay = play(turnRun, hold(face(-0.7), 1000), 1000);
  assert.ok(wrongWay.every((u) => u.phase === 'turn_left' && !u.capture));
  const timedOut = turnRun.next(face(-0.7), 1000 + 15_001 + 600);
  assert.equal(timedOut.phase, 'failed');
  assert.match(timedOut.failure, /turn your head/);
});

test('the straight look waits for a steady, open-eyed, well-framed face', () => {
  const run = livenessRun(['blink', 'turn_left', 'turn_right']);
  assert.match(run.next(face(0, undefined, { faces: 2 }), 0).hint, /Only you/);
  assert.match(run.next(face(0.35), 80).hint, /Look straight/);
  assert.match(run.next(shut(), 160).hint, /eyes open/);
  // A glance away restarts the hold: the selfie is a steady look.
  const broken = play(run, [face(), face(), face(), face(0.4), face(), face(), face()], 240);
  assert.ok(broken.every((u) => !u.capture));
  const steady = play(run, hold(face(), 400), 1000);
  assert.equal(steady.find((u) => u.capture)?.capture, 'selfie');
});

test('a blink needs the eyes shut, then open again, facing the camera', () => {
  const run = livenessRun(['blink', 'turn_left', 'turn_right']);
  play(run, hold(face(), 400));
  assert.equal(run.next(face(), 1000).phase, 'blink');
  assert.match(run.next(shut(0.6), 1080).hint, /Face the camera/);
  assert.equal(run.next(shut(), 1160).phase, 'blink');
  assert.equal(run.next(face(0, [0.45, 0.4]), 1240).phase, 'blink', 'Half open is not open yet');
  assert.equal(run.next(face(), 1320).phase, 'turn_left');
});
