// Real-device check of the input path on macOS through a silent loopback:
// known signals are played into BlackHole 16ch with ffmpeg's audiotoolbox
// output (by that device's index, never the default output) and captured
// back through sampler.ts. Nothing reaches a speaker and no microphone is
// opened. Opt-in: runs only with TERM_MPC_LOOPBACK=1, and skips when not on
// macOS or when the loopback device is missing.
//
//   TERM_MPC_LOOPBACK=1 node --experimental-strip-types scripts/input-loopback.ts
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { osOf } from "../src/platform.ts";
import { captureHelper, inputSources, listAudioDevices, startRecording, streamInput, systemAudioDevice } from "../src/sampler.ts";

export const DEVICE = process.env.TERM_MPC_LOOPBACK_DEVICE ?? "BlackHole 16ch";
const FFMPEG = process.env.TERM_MPC_FFMPEG ?? "ffmpeg";
const SR = 44100;

/** The loopback's index among ffmpeg's audiotoolbox outputs. An out-of-range index makes ffmpeg list and fail before opening anything. */
export function outputIndex(name = DEVICE): number | null {
  const out = spawnSync(FFMPEG, ["-hide_banner", "-f", "lavfi", "-i", "anullsrc", "-t", "0.01", "-f", "audiotoolbox", "-list_devices", "true", "-audio_device_index", "999999", "-"], {
    encoding: "utf8",
  });
  for (const line of out.stderr.split("\n")) {
    const m = /\[(\d+)\]\s+(.+?), \S+\s*$/.exec(line);
    if (m && m[2].trim() === name) return Number(m[1]);
  }
  return null;
}

/** Plays one aevalsrc expression per channel into the loopback output; resolves when done. */
export function play(index: number, channels: string[], seconds: number): Promise<void> {
  const src = `aevalsrc=${channels.join("|")}:s=48000:d=${seconds}`;
  const child = spawn(FFMPEG, ["-hide_banner", "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i", src, "-f", "audiotoolbox", "-audio_device_index", String(index), "-"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  return new Promise((resolve) => child.on("close", () => resolve()));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Take {
  l: Float32Array;
  r: Float32Array;
  rate: number | null;
  firstMs: number;
  spanMs: number;
  /** Wall time (performance.now) at which each received block ended, with its end frame. */
  marks: [number, number][];
}

/** Streams the device for `ms` through streamInput while `during` runs. */
async function capture(index: number, ms: number, during: () => Promise<void>): Promise<Take> {
  const l: number[] = [];
  const r: number[] = [];
  const marks: [number, number][] = [];
  const t0 = performance.now();
  let first = -1;
  const s = streamInput(
    index,
    (a, b) => {
      if (first < 0) first = performance.now();
      for (let i = 0; i < a.length; i++) {
        l.push(a[i]);
        r.push(b[i]);
      }
      marks.push([performance.now(), l.length]);
    },
    () => {},
    DEVICE,
  );
  await Promise.all([sleep(ms), during()]);
  s.stop();
  const rate = s.rate;
  return { l: Float32Array.from(l), r: Float32Array.from(r), rate, firstMs: first - t0, spanMs: performance.now() - first, marks };
}

export function peak(x: Float32Array, from = 0, to = x.length): number {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(x[i]));
  return p;
}

/** First and last frame above `level`. */
export function extent(x: Float32Array, level = 0.01): [number, number] {
  let on = -1;
  let off = -1;
  for (let i = 0; i < x.length; i++)
    if (Math.abs(x[i]) > level) {
      if (on < 0) on = i;
      off = i;
    }
  return [on, off];
}

/** Samples where a pure tone breaks its own recurrence: each lost or repeated block shows up as one or two. */
export function breaks(x: Float32Array, hz: number, rate: number, from: number, to: number, tol = 0.02): number {
  const k = 2 * Math.cos((2 * Math.PI * hz) / rate);
  let n = 0;
  for (let i = from + 2; i < to; i++) if (Math.abs(k * x[i - 1] - x[i - 2] - x[i]) > tol) n++;
  return n;
}

/** Frequency from rising zero crossings, interpolated, over [from, to). */
export function frequency(x: Float32Array, rate: number, from: number, to: number): number {
  let first = -1;
  let last = -1;
  let count = 0;
  for (let i = from + 1; i < to; i++) {
    if (x[i - 1] < 0 && x[i] >= 0) {
      const at = i - 1 + -x[i - 1] / (x[i] - x[i - 1]);
      if (first < 0) first = at;
      last = at;
      count++;
    }
  }
  return count > 1 ? ((count - 1) * rate) / (last - first) : 0;
}

/** Magnitude of `hz` in [from, to) (Goertzel), as a peak amplitude. */
export function tone(x: Float32Array, hz: number, rate: number, from: number, to: number): number {
  const w = (2 * Math.PI * hz) / rate;
  const c = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < to; i++) {
    const s = x[i] + c * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  const re = s1 - s2 * Math.cos(w);
  const im = s2 * Math.sin(w);
  return (2 * Math.hypot(re, im)) / (to - from);
}

const results: { check: string; value: string; pass: boolean }[] = [];
function report(check: string, value: string, pass: boolean): void {
  results.push({ check, value, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${check}: ${value}`);
}

const SINE = (hz: number, amp: number) => `${amp}*sin(2*PI*${hz}*t)`;

async function main(): Promise<number> {
  if (process.env.TERM_MPC_LOOPBACK !== "1") {
    console.log("skipped: set TERM_MPC_LOOPBACK=1 to capture from the loopback device");
    return 0;
  }
  if (osOf() !== "mac") {
    console.log("skipped: the loopback check is macOS only");
    return 0;
  }
  const devices = await listAudioDevices();
  const input = devices.find((d) => d.name === DEVICE);
  const out = outputIndex();
  if (!input || out === null) {
    console.log(`skipped: no "${DEVICE}" ${input ? "output" : "input"} device`);
    return 0;
  }
  const helper = await captureHelper();
  const list = helper ? spawnSync(helper, ["--list"], { encoding: "utf8" }).stdout : "";
  const listed = list.split("\n").find((line) => line.split("\t")[2] === DEVICE);
  const nominal = listed ? Number(listed.split("\t")[1]) : 0;
  report("device listing", `avfoundation [${input.index}] ${input.name}; output index ${out}; helper lists it (${listed?.replace(/\t/g, " ") ?? "missing"})`, !!listed);
  const system = systemAudioDevice(devices);
  report("system-audio shortcut", `picks "${system?.name ?? "none"}"; K1 lists ${inputSources(devices).length} sources`, !!system);

  // A 1 kHz tone at -6 dBFS on channels 1 and 2, 10 s: rate, pitch, level, no
  // lost blocks. The player itself can glitch under load, so a broken take is
  // tried again (up to three times) and every attempt is shown.
  const seconds = 10;
  let a: Take | null = null;
  let mid: [number, number] = [0, 0];
  let lost = -1;
  for (let attempt = 1; attempt <= 3 && lost !== 0; attempt++) {
    a = await capture(input.index, (seconds + 2) * 1000, () => sleep(500).then(() => play(out, [SINE(1000, 0.5), SINE(1000, 0.5)], seconds)));
    const [on, off] = extent(a.l);
    mid = [on + SR / 10, off - SR / 10];
    lost = breaks(a.l, 1000, SR, mid[0], mid[1]);
    if (lost !== 0) console.log(`info  attempt ${attempt}: ${lost} breaks; trying again`);
  }
  if (!a) return 1;
  const [on, off] = extent(a.l);
  const len = (off - on + 1) / SR;
  report("stream rate", `${a.rate} Hz reported (device nominal ${nominal} Hz); first audio ${a.firstMs.toFixed(0)} ms after start`, a.rate === nominal && a.firstMs < 500);
  report("stream frames vs wall clock", `${a.l.length} frames in ${(a.spanMs / 1000).toFixed(2)} s = ${(a.l.length / (a.spanMs / 1000)) | 0} /s`, Math.abs(a.l.length / (a.spanMs / 1000) / SR - 1) < 0.02);
  report("tone length", `${len.toFixed(3)} s of ${seconds} s`, Math.abs(len - seconds) < 0.05);
  const hz = frequency(a.l, SR, mid[0], mid[1]);
  report("tone pitch", `${hz.toFixed(2)} Hz (1000 played)`, Math.abs(hz - 1000) < 1);
  report("tone continuity", `${lost} breaks over ${((mid[1] - mid[0]) / SR).toFixed(1)} s`, lost === 0);
  const pl = peak(a.l, mid[0], mid[1]);
  const pr = peak(a.r, mid[0], mid[1]);
  report("tone level", `peak L ${pl.toFixed(4)} R ${pr.toFixed(4)} (0.5 played)`, Math.abs(pl - 0.5) < 0.01 && Math.abs(pr - 0.5) < 0.01);

  // Channel mapping: 1 kHz on ch1, 1.5 kHz on ch2, 2 kHz on ch3.
  const c = await capture(input.index, 3000, () => sleep(400).then(() => play(out, [SINE(1000, 0.5), SINE(1500, 0.25), SINE(2000, 0.4)], 2)));
  const [con, coff] = extent(c.l);
  const span = [con + SR / 10, coff - SR / 10] as const;
  const L = [1000, 1500, 2000].map((f) => tone(c.l, f, SR, span[0], span[1]));
  const R = [1000, 1500, 2000].map((f) => tone(c.r, f, SR, span[0], span[1]));
  report(
    "channel map",
    `L 1k/1.5k/2k = ${L.map((v) => v.toFixed(3)).join("/")}, R = ${R.map((v) => v.toFixed(3)).join("/")}`,
    Math.abs(L[0] - 0.5) < 0.03 && L[1] < 0.005 && L[2] < 0.005 && Math.abs(R[1] - 0.25) < 0.02 && R[0] < 0.005 && R[2] < 0.005,
  );

  // Loop latency: wall time from starting the player to the burst arriving (player start-up included).
  const startAt: number[] = [];
  const lat = await capture(input.index, 2500, async () => {
    await sleep(600);
    startAt.push(performance.now());
    await play(out, [SINE(1000, 0.5), SINE(1000, 0.5)], 0.5);
  });
  const [lon] = extent(lat.l);
  const mark = lat.marks.find(([, end]) => end > lon);
  const arrived = mark ? mark[0] - ((mark[1] - lon) / SR) * 1000 : NaN;
  report("player-to-stream latency", `${(arrived - startAt[0]).toFixed(0)} ms (ffmpeg start-up + output + capture)`, arrived - startAt[0] < 400);

  // ctrl+t's listening half: a short recording through startRecording, mono at the device rate.
  const dir = mkdtempSync(join(process.env.TERM_MPC_LOOPBACK_DIR ?? tmpdir(), "loopback-"));
  const wav = join(dir, "test.wav");
  const rec = startRecording(wav, input.index, 5, DEVICE);
  await Promise.all([sleep(2000), sleep(300).then(() => play(out, [SINE(1000, 0.5), SINE(1000, 0.5)], 1))]);
  const res = await rec.stop();
  const bytes = res.ok ? readFileSync(wav) : Buffer.alloc(0);
  const frames = bytes.length > 44 ? (bytes.length - 44) / 2 : 0;
  let wpeak = 0;
  for (let i = 0; i < frames; i++) wpeak = Math.max(wpeak, Math.abs(bytes.readInt16LE(44 + i * 2)) / 32767);
  report("input test recording", `ok=${res.ok} rate=${res.rate} ${(frames / (res.rate ?? 1)).toFixed(2)} s peak ${wpeak.toFixed(3)}`, res.ok && res.rate === nominal && Math.abs(wpeak - 0.5) < 0.02);

  // The ffmpeg fallback on the same signal, for comparison: it is expected to lose blocks.
  process.env.TERM_MPC_CAPTURE = "ffmpeg";
  const f = await capture(input.index, 5000, () => sleep(1500).then(() => play(out, [SINE(1000, 0.5), SINE(1000, 0.5)], 3)));
  delete process.env.TERM_MPC_CAPTURE;
  const [fon, foff] = extent(f.l);
  const fhz = frequency(f.l, SR, fon + 4410, foff - 4410);
  console.log(
    `info  ffmpeg avfoundation fallback: rate ${f.rate} Hz, first audio ${f.firstMs.toFixed(0)} ms, 3 s tone came back as ${((foff - fon) / SR).toFixed(2)} s at ${fhz.toFixed(1)} Hz with ${breaks(f.l, fhz || 1000, SR, fon + 4410, foff - 4410)} breaks`,
  );

  const failed = results.filter((x) => !x.pass);
  console.log(failed.length ? `FAIL: ${failed.map((x) => x.check).join(", ")}` : `PASS: ${results.length} loopback checks`);
  return failed.length ? 1 : 0;
}

if (import.meta.main) process.exit(await main());
