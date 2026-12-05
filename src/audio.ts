// Audio engine. Fast path is a fresh `afplay` per trigger (validated at ~2ms
// overhead, inherently polyphonic). TUNE maps onto afplay's playback rate for
// instant pitch/speed. TRIM (start offset) and FILTER (low-pass) aren't possible
// with afplay alone, so those two are rendered on demand by ffmpeg into a cache
// and played back once ready; the original is used until then.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Sample } from "./wav.ts";

export interface KnobValues {
  /** 0 = no trim, 1 = start 90% in. */
  trim: number;
  /** 0.5 = unity; maps to 0.5x..2x playback rate. */
  tune: number;
  /** 1 = fully open (bypass); lower = lower low-pass cutoff. */
  filter: number;
  /** Per-pad velocity, 0..1, multiplied into the playback volume. 1 by default. */
  velocity?: number;
}

const CACHE_DIR = join(tmpdir(), "term-mpc-cache");
const CACHE = new Map<string, string>();
const PENDING = new Set<string>();

export function rateOf(tune: number): number {
  return Math.pow(2, (tune - 0.5) * 2);
}

/** 0..1 -> 200Hz..20kHz, or 0 for bypass. */
function cutoffOf(filter: number): number {
  if (filter >= 0.995) return 0;
  return Math.round(200 * Math.pow(2, filter * 6.6439));
}

function render(
  src: string,
  key: string,
  trim: number,
  filter: number,
  duration: number,
  onReady: () => void,
): string {
  if (trim <= 0.002 && filter >= 0.995) return src;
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
    const ss = trim * duration;
    if (ss > 0.01) args.push("-ss", ss.toFixed(3));
    args.push("-i", src);
    const cutoff = cutoffOf(filter);
    if (cutoff) args.push("-af", `lowpass=f=${cutoff}`);
    args.push("-c:a", "pcm_s16le", out);
    const child = spawn(process.env.TERM_MPC_FFMPEG ?? "ffmpeg", args, { stdio: "ignore" });
    child.on("error", () => PENDING.delete(key));
    child.on("exit", (code) => {
      PENDING.delete(key);
      if (code === 0 && existsSync(out)) {
        CACHE.set(key, out);
        onReady();
      }
    });
  }
  return src;
}

/** Triggers a pad: instantly starts afplay on the best available audio for the knobs. */
export function triggerSample(sample: Sample, knobs: KnobValues, onReady: () => void): void {
  const key = `${basename(sample.path, ".wav")}-${Math.round(knobs.trim * 128)}-${Math.round(
    knobs.filter * 128,
  )}`;
  const src = render(sample.path, key, knobs.trim, knobs.filter, sample.duration, onReady);
  const args: string[] = [];
  const rate = rateOf(knobs.tune);
  if (Math.abs(rate - 1) > 0.001) args.push("-r", rate.toFixed(4));
  const volume = sample.gain * (knobs.velocity ?? 1);
  if (Math.abs(volume - 1) > 0.01) args.push("-v", Math.max(0, volume).toFixed(3));
  args.push(src);
  spawn("afplay", args, { stdio: "ignore" }).on("error", () => {
    /* ignore */
  });
}

/** Plays a file once at a volume: the metronome and other plain one-shots. */
export function playFile(path: string, volume = 1): void {
  const args: string[] = [];
  if (Math.abs(volume - 1) > 0.01) args.push("-v", Math.max(0, volume).toFixed(2));
  args.push(path);
  spawn("afplay", args, { stdio: "ignore" }).on("error", () => {
    /* ignore */
  });
}
