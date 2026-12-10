// Offline-render helpers for the effect tests.
import type { FxContext, FxSlot } from "../engine.ts";
import { SR } from "../dsp.ts";
import { Rng } from "./blocks.ts";

export { SR };

export interface Stereo {
  l: Float32Array;
  r: Float32Array;
}

export function sine(hz: number, sec: number, amp = 0.5): Float32Array {
  const n = Math.round(sec * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return out;
}

export function noise(sec: number, amp = 0.5, seed = 7): Float32Array {
  const rng = new Rng(seed);
  const out = new Float32Array(Math.round(sec * SR));
  for (let i = 0; i < out.length; i++) out[i] = amp * rng.next();
  return out;
}

/** Decaying noise bursts on every beat at 120 BPM: a crude drum loop. */
export function drums(sec: number, amp = 0.9): Float32Array {
  const rng = new Rng(3);
  const out = new Float32Array(Math.round(sec * SR));
  const beat = SR / 2;
  for (let i = 0; i < out.length; i++) {
    const t = i % beat;
    out[i] = amp * rng.next() * Math.min(1, t / (0.002 * SR)) * Math.exp(-t / (0.03 * SR));
  }
  return out;
}

export function stereo(mono: Float32Array): Stereo {
  return { l: mono.slice(), r: mono.slice() };
}

export function ctxAt(frame: number, bpm = 120, playing = true): FxContext {
  const tick = playing ? Math.floor((frame / SR) * (bpm / 60) * 960) : 0;
  return { sampleRate: SR, bpm, frame, playing, tick };
}

/** Runs a slot over `input` in 256-frame blocks (like the engine) and returns the processed copy. */
export function run(slot: FxSlot, input: Stereo, opts: { bpm?: number; playing?: boolean; start?: number; block?: number; each?: (frame: number) => void } = {}): Stereo {
  const block = opts.block ?? 256;
  const l = input.l.slice();
  const r = input.r.slice();
  const bl = new Float32Array(block);
  const br = new Float32Array(block);
  const start = opts.start ?? 0;
  for (let at = 0; at < l.length; at += block) {
    const n = Math.min(block, l.length - at);
    opts.each?.(at);
    bl.set(l.subarray(at, at + n));
    br.set(r.subarray(at, at + n));
    slot.process(bl, br, n, ctxAt(start + at, opts.bpm ?? 120, opts.playing ?? true));
    l.set(bl.subarray(0, n), at);
    r.set(br.subarray(0, n), at);
  }
  return { l, r };
}

export function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
}

export function peak(x: Float32Array, from = 0, to = x.length): number {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(x[i]));
  return p;
}

export function maxDiff(a: Float32Array, b: Float32Array): number {
  let d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  return d;
}

export function rmsDiff(a: Float32Array, b: Float32Array, from = 0, to = Math.min(a.length, b.length)): number {
  let s = 0;
  for (let i = from; i < to; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s / Math.max(1, to - from));
}

/** Amplitude of one frequency (Goertzel). */
export function tone(x: Float32Array, hz: number, from = 0, to = x.length): number {
  const c = 2 * Math.cos((2 * Math.PI * hz) / SR);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < to; i++) {
    const s0 = x[i] + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (2 * Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2))) / (to - from);
}

/** Energy above (`high`) or below a split frequency, via a one-pole split. */
export function band(x: Float32Array, splitHz: number, high: boolean, from = 0): number {
  const a = 1 - Math.exp((-2 * Math.PI * splitHz) / SR);
  let z = 0;
  let s = 0;
  for (let i = 0; i < x.length; i++) {
    z += a * (x[i] - z);
    const v = high ? x[i] - z : z;
    if (i >= from) s += v * v;
  }
  return Math.sqrt(s / Math.max(1, x.length - from));
}

/** Loudest 5 ms RMS window over the overall RMS: how peaky the level envelope is. */
export function crest(x: Float32Array, from = 0): number {
  const w = Math.round(0.005 * SR);
  let top = 0;
  for (let i = from; i + w <= x.length; i += w) top = Math.max(top, rms(x, i, i + w));
  return top / Math.max(1e-12, rms(x, from));
}

export function distinct(x: Float32Array, from = 0, to = x.length): number {
  return new Set(x.subarray(from, to)).size;
}

export function finite(x: Float32Array): boolean {
  for (let i = 0; i < x.length; i++) if (!Number.isFinite(x[i])) return false;
  return true;
}
