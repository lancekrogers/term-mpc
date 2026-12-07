// Audio engine. Fast path is a fresh `afplay` per trigger (validated at ~2ms
// overhead, inherently polyphonic). TUNE (playback rate), LENGTH (-t) and
// LEVEL (volume) are instant afplay flags. START offset and FILTER need real
// processing, so those render the segment through ffmpeg into a cache and play
// the cached file once ready (the original plays until then).
//
// Every child goes through proc.ts: capped concurrency, a stuck watchdog, and
// reaping on exit/signals — afplay spawned here once left 531 orphans behind.
import { spawnTracked, STUCK_MS, envInt } from "./proc.ts";
import { spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Sample } from "./wav.ts";

const FFMPEG = process.env.TERM_MPC_FFMPEG ?? "ffmpeg";
const AFPLAY = process.env.TERM_MPC_AFPLAY ?? "afplay";
const CACHE_DIR = join(tmpdir(), "term-mpc-cache");
const CACHE = new Map<string, string>();
const PENDING = new Set<string>();

/** Cache renders of a short segment are fast; a stuck ffmpeg dies quickly. */
const RENDER_STUCK_MS = envInt("TERM_MPC_RENDER_STUCK_MS", 15000);

/** How a pad plays its sample. All positions are fractions of the sample. */
export interface PadSound {
  /** Start point, 0..1. */
  start: number;
  /** End point, 0..1 (must be > start). */
  end: number;
  /** 0.5 = unity; maps to 0.5x..2x playback rate. */
  tune: number;
  /** 1 = fully open (bypass); lower = lower low-pass cutoff. */
  filter: number;
  /** Playback level 0..1 (multiplied with the sample's makeup gain). */
  level: number;
  /** Play the trimmed segment backwards. */
  reverse?: boolean;
}

export const defaultSound = (): PadSound => ({
  start: 0,
  end: 1,
  tune: 0.5,
  filter: 1,
  level: 1,
  reverse: false,
});

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Where playback failures are reported (so the UI can say "no sound because…"). */
let errorHandler: ((message: string) => void) | null = null;
export function setAudioErrorHandler(handler: ((message: string) => void) | null): void {
  errorHandler = handler;
}
function noteError(what: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  errorHandler?.(`${what} failed: ${message}`);
}

/** Whether the audio backends are on PATH — used to warn instead of silently failing. */
export function audioBackend(): { afplay: boolean; ffmpeg: boolean } {
  const has = (bin: string) => {
    try {
      return spawnSync("which", [bin], { stdio: "ignore" }).status === 0;
    } catch {
      return false;
    }
  };
  return { afplay: has(AFPLAY), ffmpeg: has(FFMPEG) };
}

export function rateOf(tune: number): number {
  return Math.pow(2, (clamp(tune, 0, 1) - 0.5) * 2);
}

/** 0..1 -> 200Hz..20kHz, or 0 for bypass. */
export function cutoffOf(filter: number): number {
  if (filter >= 0.995) return 0;
  return Math.round(200 * Math.pow(2, clamp(filter, 0, 1) * 6.6439));
}

/**
 * Resolves what afplay should play: the original file when no processing is
 * needed, else a cached render of the pad's segment (start offset, reverse and
 * low-pass — the things afplay can't do itself).
 */
function resolveSource(sample: Sample, snd: PadSound, startSec: number, lengthSec: number, onReady: () => void): string {
  const cutoff = cutoffOf(snd.filter);
  const reverse = snd.reverse === true;
  const needsRender = reverse || startSec > 0.01 || cutoff !== 0;
  if (!needsRender) return sample.path;
  const key = `${basename(sample.path, ".wav")}-${Math.round(startSec * 50)}-${Math.round(snd.filter * 64)}${reverse ? "-rev" : ""}`;
  const cached = CACHE.get(key);
  if (cached) return cached;
  const out = join(CACHE_DIR, `${key}.wav`);
  if (existsSync(out)) {
    CACHE.set(key, out);
    return out;
  }
  if (!PENDING.has(key)) {
    PENDING.add(key);
    try {
      mkdirSync(CACHE_DIR, { recursive: true });
    } catch {
      /* ignore */
    }
    const args = ["-hide_banner", "-loglevel", "error", "-y"];
    if (reverse) {
      // Cut the segment with atrim first, then reverse it — `areverse` buffers
      // its whole input, so a top-level -ss/-t would grab the wrong section.
      args.push("-i", sample.path);
      const filters = [
        `atrim=start=${startSec.toFixed(3)}:end=${(startSec + lengthSec).toFixed(3)}`,
        "asetpts=PTS-STARTPTS",
        "areverse",
      ];
      if (cutoff) filters.push(`lowpass=f=${cutoff}`);
      args.push("-af", filters.join(","));
    } else {
      if (startSec > 0.01) args.push("-ss", startSec.toFixed(3));
      args.push("-i", sample.path);
      if (cutoff) args.push("-af", `lowpass=f=${cutoff}`);
    }
    args.push("-c:a", "pcm_s16le", out);
    const child = spawnTracked(RENDER_STUCK_MS, FFMPEG, args);
    child.on("error", (err) => {
      PENDING.delete(key);
      noteError("ffmpeg", err);
    });
    child.on("exit", (code) => {
      PENDING.delete(key);
      if (code === 0 && existsSync(out)) {
        CACHE.set(key, out);
        onReady();
      }
    });
  }
  return sample.path;
}

/** Plays a pad: instantly starts afplay honoring the pad's trim/tune/filter/level. Returns the child (for Note On). */
export function triggerSample(sample: Sample, snd: PadSound, onReady: () => void): ChildProcess {
  const start = clamp(snd.start, 0, 0.97);
  const end = clamp(Math.max(snd.end, start + 0.02), 0, 1);
  const startSec = start * sample.duration;
  const lengthSec = (end - start) * sample.duration;

  const src = resolveSource(sample, snd, startSec, lengthSec, onReady);
  const args: string[] = [];
  const cut = lengthSec < sample.duration - 0.03;
  if (cut) args.push("-t", lengthSec.toFixed(3));
  const rate = rateOf(snd.tune);
  if (Math.abs(rate - 1) > 0.001) args.push("-r", rate.toFixed(4));
  const volume = sample.gain * clamp(snd.level, 0.05, 4);
  if (Math.abs(volume - 1) > 0.02) args.push("-v", volume.toFixed(3));
  args.push(src);
  // afplay's -t is media time, so a voice lives media/rate plus CoreAudio
  // startup; anything still alive past that plus STUCK_MS is wedged.
  const mediaSec = cut ? lengthSec : sample.duration - startSec;
  const child = spawnTracked((mediaSec / rate) * 1000 + STUCK_MS, AFPLAY, args);
  child.on("error", (err) => noteError("afplay", err));
  return child;
}

/** Plays a file once at a volume: the metronome and other plain one-shots. */
export function playFile(path: string, volume = 1, mediaSec = 1): void {
  const args: string[] = [];
  if (Math.abs(volume - 1) > 0.01) args.push("-v", Math.max(0, volume).toFixed(2));
  args.push(path);
  const child = spawnTracked(mediaSec * 1000 + STUCK_MS, AFPLAY, args);
  child.on("error", (err) => noteError("afplay", err));
}