import { useSyncExternalStore } from "react";

/*
 * Siesie's sounds, played by Web Audio in the browser: nothing to download and nothing to
 * license. A short, sweet two-note chime for a new notification or message; a longer melodic
 * ringtone that repeats while a call rings; and a quiet ringback for the caller while the other
 * phone rings. Browsers allow sound only once the person has touched or typed on the page, so
 * the first tap or key press unlocks it (installSoundUnlock).
 *
 * The tones are marimba-like: a sine for each note with a softer octave and a faint upper
 * partial, each fading on its own, through a light echo that gives them some air.
 */

type WebkitWindow = Window & { webkitAudioContext?: typeof AudioContext };
let ctx: AudioContext | null = null;
let master: GainNode | null = null;

/** Has the person interacted with the page yet? Before that, browsers refuse to play sound. */
const activated = () => (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive ?? true;

function audio(): { c: AudioContext; out: AudioNode } | null {
  if (typeof window === "undefined" || !activated()) return null;
  const Ctor = window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) {
    try { ctx = new Ctor(); } catch { return null; }
    // Everything goes through one gentle echo: dry plus a quiet, short repeat.
    master = ctx.createGain();
    master.gain.value = 1;
    const echo = ctx.createDelay(1);
    echo.delayTime.value = 0.17;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.22;
    const wet = ctx.createGain();
    wet.gain.value = 0.2;
    master.connect(ctx.destination);
    master.connect(echo);
    echo.connect(feedback).connect(echo);
    echo.connect(wet).connect(ctx.destination);
  }
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
  return { c: ctx, out: master! };
}

/** Unlocks sound on the first tap, click or key press, so a call can ring later. */
export function installSoundUnlock() {
  const events = ["pointerdown", "keydown", "touchend"] as const;
  const unlock = () => {
    if (audio()) events.forEach((e) => window.removeEventListener(e, unlock, true));
  };
  events.forEach((e) => window.addEventListener(e, unlock, true));
  return () => events.forEach((e) => window.removeEventListener(e, unlock, true));
}

const PARTIALS: [ratio: number, level: number][] = [[1, 1], [2, 0.3], [3.98, 0.06]];
/** One mallet note: quick soft attack, then each partial fades, the higher ones sooner. */
function note(c: AudioContext, out: AudioNode, at: number, freq: number, length: number, level: number) {
  for (const [ratio, amount] of PARTIALS) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "sine";
    osc.frequency.value = freq * ratio;
    const fade = length / Math.sqrt(ratio);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(level * amount, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + fade);
    osc.connect(gain).connect(out);
    osc.start(at);
    osc.stop(at + fade + 0.05);
  }
}

type Phrase = [at: number, freq: number, length: number, level: number][];
const play = (c: AudioContext, out: AudioNode, phrase: Phrase, start: number, volume: number) => phrase.forEach(([at, f, len, lvl]) => note(c, out, start + at, f, len, lvl * volume));
/** Loud enough to hear from a phone speaker across a room, never clipping (peaks near 0.35 for the chime, 0.5 for the ringtone). */
const VOLUME = { chime: 1.6, ringtone: 1.7, ringback: 1.6 };

// Notes (Hz), D major pentatonic and friends.
const A3 = 220, D4 = 293.66, A4 = 440, E5 = 659.25, FS5 = 739.99, A5 = 880, B5 = 987.77, D6 = 1174.66, E6 = 1318.51;

/** A rising, sweet "ding-ding". Just over a second. */
const CHIME: Phrase = [[0, A5, 1.1, 0.16], [0.11, E6, 1.3, 0.13]];

/**
 * The call ringtone: an original, lilting phrase (about two and a half seconds) with a warm
 * low note under it, then a breath before it comes round again.
 */
const RINGTONE: Phrase = [
  [0, D4, 1.4, 0.12], [0, A5, 0.5, 0.2], [0.16, FS5, 0.45, 0.17], [0.32, A5, 0.45, 0.18], [0.48, B5, 0.7, 0.2],
  [0.8, D6, 0.5, 0.18], [0.96, B5, 0.45, 0.16], [1.12, A5, 0.9, 0.19],
  [1.6, A3, 1.4, 0.12], [1.6, FS5, 0.45, 0.16], [1.76, E5, 0.45, 0.15], [1.92, FS5, 0.45, 0.16], [2.08, A5, 1.4, 0.2],
];
const RING_CYCLE = 4; // seconds from one phrase to the next

/** What the caller hears while the other phone rings: soft, low and unhurried. */
const RINGBACK: Phrase = [[0, A4, 0.9, 0.07], [0.2, E5, 1.1, 0.06]];
const RINGBACK_CYCLE = 3;

// ── Preferences ────────────────────────────────────────────────────────────

const KEY = "siesie.sounds.v1";
interface Prefs { notifications: boolean }
const listeners = new Set<() => void>();
function readPrefs(): Prefs {
  try { return { notifications: JSON.parse(localStorage.getItem(KEY) ?? "{}").notifications !== false }; } catch { return { notifications: true }; }
}
let prefs = readPrefs();
if (typeof window !== "undefined") window.addEventListener("storage", (e) => { if (e.key === KEY) { prefs = readPrefs(); listeners.forEach((fn) => fn()); } });
/** Whether new notifications and messages chime. Calls always ring; the device's volume still rules. */
export const useNotificationSound = () => useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => prefs.notifications);
export function setNotificationSound(on: boolean) {
  prefs = { ...prefs, notifications: on };
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* storage may be disabled */ }
  listeners.forEach((fn) => fn());
  if (on) playChime(true);
}

// ── Playing ────────────────────────────────────────────────────────────────

let lastChime = 0;
/** The notification chime. Several arriving together chime once. */
export function playChime(force = false) {
  if (!force && !prefs.notifications) return;
  if (Date.now() - lastChime < 1500) return;
  const a = audio();
  if (!a) return;
  lastChime = Date.now();
  play(a.c, a.out, CHIME, a.c.currentTime + 0.02, VOLUME.chime);
}

/** A sound that repeats until stopped, on its own gain so stopping silences what is already scheduled. */
function loop(phrase: Phrase, volume: number, cycle: number, maxSeconds: number, vibrate?: number[]) {
  const a = audio();
  if (!a) return () => {};
  const { c } = a;
  const bus = c.createGain();
  bus.connect(a.out);
  const began = Date.now();
  const round = () => {
    if (Date.now() - began > maxSeconds * 1000) { stop(); return; }
    play(c, bus, phrase, c.currentTime + 0.03, volume);
    if (vibrate) navigator.vibrate?.(vibrate);
  };
  round();
  const timer = window.setInterval(round, cycle * 1000);
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    window.clearInterval(timer);
    if (vibrate) navigator.vibrate?.(0);
    bus.gain.setTargetAtTime(0, c.currentTime, 0.04);
    window.setTimeout(() => bus.disconnect(), 400);
  }
  return stop;
}

let stopRing: (() => void) | null = null;
/** The incoming-call ringtone, with a buzz on phones that can; it gives up after a minute. */
export function startRingtone() {
  stopRingtone();
  stopRing = loop(RINGTONE, VOLUME.ringtone, RING_CYCLE, 60, [350, 180, 350]);
}
export function stopRingtone() { stopRing?.(); stopRing = null; }

let stopBack: (() => void) | null = null;
/** The caller's ringback while the other phone rings. */
export function startRingback() {
  stopRingback();
  stopBack = loop(RINGBACK, VOLUME.ringback, RINGBACK_CYCLE, 60);
}
export function stopRingback() { stopBack?.(); stopBack = null; }
