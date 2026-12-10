// Audio and video measurements for the demo: the capture as samples, its
// onsets and tone, and pad brightness per video frame.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

export const SR = 44100;
const HOP = 220; // 5 ms

export interface Capture {
  /** Mono mix, -1..1. */
  mono: Float32Array;
  /** Interleaved stereo s16le as captured. */
  pcm: Int16Array;
  frames: number;
}

export function readCapture(path: string): Capture {
  const buf = readFileSync(path);
  const pcm = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
  const frames = Math.floor(pcm.length / 2);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) mono[i] = (pcm[i * 2] + pcm[i * 2 + 1]) / 65536;
  return { mono, pcm, frames };
}

export const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-9));

/** Peak absolute sample in [from, to) seconds. */
export function peak(c: Capture, from: number, to: number): number {
  let p = 0;
  for (let i = Math.max(0, Math.floor(from * SR)); i < Math.min(c.frames, Math.floor(to * SR)); i++) p = Math.max(p, Math.abs(c.mono[i]));
  return p;
}

/** RMS in [from, to) seconds. */
export function rms(c: Capture, from: number, to: number): number {
  const a = Math.max(0, Math.floor(from * SR));
  const b = Math.min(c.frames, Math.floor(to * SR));
  let e = 0;
  for (let i = a; i < b; i++) e += c.mono[i] * c.mono[i];
  return b > a ? Math.sqrt(e / (b - a)) : 0;
}

/**
 * Onset times in seconds: a 5 ms hop at least 9 dB louder than the loudest of
 * the previous 40 ms and above -45 dBFS, at most one per 70 ms.
 */
export function onsets(c: Capture): number[] {
  const hops = Math.floor(c.frames / HOP);
  const env = new Float32Array(hops);
  for (let h = 0; h < hops; h++) {
    let e = 0;
    for (let i = h * HOP; i < (h + 1) * HOP; i++) e += c.mono[i] * c.mono[i];
    env[h] = Math.sqrt(e / HOP);
  }
  const out: number[] = [];
  let last = -1;
  for (let h = 8; h < hops; h++) {
    let before = 0;
    for (let k = h - 8; k < h; k++) before = Math.max(before, env[k]);
    if (db(env[h]) > -45 && db(env[h]) - db(before) >= 9 && (last < 0 || h - last >= 14)) {
      // Refine to the first sample of the hop that clears a tenth of the hop's peak.
      let p = 0;
      for (let i = h * HOP; i < (h + 1) * HOP; i++) p = Math.max(p, Math.abs(c.mono[i]));
      let i = h * HOP;
      while (i < (h + 1) * HOP && Math.abs(c.mono[i]) < p * 0.1) i++;
      out.push(i / SR);
      last = h;
    }
  }
  return out;
}

/**
 * Brightness of [from, to): the energy of the first difference over the
 * energy of the signal. A low-pass filter closing drives it down.
 */
export function brightness(c: Capture, from: number, to: number): number {
  const a = Math.max(1, Math.floor(from * SR));
  const b = Math.min(c.frames, Math.floor(to * SR));
  let e = 0;
  let d = 0;
  for (let i = a; i < b; i++) {
    e += c.mono[i] * c.mono[i];
    const x = c.mono[i] - c.mono[i - 1];
    d += x * x;
  }
  return e > 1e-6 ? d / e : 0;
}

export interface Probe {
  duration: number;
  frames: number;
  fps: number;
}

export function probe(path: string): Probe {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames,r_frame_rate:format=duration", "-of", "json", path],
    { encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`ffprobe ${path}: ${r.stderr}`);
  const j = JSON.parse(r.stdout);
  const [n, d] = String(j.streams[0].r_frame_rate).split("/").map(Number);
  return { duration: Number(j.format.duration), frames: Number(j.streams[0].nb_read_frames), fps: n / (d || 1) };
}

/** Mean luma of a video region per frame: [time s, luma 0-255][]. */
export function lumaTrack(video: string, crop: { x: number; y: number; w: number; h: number }): [number, number][] {
  const r = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", video, "-vf", `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`, "-f", "null", "-"],
    { encoding: "utf8", maxBuffer: 64 << 20 },
  );
  if (r.status !== 0) throw new Error(`ffmpeg luma: ${r.stderr}`);
  const out: [number, number][] = [];
  let t = 0;
  for (const line of r.stdout.split("\n")) {
    const pts = /pts_time:([\d.]+)/.exec(line);
    if (pts) t = Number(pts[1]);
    const y = /YAVG=([\d.]+)/.exec(line);
    if (y) out.push([t, Number(y[1])]);
  }
  return out;
}

/** Times where a luma track jumps from dark to lit. */
export function rises(track: [number, number][], jump = 25): number[] {
  const out: number[] = [];
  for (let i = 1; i < track.length; i++) if (track[i][1] - track[i - 1][1] >= jump) out.push(track[i][0]);
  return out;
}

/** Writes interleaved s16le stereo as a WAV file. */
export function writeWav(path: string, pcm: Int16Array): void {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22);
  h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * 4, 28);
  h.writeUInt16LE(4, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  writeFileSync(path, Buffer.concat([h, data]));
}

/** The capture moved by `delay` seconds (silence in front, or cut) and cut or padded to `length` seconds. */
export function shifted(c: Capture, delay: number, length: number): Int16Array {
  const out = new Int16Array(Math.round(length * SR) * 2);
  const shift = Math.round(delay * SR);
  for (let i = 0; i < out.length / 2; i++) {
    const src = i - shift;
    if (src < 0 || src >= c.frames) continue;
    out[i * 2] = c.pcm[src * 2];
    out[i * 2 + 1] = c.pcm[src * 2 + 1];
  }
  return out;
}
