// Checks a demo run in /tmp/term-mpc-demo against what demos/term-mpc.tape
// plays, and works out where the captured audio sits in the video. Every check
// fails closed: a missing file or measurement is a failure.
//
//   node --experimental-strip-types demos/check.ts   re-checks the last run
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { join } from "node:path";
import { brightness, db, lumaTrack, onsets, peak, probe, readCapture, rises, rms, SR, type Capture } from "./media.ts";

export const DEMO = "/tmp/term-mpc-demo";
export const ROOT = join(import.meta.dirname, "..");

/** What the tape does, as the checks expect to find it. */
export const TAPE = {
  /** z c x c z v before playback: pads 1 3 2 3 1 4. */
  opening: [0, 2, 1, 2, 0, 3],
  /** Sequence 2 (index 1) plays; four hits of pad 15 (index 14) are recorded into it, quantized. */
  sequence: 1,
  recordedPad: 14,
  recordedHits: 4,
  quantTicks: 240,
  /** One pad 1 hit after STOP. */
  closingPad: 0,
  knobFx: "LP Filter",
};

/** Where pads 1-4 and 15 light up in the 1300x820 video: inside columns 33, 48, 63 and 78, rows 31 and 19. */
const PAD_CROPS: Record<number, { x: number; y: number; w: number; h: number }> = {
  0: { x: 364, y: 691, w: 90, h: 18 },
  1: { x: 518, y: 691, w: 90, h: 18 },
  2: { x: 672, y: 691, w: 90, h: 18 },
  3: { x: 826, y: 691, w: 90, h: 18 },
  14: { x: 672, y: 431, w: 90, h: 18 },
};
/** The L/R level meters: two vertical bars right of the display (columns 96-98, rows 2-11). */
const METER_CROP = { x: 1006, y: 64, w: 28, h: 214 };

const SILENT = 0.001; // -60 dBFS
/** Tolerated distance between a pad lighting and its sound, after alignment: two frames. */
const SYNC_TOLERANCE = 0.08;


export interface Result {
  name: string;
  ok: boolean;
  detail: string;
}

export interface Analysis {
  results: Result[];
  /** The capture's loud parts (seconds from its frame 0): the opening pads, the beat, the last hit. */
  parts: [number, number][];
}

export interface Timing {
  /** Wall clock (ms) at which VHS captured each video frame, in order. */
  frames: number[];
  /** Seconds from the first video frame to capture frame 0, less the engine lead. */
  audioDelay: number;
  /** Seconds the retimed video lasts. */
  length: number;
}

const read = (name: string) => readFileSync(join(DEMO, name), "utf8");

/** Runs of audio louder than -60 dBFS, split at silences of at least `gap` seconds. */
function sections(c: Capture, gap: number): [number, number][] {
  const out: [number, number][] = [];
  const step = 0.05;
  let start = -1;
  let quiet = 0;
  for (let t = 0; t < c.frames / SR; t += step) {
    const loud = peak(c, t, t + step) >= SILENT;
    if (loud) {
      if (start < 0) start = t;
      quiet = 0;
    } else if (start >= 0 && (quiet += step) >= gap) {
      out.push([start, t - quiet + step]);
      start = -1;
    }
  }
  if (start >= 0) out.push([start, c.frames / SR]);
  return out;
}

/** Pad-light times that belong to one pad: rises shared by three or more pads are screen changes. */
export function padRises(video: string, pads: number[]): Map<number, number[]> {
  const all = new Map<number, number[]>();
  for (const pad of new Set([...pads, 0, 1, 2, 3])) all.set(pad, rises(lumaTrack(video, PAD_CROPS[pad])));
  const shared = (t: number) => [...all.values()].filter((r) => r.some((u) => Math.abs(u - t) < 0.06)).length >= 3;
  const out = new Map<number, number[]>();
  for (const pad of pads) out.set(pad, (all.get(pad) ?? []).filter((t) => !shared(t)));
  return out;
}

function correlation(a: number[], b: number[]): number {
  const ma = a.reduce((x, y) => x + y, 0) / a.length;
  const mb = b.reduce((x, y) => x + y, 0) / b.length;
  let s = 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < a.length; i++) {
    s += (a[i] - ma) * (b[i] - mb);
    sa += (a[i] - ma) ** 2;
    sb += (b[i] - mb) ** 2;
  }
  return sa > 0 && sb > 0 ? s / Math.sqrt(sa * sb) : 0;
}

export function nearest(list: number[], t: number): number | null {
  let best: number | null = null;
  for (const x of list) if (best === null || Math.abs(x - t) < Math.abs(best - t)) best = x;
  return best;
}

export function analyze(): Analysis {
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push({ name, ok, detail });
  const guard = (name: string, run: () => void) => {
    try {
      run();
    } catch (err) {
      check(name, false, (err as Error).message);
    }
  };

  // ---- the app's own run ----
  guard("app exited 0", () => {
    const code = read("exit.code").trim();
    check("app exited 0", code === "0", `exit code ${code}`);
  });
  guard("app wrote nothing to stderr", () => {
    const err = read("app.stderr");
    check("app wrote nothing to stderr", err.trim() === "", err.trim().slice(0, 200) || "empty");
  });
  check(
    "no input device or file conversion was attempted",
    !existsSync(join(DEMO, "ffmpeg-calls.log")),
    existsSync(join(DEMO, "ffmpeg-calls.log")) ? read("ffmpeg-calls.log").slice(0, 200) : "the ffmpeg stub was never called",
  );
  guard("no term-mpc process is left", () => {
    const pid = Number(read("app.pid").trim());
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    const ps = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout ?? "";
    // Anything the app could have started runs from the demo folder (the ffmpeg stub, a sink helper in its cache).
    const left = ps
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.split(/\s+/)[1]?.startsWith(`${DEMO}/`));
    check("no term-mpc process is left", Number.isInteger(pid) && pid > 0 && !alive && left.length === 0, alive ? `pid ${pid} still running` : left.length ? left.join("; ") : `pid ${pid} gone, nothing else under the demo paths`);
  });

  // ---- the capture ----
  let stamp: { startEpochMs: number; leadFrames: number; frames?: number; endEpochMs?: number; worker: boolean } | null = null;
  guard("capture closed cleanly by a worker engine", () => {
    stamp = JSON.parse(read("capture.raw.json"));
    const s = stamp!;
    const size = existsSync(join(DEMO, "capture.raw")) ? readFileSync(join(DEMO, "capture.raw")).length : -1;
    const wall = s.endEpochMs !== undefined ? (s.endEpochMs - s.startEpochMs) / 1000 : NaN;
    const audio = (s.frames ?? NaN) / SR;
    const ok = s.worker === true && s.frames !== undefined && size === s.frames * 4 && Math.abs(audio - wall) / wall < 0.005;
    check("capture closed cleanly by a worker engine", ok, `worker ${s.worker}, ${s.frames} frames = ${audio.toFixed(3)} s of audio over ${wall.toFixed(3)} s of wall clock`);
  });

  let c: Capture | null = null;
  let hits: number[] = [];
  let parts: [number, number][] = [];
  guard("audio sections", () => {
    c = readCapture(join(DEMO, "capture.raw"));
    hits = onsets(c);
    parts = sections(c, 0.6);
  });
  const cap = c as Capture | null;
  if (cap) {
    const first = hits[0] ?? NaN;
    check(
      "silent until the first pad hit",
      first > 0.5 && peak(cap, 0, first - 0.005) < SILENT,
      `first onset at ${first.toFixed(3)} s; peak before it ${db(peak(cap, 0, Math.max(0, first - 0.005))).toFixed(1)} dBFS`,
    );
    const describe = parts.map(([a, b]) => `${a.toFixed(2)}-${b.toFixed(2)}`).join(" ");
    check("audio comes in three parts: pads, the beat, the last hit", parts.length === 3, `${parts.length} parts: ${describe}`);
    if (parts.length === 3) {
      const [open, beat, close] = parts;
      const inside = ([a, b]: [number, number]) => hits.filter((t) => t >= a - 0.01 && t < b);
      check("one onset per opening pad tap", inside(open).length === TAPE.opening.length, `${inside(open).length} onsets for ${TAPE.opening.length} taps`);
      const len = beat[1] - beat[0];
      const rate = inside(beat).length / len;
      let quietest = 0;
      for (let t = beat[0]; t + 1 <= beat[1]; t += 0.5) quietest = Math.min(quietest, db(rms(cap, t, t + 1)));
      check("the beat plays without dropouts", len > 25 && rate > 2 && quietest > -40, `${len.toFixed(1)} s, ${rate.toFixed(1)} onsets/s, quietest second ${quietest.toFixed(1)} dBFS`);
      check("one onset for the last hit, then silence", inside(close).length === 1 && cap.frames / SR - close[1] > 0.5, `${inside(close).length} onset(s), ${(cap.frames / SR - close[1]).toFixed(2)} s of silence after`);

      // The filter sweep: a stretch of the beat goes dark, then opens again.
      const windows: number[] = [];
      for (let t = beat[0]; t + 0.5 <= beat[1]; t += 0.5) windows.push(brightness(cap, t, t + 0.5));
      const median = windows.slice().sort((x, y) => x - y)[Math.floor(windows.length / 2)];
      let run = 0;
      let longest = 0;
      let end = -1;
      windows.forEach((w, i) => {
        run = w < median * 0.1 ? run + 1 : 0;
        if (run > longest) {
          longest = run;
          end = i;
        }
      });
      const after = windows.slice(end + 1);
      const reopened = after.filter((w) => w > median * 0.5).length;
      check(
        "the Knob FX sweep audibly darkens the beat and opens again",
        longest * 0.5 >= 2 && reopened >= 4,
        `${(longest * 0.5).toFixed(1)} s below a tenth of the beat's median brightness (${median.toFixed(3)}), ${reopened} bright half-seconds after`,
      );
    }
  }

  // ---- the saved project ----
  guard("the saved project holds the recorded hits", () => {
    const shipped = JSON.parse(readFileSync(join(ROOT, "content", "demos", "Starter Beat", "project.json"), "utf8"));
    const saved = JSON.parse(read("state.json"));
    const before = shipped.sequences[TAPE.sequence].events as { tick: number; pad: number }[];
    const after = saved.sequences[TAPE.sequence].events as { tick: number; pad: number }[];
    const added = after.filter((e) => e.pad === TAPE.recordedPad);
    const others = after.filter((e) => e.pad !== TAPE.recordedPad);
    const onGrid = added.every((e) => e.tick % TAPE.quantTicks === 0);
    const ok = added.length === TAPE.recordedHits && onGrid && others.length === before.length && before.every((e) => e.pad !== TAPE.recordedPad) && saved.recQuantize === true;
    check("the saved project holds the recorded hits", ok, `${added.length} hits of pad ${TAPE.recordedPad + 1} at ticks ${added.map((e) => e.tick).join(", ")} (grid ${TAPE.quantTicks}: ${onGrid}); ${others.length}/${before.length} original events kept`);
    const fx = saved.knobFx;
    check(
      "the saved project kept the effects the tape set",
      fx?.type === TAPE.knobFx && fx.pads.every(Boolean) && fx.on === false && saved.padFx?.latch === true,
      `Knob FX ${fx?.type}, all pads ${fx?.pads.every(Boolean)}, on ${fx?.on}; Pad FX latch ${saved.padFx?.latch}`,
    );
  });

  // ---- what the video shows ----
  guard("nothing private on screen", () => {
    const text = read("screen.txt");
    const user = userInfo().username;
    const needles = ["/Users/", homedir(), user, hostname().split(".")[0], ROOT].filter((n) => n.length >= 4);
    const found = needles.filter((n) => text.includes(n));
    check("nothing private on screen", found.length === 0 && text.includes("MPC SAMPLE"), found.length ? `found ${found.length} private string(s)` : `${text.length} chars of screen text, no home path, user or host name`);
  });

  return { results, parts: cap ? parts : [] };
}

/**
 * Where the audio goes: VHS stamps no times on its frames, but writes each one
 * as it captures it, so frames.json (the files' write times, collected by the
 * runner) says when every frame was taken. The video is rebuilt on those times
 * and the capture placed by its own start stamp.
 */
export function timing(): { timing: Timing | null; results: Result[] } {
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push({ name, ok, detail });
  try {
    const frames: number[] = JSON.parse(read("frames.json"));
    const video = probe(join(DEMO, "video.mp4"));
    const show = Number(read("show.stamp")) * 1000;
    const hide = Number(read("hide.stamp")) * 1000;
    const stamp = JSON.parse(read("capture.raw.json"));
    const span = (frames[frames.length - 1] - frames[0]) / 1000;
    const steps = frames.slice(1).map((t, i) => t - frames[i]);
    check(
      "every video frame has a capture time",
      frames.length === video.frames && frames.length > 100 && steps.every((d) => d > 0),
      `${frames.length} frame times for ${video.frames} frames in VHS's video`,
    );
    check(
      "the frame times agree with the Show and Hide stamps",
      Math.abs(frames[0] - show) < 150 && hide - frames[frames.length - 1] > -150 && hide - frames[frames.length - 1] < 400,
      `first frame ${Math.round(frames[0] - show)} ms after the Show stamp, last ${Math.round(hide - frames[frames.length - 1])} ms before the Hide stamp`,
    );
    const drift = span - (video.frames - 1) / video.fps;
    check(
      "VHS's frame loss is measured and corrected",
      Math.abs(drift) < 0.1 * span,
      `VHS's video runs ${((video.frames - 1) / video.fps).toFixed(2)} s at ${video.fps} fps; the frames span ${span.toFixed(2)} s of wall clock (${((drift / span) * 100).toFixed(1)} % lost, frame gaps ${Math.min(...steps).toFixed(0)}-${Math.max(...steps).toFixed(0)} ms); rebuilt on the capture times`,
    );
    const last = steps.slice().sort((x, y) => x - y)[steps.length >> 1];
    const audioDelay = (stamp.startEpochMs - frames[0]) / 1000 - stamp.leadFrames / SR;
    return { timing: { frames, audioDelay, length: span + last / 1000 }, results };
  } catch (err) {
    check("every video frame has a capture time", false, (err as Error).message);
    return { timing: null, results };
  }
}

/**
 * A frame's file is written a little after the screen was grabbed, so the
 * frame times run late by a constant. The opening taps (clean hits, nothing
 * else playing) measure it; the hits later in the video then check it.
 */
export function calibrate(t: Timing, parts: [number, number][]): { offset: number; results: Result[] } {
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push({ name, ok, detail });
  try {
    if (parts.length !== 3) throw new Error("no opening section");
    const fps = probe(join(DEMO, "video.mp4")).fps;
    const at = (v: number) => (t.frames[Math.min(t.frames.length - 1, Math.round(v * fps))] - t.frames[0]) / 1000;
    const heard = onsets(readCapture(join(DEMO, "capture.raw"))).map((o) => o + t.audioDelay);
    const [from, to] = [parts[0][0] + t.audioDelay - 0.3, parts[0][1] + t.audioDelay];
    const lit = padRises(join(DEMO, "video.mp4"), [...new Set(TAPE.opening)]);
    const res = [...lit.values()]
      .flat()
      .map(at)
      .filter((v) => v >= from && v <= to)
      .map((v) => v - (nearest(heard, v) ?? 1e9));
    const ok = res.length === TAPE.opening.length && Math.max(...res) - Math.min(...res) <= SYNC_TOLERANCE;
    const offset = res.reduce((x, y) => x + y, 0) / res.length;
    check(
      "the frame-time latency is constant over the opening taps",
      ok && Math.abs(offset) < 0.15,
      `pads light ${res.map((r) => Math.round(r * 1000)).join(" ")} ms after their sound on the frame times; ${Math.round(offset * 1000)} ms taken off`,
    );
    return { offset: ok ? offset : 0, results };
  } catch (err) {
    check("the frame-time latency is constant over the opening taps", false, (err as Error).message);
    return { offset: 0, results };
  }
}

/**
 * The finished video, measured as a viewer gets it: decoded audio onsets
 * against the frames where pads light. Nothing here was used to align it.
 */
export function checkSync(file: string, parts: [number, number][], audioDelay: number): Result[] {
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push({ name, ok, detail });
  try {
    const raw = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "s16le", "-ac", "2", "-ar", String(SR), "-"], { maxBuffer: 1 << 30 });
    if (raw.status !== 0) throw new Error(`decoding ${file}: ${raw.stderr}`);
    const buf = raw.stdout as Buffer;
    const pcm = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
    const frames = Math.floor(pcm.length / 2);
    const mono = new Float32Array(frames);
    for (let i = 0; i < frames; i++) mono[i] = (pcm[i * 2] + pcm[i * 2 + 1]) / 65536;
    const heard = onsets({ mono, pcm, frames });
    const info = probe(file);
    check("the video carries the sound", frames / SR > info.duration - 0.2 && heard.length > 50, `${(frames / SR).toFixed(2)} s of audio in ${info.duration.toFixed(2)} s of video, ${heard.length} onsets`);
    if (parts.length !== 3) throw new Error("no audio sections to look in");
    const [open, beat, close] = parts.map(([a, b]) => [a + audioDelay, b + audioDelay] as [number, number]);
    const lit = padRises(file, [...new Set([...TAPE.opening, TAPE.recordedPad])]);
    const pairs = (pad: number, [from, to]: [number, number]) =>
      (lit.get(pad) ?? [])
        .filter((v) => v >= from - 0.3 && v <= to)
        .map((v) => {
          const o = nearest(heard, v);
          return o === null ? 1e9 : v - o;
        });
    const opening = [...new Set(TAPE.opening)].flatMap((pad) => pairs(pad, open));
    const recorded = pairs(TAPE.recordedPad, beat);
    const closing = pairs(TAPE.closingPad, close);
    const ms = (r: number[]) => r.map((x) => Math.round(x * 1000)).join(" ");
    const within = (r: number[]) => r.every((x) => Math.abs(x) <= SYNC_TOLERANCE);
    check(
      "each opening pad lights with its sound (these set the latency)",
      opening.length === TAPE.opening.length && within(opening),
      `${opening.length} of ${TAPE.opening.length}; video minus audio, ms: ${ms(opening)}`,
    );
    check(
      "the recorded claps light their pad during the beat",
      recorded.length >= TAPE.recordedHits,
      `${recorded.length} lights of pad ${TAPE.recordedPad + 1}; nearest onset, ms: ${ms(recorded)} (a busy mix masks some onsets, so the meter below checks sync here)`,
    );
    // During the beat single onsets blur, so line up the level meter with the
    // sound's level over 7 s stretches instead, start to end.
    const meter = lumaTrack(file, METER_CROP);
    const level = (t: number) => Math.max(-60, db(peak({ mono, pcm, frames }, t - 0.03, t)));
    const lags: string[] = [];
    let steady = true;
    let lo = Infinity;
    let hi = -Infinity;
    for (let a = beat[0]; a + 5 <= beat[1]; a += 7) {
      const pts = meter.filter(([t]) => t >= a && t < Math.min(a + 7, beat[1]));
      let best = -1;
      let lag = 0;
      for (let l = -0.3; l <= 0.3; l += 0.005) {
        const r = correlation(pts.map((p) => p[1]), pts.map(([t]) => level(t - l)));
        if (r > best) [best, lag] = [r, l];
      }
      lags.push(`${Math.round(a)}s ${Math.round(lag * 1000)} ms (r ${best.toFixed(2)})`);
      steady &&= best >= 0.6 && Math.abs(lag) <= SYNC_TOLERANCE;
      lo = Math.min(lo, lag);
      hi = Math.max(hi, lag);
    }
    check(
      "the level meter follows the sound with no drift, start to end of the beat",
      lags.length >= 4 && steady && hi - lo <= 0.06,
      `meter minus sound per stretch: ${lags.join("; ")}`,
    );
    check("the last hit lights with its sound", closing.length === 1 && within(closing), `ms: ${ms(closing)}`);
  } catch (err) {
    check("audio and video line up", false, (err as Error).message);
  }
  return results;
}

/** Prints the results; true when every check passed. */
export function report(results: Result[]): boolean {
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}\n      ${r.detail}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} of ${results.length} checks FAILED` : `\nall ${results.length} checks passed`);
  return failed === 0 && results.length > 0;
}

if (import.meta.main) {
  const run = analyze();
  const t = timing();
  const cal = t.timing ? calibrate(t.timing, run.parts) : { offset: 0, results: [] };
  const sync = t.timing ? checkSync(join(DEMO, "out", "term-mpc.mp4"), run.parts, t.timing.audioDelay + cal.offset) : [];
  process.exit(report([...run.results, ...t.results, ...cal.results, ...sync]) ? 0 : 1);
}
