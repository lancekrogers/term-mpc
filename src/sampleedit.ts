// Destructive sample edits and waveform data. The edits are pure: each
// returns a new buffer (SharedArrayBuffer-backed, ready for the engine) and
// the pad change that goes with it. `saveSample` then writes a new 24-bit WAV
// under a name that never replaces an existing file, so a source is never
// overwritten.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { sharedAudio, writeWav24, type Audio } from "./audiofile.ts";
import { sliceBounds, windowFrames } from "./chop.ts";
import { defaultPad, libraryId, type Pad, type Project } from "./model.ts";

export interface Edit {
  audio: Audio;
  /** What the edited pad needs besides pointing at the new sample. */
  pad: Partial<Pad>;
}

function copyRange(audio: Audio, from: number, to: number, gain = 1): Audio {
  const out = sharedAudio(Math.max(0, to - from));
  for (let i = 0; i < out.frames; i++) {
    out.l[i] = audio.l[from + i] * gain;
    out.r[i] = audio.r[from + i] * gain;
  }
  return out;
}

/**
 * SHIFT+PAD 13 TRIM SAMPLE: keeps only Start..End. The pad then spans the
 * whole new sample; its loop point moves with the audio and its chop points
 * (fractions of the window) still fit.
 */
export function trimSample(audio: Audio, pad: Pick<Pad, "start" | "end" | "loopPoint">): Edit {
  const [s, e] = windowFrames(audio.frames, pad.start, pad.end);
  const out = copyRange(audio, s, e);
  const loop = out.frames > 0 ? (pad.loopPoint * audio.frames - s) / out.frames : 0;
  return { audio: out, pad: { start: 0, end: 1, loopPoint: Math.min(1, Math.max(0, loop)) } };
}

/** Highest absolute sample in [from, to) of either channel. */
export function peakLevel(audio: Audio, from = 0, to = audio.frames): number {
  let peak = 0;
  for (let i = Math.max(0, from); i < Math.min(to, audio.frames); i++) {
    const a = Math.abs(audio.l[i]);
    const b = Math.abs(audio.r[i]);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  return peak;
}

/**
 * SHIFT+B2 Normalize: the gain that brings the peak between Start and End to
 * 0 dBFS, applied to the whole sample (the pad's points stay valid; audio
 * outside the window may then clip when written). Silence is left unchanged.
 */
export function normalizeSample(audio: Audio, pad: Pick<Pad, "start" | "end">): Edit {
  const [s, e] = windowFrames(audio.frames, pad.start, pad.end);
  const peak = peakLevel(audio, s, e);
  return { audio: copyRange(audio, 0, audio.frames, peak > 0 ? 1 / peak : 1), pad: {} };
}

/** SHIFT+B1 Extract: slice `slice` as a new sample, for a fresh pad. The source is untouched. */
export function extractSlice(audio: Audio, pad: Pick<Pad, "start" | "end">, points: readonly number[], slice: number): Edit {
  const [ws, we] = windowFrames(audio.frames, pad.start, pad.end);
  const [a, b] = sliceBounds(points, slice);
  const span = we - ws;
  return { audio: copyRange(audio, ws + Math.floor(a * span), ws + Math.ceil(b * span)), pad: { ...defaultPad(), sample: null } };
}

// ---- waveform ----

export interface Peaks {
  min: Float32Array;
  max: Float32Array;
}

/**
 * Min/max per column over frames [from, to) of both channels (or one), at any
 * zoom. Zoomed past one frame per column, a column shows the sample under it.
 */
export function peaks(audio: Audio, from: number, to: number, columns: number, channel?: "l" | "r"): Peaks {
  const n = Math.max(0, Math.floor(columns));
  const min = new Float32Array(n);
  const max = new Float32Array(n);
  const span = to - from;
  if (n === 0 || span <= 0 || audio.frames === 0) return { min, max };
  for (let c = 0; c < n; c++) {
    const a = from + (c * span) / n;
    const b = from + ((c + 1) * span) / n;
    let lo = Infinity;
    let hi = -Infinity;
    const i0 = Math.max(0, Math.floor(a));
    const i1 = Math.min(audio.frames, Math.max(i0 + 1, Math.ceil(b)));
    for (let i = i0; i < i1; i++) {
      const l = channel === "r" ? audio.r[i] : audio.l[i];
      const r = channel === "l" ? audio.l[i] : audio.r[i];
      if (l < lo) lo = l;
      if (r < lo) lo = r;
      if (l > hi) hi = l;
      if (r > hi) hi = r;
    }
    min[c] = lo === Infinity ? 0 : lo;
    max[c] = hi === -Infinity ? 0 : hi;
  }
  return { min, max };
}

/**
 * The frame range shown at `zoom` 0..100 around frame `at` (SHIFT+K zoom):
 * 0 shows the whole sample, 100 shows `minSpan` frames; the range stays inside the sample.
 */
export function zoomRange(frames: number, at: number, zoom: number, minSpan = 64): [number, number] {
  if (frames <= 0) return [0, 0];
  const z = Math.min(100, Math.max(0, zoom)) / 100;
  const smallest = Math.min(frames, Math.max(1, minSpan));
  const span = Math.round(frames * Math.pow(smallest / frames, z));
  const from = Math.min(frames - span, Math.max(0, Math.round(at - span / 2)));
  return [from, from + span];
}

// ---- pads and files ----

/** The first pad from `from` on (wrapping) without a sample, or -1. */
export function nextFreePad(pads: readonly Pad[], from = 0): number {
  for (let k = 0; k < pads.length; k++) {
    const i = (from + k) % pads.length;
    if (!pads[i].sample) return i;
  }
  return -1;
}

/** ERASE+pad: the pad no longer has a sample or slices; its other settings stay. */
export function eraseSample(project: Project, pad: number): Project {
  if (!project.pads[pad]) return project;
  const pads = project.pads.slice();
  pads[pad] = { ...pads[pad], sample: null, chop: { ...pads[pad].chop, on: false, points: [0] } };
  return { ...project, pads };
}

/**
 * Points `pad` at the file `path` (added to the library once) and applies
 * `patch`. Returns the new project and the library id.
 */
export function assignSample(project: Project, pad: number, path: string, patch: Partial<Pad> = {}): { project: Project; id: string } {
  let library = project.library;
  let id = library.find((e) => e.path === path)?.id;
  if (!id) {
    id = libraryId(path, new Set(library.map((e) => e.id)));
    library = [...library, { id, path }];
  }
  const pads = project.pads.slice();
  if (pads[pad]) pads[pad] = { ...pads[pad], ...patch, sample: id };
  return { project: { ...project, library, pads }, id };
}

/** `<dir>/<name>.wav`, with unsafe characters made "-" and "-2", "-3"… added when the name is taken. */
export function samplePath(dir: string, name: string): string {
  const base = name.trim().replace(/[^A-Za-z0-9 _.-]+/g, "-").replace(/^\.+/, "").slice(0, 64) || "sample";
  let path = join(dir, `${base}.wav`);
  for (let n = 2; existsSync(path); n++) path = join(dir, `${base}-${n}.wav`);
  return path;
}

/** Writes `audio` as a new 24-bit WAV in `dir` (never replacing a file) and returns its path. */
export function saveSample(dir: string, name: string, audio: Pick<Audio, "l" | "r">): string {
  mkdirSync(dir, { recursive: true });
  const path = samplePath(dir, name);
  writeWav24(path, audio.l, audio.r);
  return path;
}
