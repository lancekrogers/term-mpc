// Chop: slice points for a pad, as fractions of its [start, end] window
// (ascending, first 0, at most 16). Pure functions; every edit returns a new
// list. Threshold chopping runs an onset detector on the decoded audio.
import type { Chop, ChopType } from "./model.ts";

export const MAX_SLICES = 16;
const SR = 44100;
/** Analysis hop of the onset detector (about 1.5 ms). */
const HOP = 64;
/** Onsets closer than this to the previous one are the same hit. */
const MIN_GAP = Math.round(0.05 * SR);
/** The rise is measured against the quietest hop in this window before it. */
const LOOKBACK = 8;

export interface Stereo {
  l: Float32Array;
  r: Float32Array;
}

/** Ascending, unique, inside [0, 1), first 0, at most MAX_SLICES. */
export function cleanPoints(points: readonly number[]): number[] {
  const sorted = points
    .filter((p) => Number.isFinite(p) && p > 0 && p < 1)
    .sort((a, b) => a - b)
    .filter((p, i, all) => i === 0 || p - all[i - 1] > 1e-9);
  return [0, ...sorted].slice(0, MAX_SLICES);
}

/** Frame range of a 0..1 [start, end] window, as the engine plays it. */
export function windowFrames(frames: number, start: number, end: number): [number, number] {
  return [Math.floor(Math.min(start, end) * frames), Math.ceil(Math.max(start, end) * frames)];
}

/** Slice `i` as fractions of the window: [its start, the next slice's start or 1]. */
export function sliceBounds(points: readonly number[], i: number): [number, number] {
  const s = points[i] ?? 0;
  return [s, points[i + 1] ?? 1];
}

/** Regions 4/8/16: equal slices. */
export function chopRegions(count: number): number[] {
  const n = Math.max(1, Math.min(MAX_SLICES, Math.round(count)));
  return Array.from({ length: n }, (_, i) => i / n);
}

/**
 * Threshold chop: slices start at onsets, where a hop's energy rises well
 * above the quietest of the hops just before it and is loud enough against
 * the window's loudest hop. Threshold 0..100: higher needs louder onsets and
 * a bigger rise, so it gives fewer slices. Past 16 slices the weakest onsets go.
 */
export function chopThreshold(audio: Stereo, start: number, end: number, threshold: number): number[] {
  const [ws, we] = windowFrames(audio.l.length, start, end);
  const span = we - ws;
  const hops = Math.floor(span / HOP);
  if (hops < 2) return [0];
  const t = Math.min(100, Math.max(0, threshold)) / 100;

  const db = new Float64Array(hops);
  let peak = -Infinity;
  for (let k = 0; k < hops; k++) {
    let sum = 0;
    for (let i = ws + k * HOP, e = i + HOP; i < e; i++) sum += audio.l[i] * audio.l[i] + audio.r[i] * audio.r[i];
    db[k] = 10 * Math.log10(sum / (2 * HOP) + 1e-20);
    if (db[k] > peak) peak = db[k];
  }
  const gate = peak - (54 - 48 * t);
  const rise = 6 + 18 * t;

  const found: { at: number; strength: number }[] = [];
  let last = -Infinity;
  for (let k = 1; k < hops; k++) {
    if (db[k] < gate) continue;
    let floor = Infinity;
    for (let j = Math.max(0, k - LOOKBACK); j < k; j++) floor = Math.min(floor, db[j]);
    const strength = db[k] - floor;
    if (strength < rise) continue;
    const at = onsetFrame(audio, ws + (k - 1) * HOP, ws + (k + 1) * HOP);
    if (at - last < MIN_GAP) continue;
    last = at;
    if (at - ws >= MIN_GAP) found.push({ at, strength });
  }
  const kept = found
    .sort((a, b) => b.strength - a.strength)
    .slice(0, MAX_SLICES - 1)
    .map((o) => (o.at - ws) / span);
  return cleanPoints(kept);
}

/** First frame in [from, to) reaching a quarter of the range's peak: the start of the hit. */
function onsetFrame(audio: Stereo, from: number, to: number): number {
  let peak = 0;
  for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(audio.l[i]), Math.abs(audio.r[i]));
  const level = peak / 4;
  for (let i = from; i < to; i++) if (Math.abs(audio.l[i]) >= level || Math.abs(audio.r[i]) >= level) return i;
  return from;
}

/** Points for a chop type: detected, regions, or the manual list kept. */
export function chopPoints(chop: Chop, audio: Stereo, start: number, end: number): number[] {
  switch (chop.type) {
    case "threshold":
      return chopThreshold(audio, start, end, chop.threshold);
    case "regions4":
      return chopRegions(4);
    case "regions8":
      return chopRegions(8);
    case "regions16":
      return chopRegions(16);
    default:
      return cleanPoints(chop.points);
  }
}

/** The pad's chop with a new type (or threshold), re-chopped. */
export function rechop(chop: Chop, audio: Stereo, start: number, end: number, type: ChopType = chop.type, threshold = chop.threshold): Chop {
  const next = { ...chop, type, threshold };
  return { ...next, points: chopPoints(next, audio, start, end) };
}

/** Editing slices makes the chop Manual (and cannot be undone). */
export function editedChop(chop: Chop, points: number[]): Chop {
  return { ...chop, type: "manual", points: cleanPoints(points) };
}

/** Manual: a tap at `at` (0..1 of the window) adds a slice start. */
export function addSlicePoint(points: readonly number[], at: number): number[] {
  if (points.length >= MAX_SLICES) return cleanPoints(points);
  return cleanPoints([...points, at]);
}

/** SHIFT+B2: slice `i` becomes two halves; later slices move up one. */
export function splitSlice(points: readonly number[], i: number): number[] {
  if (i < 0 || i >= points.length || points.length >= MAX_SLICES) return cleanPoints(points);
  const [s, e] = sliceBounds(points, i);
  return cleanPoints([...points, (s + e) / 2]);
}

/** SHIFT+B3: slice `i` joins the previous one; later slices move down one. */
export function mergeSlice(points: readonly number[], i: number): number[] {
  if (i <= 0 || i >= points.length) return cleanPoints(points);
  return cleanPoints(points.filter((_, k) => k !== i));
}

/**
 * ERASE+pad: slice `i` is removed and its audio merged into the previous
 * slice. Slice 1 has none, so it is merged into the next one instead.
 */
export function removeSlice(points: readonly number[], i: number): number[] {
  if (i === 0) return points.length > 1 ? cleanPoints(points.filter((_, k) => k !== 1)) : cleanPoints(points);
  return mergeSlice(points, i);
}

/**
 * K1: moves slice `i`'s start, which is also the previous slice's end; it
 * stays between its neighbours. Slice 1 starts at the pad's Start point.
 */
export function setSliceStart(points: readonly number[], i: number, at: number): number[] {
  if (i <= 0 || i >= points.length) return cleanPoints(points);
  const lo = points[i - 1];
  const hi = points[i + 1] ?? 1;
  const out = points.slice();
  out[i] = Math.min(hi - 1e-6, Math.max(lo + 1e-6, at));
  return cleanPoints(out);
}

/** K2: moves slice `i`'s end (the next slice's start). The last slice ends at the pad's End point. */
export function setSliceEnd(points: readonly number[], i: number, at: number): number[] {
  return setSliceStart(points, i + 1, at);
}
