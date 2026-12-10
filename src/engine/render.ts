// Offline rendering: a second Engine, with the same sequencer and effect
// slots as live playback, driven faster than real time in the live block
// size. Used for Resample (a sequence) and audio export (the song).
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { writeWav24 } from "../audiofile.ts";
import type { Project } from "../model.ts";
import { SR } from "./dsp.ts";
import { BLOCK, Engine } from "./engine.ts";
import { installFx } from "./fx/index.ts";
import { sequenceFrames } from "./timing.ts";

export interface RenderOptions {
  /** Render one pass of this sequence (default: the first). Ignored with `song`. */
  sequence?: number;
  /** Render the song list once, from entry `from` (default 0). */
  song?: boolean;
  from?: number;
  /** Let voices ring out up to this long after the last bar, trimmed at silence. Default 0: the exact length. */
  tailSeconds?: number;
}

export interface RenderResult {
  l: Float32Array;
  r: Float32Array;
  frames: number;
  /** Frames up to the end of the last bar (the tail follows). */
  musicalFrames: number;
}

export type SampleMap = Iterable<[string, { l: Float32Array; r: Float32Array }]>;
export type Progress = (done: number, total: number) => void;

/** -96 dBFS: below this the tail is treated as silence. */
const SILENCE = 1.6e-5;
const PROGRESS_FRAMES = SR;

/** Exact length in frames of what `opts` renders, without the tail. */
export function renderLength(project: Project, opts: RenderOptions): number {
  let frames = 0;
  if (opts.song) {
    for (const index of project.song.slice(Math.max(0, opts.from ?? 0))) frames += sequenceFrames(project, index);
  } else frames = sequenceFrames(project, opts.sequence ?? 0);
  // Float error must not turn an exact length into one frame more.
  return Math.max(0, Math.ceil(frames - 1e-6));
}

/**
 * Renders a sequence or the song. The metronome, count-in and MAIN VOLUME
 * (an analogue pot on the hardware) are left out; kit volume and effects stay.
 * `setup` runs on the new engine before anything else (extra effect slots).
 */
export function renderOffline(
  project: Project,
  samples: SampleMap,
  opts: RenderOptions = {},
  onProgress?: Progress,
  setup?: (engine: Engine) => void,
): RenderResult {
  const e = new Engine();
  installFx(e);
  setup?.(e);
  for (const [id, a] of samples) e.apply({ type: "loadSample", id, l: a.l, r: a.r });
  e.apply({ type: "setProject", project: { ...project, metronome: "off", countIn: false, mainVolume: 1 } });
  if (opts.song) e.apply({ type: "playSong", from: opts.from ?? 0, once: true });
  else e.apply({ type: "play", sequence: opts.sequence ?? 0, once: true });

  const musical = renderLength(project, opts);
  const total = musical + Math.max(0, Math.round((opts.tailSeconds ?? 0) * SR));
  const l = new Float32Array(total);
  const r = new Float32Array(total);
  const bl = new Float32Array(BLOCK);
  const br = new Float32Array(BLOCK);
  let last = musical;
  let reported = 0;
  // The transport stops itself exactly at the end (`once`); the tail only lets voices ring out.
  for (let done = 0; done < total; done += BLOCK) {
    const n = Math.min(BLOCK, total - done);
    e.process(bl, br, n);
    l.set(bl.subarray(0, n), done);
    r.set(br.subarray(0, n), done);
    if (done + n > musical) {
      for (let i = Math.max(0, musical - done); i < n; i++) if (Math.abs(bl[i]) > SILENCE || Math.abs(br[i]) > SILENCE) last = done + i + 1;
    }
    if (onProgress && done - reported >= PROGRESS_FRAMES) {
      reported = done;
      onProgress(done, total);
    }
  }
  onProgress?.(total, total);
  const frames = Math.max(musical, Math.min(total, last));
  return { l: l.slice(0, frames), r: r.slice(0, frames), frames, musicalFrames: musical };
}

/** The same render in a worker thread, so the UI and the live engine keep running. */
export function renderInWorker(project: Project, samples: SampleMap, opts: RenderOptions = {}, onProgress?: Progress): Promise<RenderResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./render-worker.ts", import.meta.url), {
      workerData: { project, samples: [...samples].map(([id, a]) => [id, a.l, a.r]), opts },
    });
    let settled = false;
    worker.on("message", (msg: { t: "progress"; done: number; total: number } | ({ t: "done" } & RenderResult)) => {
      if (msg.t === "progress") onProgress?.(msg.done, msg.total);
      else {
        settled = true;
        resolve({ l: msg.l, r: msg.r, frames: msg.frames, musicalFrames: msg.musicalFrames });
        void worker.terminate();
      }
    });
    worker.on("error", (err) => {
      settled = true;
      reject(err);
    });
    worker.on("exit", (code) => {
      if (!settled) reject(new Error(`render worker exited (${code})`));
    });
  });
}

/** A file name from a typed name: unsafe characters become "-", and an existing file is never replaced. */
export function exportPath(dir: string, name: string): string {
  const base = name.trim().replace(/[^A-Za-z0-9 _.-]+/g, "-").replace(/^\.+/, "").slice(0, 64) || "song";
  let path = join(dir, `${base}.wav`);
  for (let n = 2; existsSync(path); n++) path = join(dir, `${base}-${n}.wav`);
  return path;
}

export const SONG_TAIL_SECONDS = 4;

/** Song export (audio mixdown): renders the song with its tail into `dir` as a 24-bit WAV. Returns the path. */
export async function exportSong(
  project: Project,
  samples: SampleMap,
  name: string,
  dir: string,
  opts: { worker?: boolean; onProgress?: Progress } = {},
): Promise<string> {
  const ropts: RenderOptions = { song: true, tailSeconds: SONG_TAIL_SECONDS };
  const out = opts.worker === false ? renderOffline(project, samples, ropts, opts.onProgress) : await renderInWorker(project, samples, ropts, opts.onProgress);
  mkdirSync(dir, { recursive: true });
  const path = exportPath(dir, name);
  writeWav24(path, out.l, out.r);
  return path;
}
