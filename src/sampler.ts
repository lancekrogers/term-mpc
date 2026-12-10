// Audio input: records from a chosen input device. On macOS the devices are
// avfoundation's list and capture runs through native/capture.c, a CoreAudio
// helper that opens the device by name and reports its rate; ffmpeg's
// avfoundation input is only the fallback when the helper cannot be built,
// because it drops whole device buffers (about a tenth of the audio from a
// 48 kHz device). On Linux ffmpeg captures pulse sources (PipeWire's pulse
// server included): the sources `pactl list short sources` lists, where a
// sink's ".monitor" source is the system-audio equivalent of a Mac loopback.
//
// The capture streams raw PCM to stdout and we keep it in memory; stopping
// kills the process and writes a correct WAV ourselves. That is deliberate:
// writing to a file and stopping ffmpeg with `q`/signals proved unreliable
// (stdin isn't a TTY, and some audio drivers block SIGINT/SIGTERM), which left
// processes holding the device and truncated files. Every spawn goes through
// proc.ts so quitting mid-record can never leave a capture holding the device.
import { captureInput, osOf, type Os } from "./platform.ts";
import { envInt, spawnResident, spawnWatched } from "./proc.ts";
import { writeFileSync } from "node:fs";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { RESAMPLE_SOURCE } from "./engine/record.ts";
import { buildNativeAsync } from "./engine/sink.ts";

const FFMPEG = process.env.TERM_MPC_FFMPEG ?? "ffmpeg";
const SAMPLE_RATE = 44100;
const CHANNELS = 1;
const BYTES_PER_SAMPLE = 2;
const COMMON_RATES = [8000, 11025, 16000, 22050, 32000, 44100, 48000, 88200, 96000, 192000];
/** A recording never holds more than `seconds` at this rate, whatever the capture claims. */
const MAX_RATE = 192000;

/**
 * The rate of an ffmpeg capture, from the samples received over wall-clock
 * time, snapped to the nearest common rate. Only ffmpeg's captures need it:
 * the native helper reports the device's rate. Where avfoundation drops
 * buffers this measures what arrived, so a recording keeps its length but
 * plays slightly flat and with gaps.
 */
function estimateRate(samples: number, spanSec: number): number {
  if (spanSec < 0.12) return SAMPLE_RATE;
  const est = samples / spanSec;
  let best = SAMPLE_RATE;
  let bestErr = Infinity;
  for (const rate of COMMON_RATES) {
    const err = Math.abs(est - rate) / rate;
    if (err < bestErr) {
      bestErr = err;
      best = rate;
    }
  }
  return bestErr <= 0.06 ? best : Math.round(est / 50) * 50;
}
/** An input stream runs until stopped unless this caps it (seconds): for tests. */
const STREAM_MAX_SEC = envInt("TERM_MPC_CAPTURE_MAX_SEC", 0);
/** Listing devices is quick; a wedged probe dies and reports "none". */
const PROBE_STUCK_MS = envInt("TERM_MPC_PROBE_STUCK_MS", 15000);

export interface AudioDevice {
  index: number;
  name: string;
}

export interface RecordResult {
  ok: boolean;
  error?: string;
  bytes?: number;
  /** The sample rate we wrote the WAV at (reported by the helper, else measured). */
  rate?: number;
  /** The loudest sample, 0..1. */
  peak?: number;
}

export interface Recording {
  path: string;
  /** Stops, writes the WAV, and resolves once it is on disk. */
  stop: () => Promise<RecordResult>;
  /** Kills the capture now without writing anything: for quitting mid-record. */
  cancel: () => void;
}

/** Pulse source names by index, from the last listing: ffmpeg's pulse input takes the name. */
const pulseNames = new Map<number, string>();

/**
 * Parses `pactl list short sources`: one tab-separated line per source,
 * index, name, driver, sample spec, state.
 */
export function parsePactlSources(text: string): AudioDevice[] {
  const devices: AudioDevice[] = [];
  for (const line of text.split("\n")) {
    const [index, name] = line.split("\t");
    if (!/^\d+$/.test(index?.trim() ?? "") || !name?.trim()) continue;
    devices.push({ index: Number(index), name: name.trim() });
  }
  return devices;
}

/** The default sink's monitor goes first, so the system-audio shortcut picks the one that carries sound. */
export function defaultMonitorFirst(devices: readonly AudioDevice[], defaultSink: string): AudioDevice[] {
  const monitor = `${defaultSink.trim()}.monitor`;
  const hit = devices.find((d) => d.name === monitor);
  return hit ? [hit, ...devices.filter((d) => d !== hit)] : [...devices];
}

function pactl(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    const child = spawnWatched(PROBE_STUCK_MS, process.env.TERM_MPC_PACTL ?? "pactl", args, { stdio: ["ignore", "pipe", "ignore"] });
    let text = "";
    child.stdout?.on("data", (chunk) => (text += String(chunk)));
    child.on("error", () => resolve(""));
    child.on("close", (code) => resolve(code === 0 ? text : ""));
  });
}

/** The pulse sources, the default sink's monitor first. */
async function listPulseSources(): Promise<AudioDevice[]> {
  const devices = defaultMonitorFirst(parsePactlSources(await pactl(["list", "short", "sources"])), await pactl(["get-default-sink"]));
  pulseNames.clear();
  for (const d of devices) pulseNames.set(d.index, d.name);
  return devices;
}

/** What ffmpeg opens for device `index`, or an error when a Linux index was never listed. */
export function deviceInput(index: number, os: Os = osOf()): string[] | string {
  if (os === "mac") return captureInput(index, os);
  const name = pulseNames.get(index);
  return name ? captureInput(name, os) : `input ${index} is not a listed source (pactl list short sources)`;
}

/** The input devices, in device order: avfoundation on macOS, pulse sources on Linux. */
export function listAudioDevices(os: Os = osOf()): Promise<AudioDevice[]> {
  if (os === "linux") return listPulseSources();
  // A capture usually follows a listing: have its helper ready by then.
  void captureHelper(os);
  return new Promise((resolve) => {
    const child = spawnWatched(PROBE_STUCK_MS, FFMPEG, ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let text = "";
    child.stderr?.on("data", (chunk) => {
      text += String(chunk);
    });
    child.on("error", () => resolve([]));
    child.on("exit", () => {
      const devices: AudioDevice[] = [];
      let inAudio = false;
      for (const line of text.split("\n")) {
        if (line.includes("AVFoundation audio devices:")) {
          inAudio = true;
          continue;
        }
        if (line.includes("AVFoundation video devices:")) {
          inAudio = false;
          continue;
        }
        if (!inAudio) continue;
        const match = line.match(/\[(\d+)\]\s+(.+?)\s*$/);
        if (match) devices.push({ index: Number(match[1]), name: match[2] });
      }
      resolve(devices);
    });
  });
}

/** The system's default input, by name, without opening it: the helper's `--default` on macOS, pactl's default source on Linux. */
export async function defaultInputName(os: Os = osOf()): Promise<string | null> {
  if (os === "linux") return (await pactl(["get-default-source"])).trim() || null;
  const helper = await captureHelper(os);
  if (!helper) return null;
  return new Promise((resolve) => {
    const child = spawnWatched(PROBE_STUCK_MS, helper, ["--default"], { stdio: ["ignore", "pipe", "ignore"] });
    let text = "";
    child.stdout?.on("data", (chunk) => (text += String(chunk)));
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 ? text.trim() || null : null));
  });
}

/** The listed input named `spec` (exactly), or the default input for `default`. */
export async function findInput(spec: string, os: Os = osOf()): Promise<AudioDevice | null> {
  const name = spec === "default" ? await defaultInputName(os) : spec;
  if (!name) return null;
  return (await listAudioDevices(os)).find((d) => d.name === name) ?? null;
}

function wavFromPcm(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * CHANNELS * BYTES_PER_SAMPLE, 28);
  header.writeUInt16LE(CHANNELS * BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * The native capture helper on macOS: TERM_MPC_CAPTURE_BIN, else
 * native/capture.c built once in the background. Null means ffmpeg
 * (TERM_MPC_CAPTURE=ffmpeg, Linux, or no compiler).
 */
let building: Promise<string | null> | null = null;
export function captureHelper(os: Os = osOf(), env: Record<string, string | undefined> = process.env): Promise<string | null> {
  if (os !== "mac" || env.TERM_MPC_CAPTURE === "ffmpeg") return Promise.resolve(null);
  if (env.TERM_MPC_CAPTURE_BIN) return Promise.resolve(env.TERM_MPC_CAPTURE_BIN);
  building ??= buildNativeAsync("capture", ["AudioToolbox", "CoreAudio", "CoreFoundation"]).then((b) => ("bin" in b ? b.bin : null));
  return building;
}

interface CaptureEvents {
  /** A capture process started; `told` means it will report its rate. */
  start(told: boolean): void;
  data(chunk: Buffer, nowMs: number): void;
  rate(hz: number): void;
  end(error: string | null): void;
}

type Spawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/**
 * Opens `device` as f32le stereo on stdout: the native helper by name when
 * there is one, else ffmpeg by index. A helper that fails before audio flows
 * hands over to ffmpeg only when a fresh listing still has the same name at
 * that index, so a stale index never opens some other device (a microphone,
 * say). Both stop themselves after `seconds` when given.
 */
function openCapture(device: AudioDevice, spawn: Spawn, ev: CaptureEvents, seconds = 0): { stop(): void } | string {
  const ffmpegInput = osOf() === "mac" && device.index < 0 ? null : deviceInput(device.index);
  const ffmpegOk = Array.isArray(ffmpegInput);
  if (!device.name && !ffmpegOk) return typeof ffmpegInput === "string" ? ffmpegInput : "no input device";
  let helper: string | null = null;
  let child: ChildProcess | null = null;
  let stopped = false;
  let ended = false;
  const end = (error: string | null) => {
    if (ended) return;
    ended = true;
    ev.end(error);
  };

  function run(native: boolean): void {
    const args = native
      ? [device.name, ...(seconds > 0 ? [String(seconds)] : [])]
      : [
          "-hide_banner",
          "-loglevel",
          "error",
          "-nostdin",
          ...(ffmpegInput as string[]),
          // Positional channels: unity gain for mono (right left empty) and for any channel count.
          "-af",
          "pan=stereo|c0=c0|c1=c1",
          ...(seconds > 0 ? ["-t", String(seconds)] : []),
          "-f",
          "f32le",
          "-",
        ];
    // The helper's stdin is a pipe it watches: it exits when this process is gone.
    const proc = spawn(native ? (helper as string) : FFMPEG, args, { stdio: [native ? "pipe" : "ignore", "pipe", "pipe"] });
    child = proc;
    proc.stdin?.on("error", () => {});
    ev.start(native);
    let ready = !native;
    let stderr = "";
    proc.stdout?.on("data", (chunk: Buffer) => {
      if (!stopped && child === proc) ev.data(chunk, performance.now());
    });
    proc.stderr?.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(-4000);
      if (ready) return;
      const m = /^ready (\d+)/m.exec(stderr);
      if (m) {
        ready = true;
        ev.rate(Number(m[1]));
      }
    });
    const failed = (why: string) => {
      if (child !== proc) return;
      child = null;
      if (stopped || !native || ready || !ffmpegOk) return end(stopped ? null : why);
      void sameDevice(device).then((same) => {
        if (stopped) end(null);
        else if (same) run(false);
        else end(why);
      });
    };
    proc.on("error", (err) => failed(err.message));
    proc.on("close", (code) => {
      const tail = stderr.replace(/^ready .*$/m, "").trim().split("\n").filter(Boolean).slice(-2).join(" ");
      failed(tail || `${native ? "capture" : "ffmpeg"} exit ${code}`);
    });
  }

  const pending = device.name ? captureHelper() : Promise.resolve(null);
  void pending.then(async (bin) => {
    if (stopped) return end(null);
    helper = bin;
    if (helper) return run(true);
    if (!ffmpegOk) return end(typeof ffmpegInput === "string" ? ffmpegInput : `no capture for ${device.name}`);
    // ffmpeg opens by index: on macOS a named device must still be at it.
    if (device.name && osOf() === "mac" && !(await sameDevice(device))) return end(`no input device named "${device.name}" at index ${device.index}`);
    if (stopped) return end(null);
    run(false);
  });
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      const proc = child;
      if (!proc) return;
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      // A blocked driver may ignore SIGKILL; closing the pipes ends it.
      setTimeout(() => {
        proc.stdout?.destroy();
        proc.stdin?.destroy();
      }, 500).unref?.();
    },
  };
}

/** Whether a fresh listing still has `device.name` at `device.index`. */
async function sameDevice(device: AudioDevice): Promise<boolean> {
  const devices = await listAudioDevices();
  return devices.some((d) => d.index === device.index && d.name === device.name);
}

/** Starts capturing device `inputIndex` (named `name`, which the macOS helper opens) to a mono WAV at `outPath`. */
export function startRecording(outPath: string, inputIndex: number, maxSeconds = 30, name = ""): Recording {
  const seconds = Math.max(1, Math.round(maxSeconds));
  let decoder = new StereoDecoder();
  let parts: Float32Array[] = [];
  let frames = 0;
  let firstAt = 0;
  let lastAt = 0;
  let told: number | null = null;
  let cancelled = false;
  let resolveDone: (result: RecordResult) => void = () => {};
  const done = new Promise<RecordResult>((resolve) => (resolveDone = resolve));

  const finalize = (error: string | null) => {
    if (frames === 0 || cancelled) {
      resolveDone({ ok: false, error: cancelled ? "cancelled" : error ? `no audio: ${error}` : "no audio" });
      return;
    }
    try {
      const spanSec = firstAt > 0 && lastAt > firstAt ? (lastAt - firstAt) / 1000 : 0;
      const rate = told ?? estimateRate(frames, spanSec);
      const pcm = Buffer.alloc(frames * BYTES_PER_SAMPLE);
      let at = 0;
      let peak = 0;
      for (const part of parts)
        for (const v of part) {
          const c = Math.max(-1, Math.min(1, v));
          peak = Math.max(peak, Math.abs(c));
          pcm.writeInt16LE(Math.round(c * 32767), at);
          at += BYTES_PER_SAMPLE;
        }
      writeFileSync(outPath, wavFromPcm(pcm, rate));
      resolveDone({ ok: true, bytes: pcm.length, rate, peak });
    } catch (err) {
      resolveDone({ ok: false, error: (err as Error).message });
    }
  };

  // The recorder may legitimately run the full length; the grace covers driver
  // shutdown. Never capped: a one-shot must not be able to kill a take.
  const spawn: Spawn = (command, args, options) => spawnWatched((seconds + 15) * 1000, command, args, options);
  const cap = openCapture(
    { index: inputIndex, name },
    spawn,
    {
      start: () => {
        decoder = new StereoDecoder();
        parts = [];
        frames = firstAt = lastAt = 0;
        told = null;
      },
      data: (chunk, now) => {
        const room = (told ?? MAX_RATE) * seconds - frames;
        if (room <= 0) return;
        if (firstAt === 0) firstAt = now;
        lastAt = now;
        const { l, r } = decoder.push(chunk);
        const n = Math.min(l.length, room);
        const mono = new Float32Array(n);
        for (let i = 0; i < n; i++) mono[i] = (l[i] + r[i]) / 2;
        parts.push(mono);
        frames += n;
      },
      rate: (hz) => (told = hz),
      end: finalize,
    },
    seconds,
  );
  if (typeof cap === "string") return { path: outPath, stop: () => Promise.resolve({ ok: false, error: cap }), cancel: () => {} };
  return {
    path: outPath,
    stop: () => {
      cap.stop();
      return done;
    },
    cancel: () => {
      cancelled = true;
      cap.stop();
    },
  };
}

// ---------------------------------------------------------------------------
// Sample Record sources
// ---------------------------------------------------------------------------

/** Device names that carry the computer's own output (virtual / loopback, or a pulse sink's monitor). */
export const SYSTEM_AUDIO_HINTS = ["eqmac", "background music", "loopback", "blackhole", "soundflower", "system audio", ".monitor"];

/** The first loopback device, by preference order of the hints. */
export function systemAudioDevice(devices: readonly AudioDevice[]): AudioDevice | null {
  for (const hint of SYSTEM_AUDIO_HINTS) {
    const hit = devices.find((d) => d.name.toLowerCase().includes(hint));
    if (hit) return hit;
  }
  return null;
}

export interface InputSource {
  label: string;
  /** What `project.record.source` holds: a device name, or RESAMPLE_SOURCE. */
  source: string;
  /** Device index to stream from (avfoundation, or pulse source); -1 for Resample. */
  index: number;
  kind: "device" | "system" | "resample";
}

/** K1 Source: the inputs, the system-audio shortcut (when a loopback device exists) and Resample. */
export function inputSources(devices: readonly AudioDevice[]): InputSource[] {
  const out: InputSource[] = devices.map((d) => ({ label: d.name, source: d.name, index: d.index, kind: "device" }));
  const system = systemAudioDevice(devices);
  if (system) out.unshift({ label: `SYSTEM AUDIO (${system.name})`, source: system.name, index: system.index, kind: "system" });
  out.push({ label: "RESAMPLE", source: RESAMPLE_SOURCE, index: -1, kind: "resample" });
  return out;
}

// ---------------------------------------------------------------------------
// Streaming input for the engine (Sample Record, Recall, meters). The device
// runs at its native rate; the rate is measured as for startRecording and
// the audio is resampled to 44.1 kHz stereo before it reaches the engine.
// ---------------------------------------------------------------------------

/** Measure for this long before trusting a rate; audio is held until then. */
const MEASURE_MS = 750;

/**
 * Splits f32le stereo bytes into channels, carrying a partial frame to the
 * next chunk. A right channel that is exactly silent is a mono device (the
 * pan filter leaves it empty): it mirrors the left.
 */
export class StereoDecoder {
  private carry = Buffer.alloc(0);

  push(chunk: Buffer): { l: Float32Array; r: Float32Array } {
    const buf = this.carry.length > 0 ? Buffer.concat([this.carry, chunk]) : chunk;
    const frames = Math.floor(buf.length / 8);
    this.carry = Buffer.from(buf.subarray(frames * 8));
    const l = new Float32Array(frames);
    const r = new Float32Array(frames);
    let right = false;
    for (let f = 0; f < frames; f++) {
      l[f] = buf.readFloatLE(f * 8);
      r[f] = buf.readFloatLE(f * 8 + 4);
      if (r[f] !== 0) right = true;
    }
    if (!right) r.set(l);
    return { l, r };
  }
}

/** The device's rate from frames received over wall-clock time; the first chunk only starts the clock. */
export class RateMeter {
  private firstAt = -1;
  private frames = 0;
  rate: number | null = null;

  add(frames: number, nowMs: number): number | null {
    if (this.firstAt < 0) {
      this.firstAt = nowMs;
      return this.rate;
    }
    this.frames += frames;
    const span = nowMs - this.firstAt;
    if (span >= MEASURE_MS) this.rate = estimateRate(this.frames, span / 1000);
    return this.rate;
  }
}

/** Streaming cubic resampler to 44.1 kHz; keeps its position and history across chunks. */
export class StreamResampler {
  private histL = new Float32Array(0);
  private histR = new Float32Array(0);
  private pos = 0;

  process(l: Float32Array, r: Float32Array, fromRate: number): { l: Float32Array; r: Float32Array } {
    if (fromRate === SAMPLE_RATE && this.histL.length === 0) return { l, r };
    const bl = join(this.histL, l);
    const br = join(this.histR, r);
    const step = fromRate / SAMPLE_RATE;
    // Every output needs its two right neighbours; the rest waits for the next chunk.
    const room = bl.length - 3 - this.pos;
    const count = room >= 0 ? Math.floor(room / step) + 1 : 0;
    const outL = new Float32Array(count);
    const outR = new Float32Array(count);
    let pos = this.pos;
    for (let i = 0; i < count; i++, pos += step) {
      outL[i] = cubic(bl, pos);
      outR[i] = cubic(br, pos);
    }
    // Keep one sample before the next position for the cubic's left neighbour.
    const keep = Math.max(0, Math.floor(pos) - 1);
    this.histL = bl.slice(keep);
    this.histR = br.slice(keep);
    this.pos = pos - keep;
    return { l: outL, r: outR };
  }
}

function join(a: Float32Array, b: Float32Array): Float32Array {
  if (a.length === 0) return b;
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

function cubic(buf: Float32Array, pos: number): number {
  const i = Math.floor(pos);
  const f = pos - i;
  const xm1 = buf[Math.max(0, i - 1)];
  const x0 = buf[i];
  const x1 = buf[i + 1];
  const x2 = buf[i + 2];
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * f + c2) * f + c1) * f + x0;
}

/**
 * Turns raw capture chunks into 44.1 kHz stereo once the device rate is
 * known. A capture that reports its rate (`told`) is held only until the
 * report and then streams all of it. Otherwise the rate is measured, and what
 * arrived while measuring is dropped except the newest chunk: the engine pulls
 * input in real time, so a held backlog would stay as latency.
 */
export class InputConverter {
  private decoder = new StereoDecoder();
  private meter = new RateMeter();
  private resampler = new StreamResampler();
  private held: { l: Float32Array; r: Float32Array }[] = [];
  private fixed: number | null = null;
  private readonly told: boolean;

  constructor(told = false) {
    this.told = told;
  }

  get rate(): number | null {
    return this.told ? this.fixed : this.meter.rate;
  }

  /** The rate a `told` capture reported. */
  setRate(hz: number): void {
    if (hz > 0) this.fixed = hz;
  }

  push(chunk: Buffer, nowMs: number): { l: Float32Array; r: Float32Array }[] {
    const audio = this.decoder.push(chunk);
    this.held.push(audio);
    const rate = this.told ? this.fixed : this.meter.add(audio.l.length, nowMs);
    if (rate === null) return [];
    const take = this.told ? this.held : this.held.slice(-1);
    const out = take.map((a) => this.resampler.process(a.l, a.r, rate)).filter((a) => a.l.length > 0);
    this.held = [];
    return out;
  }
}

export interface InputStream {
  /** The device rate, null until known. */
  readonly rate: number | null;
  stop(): void;
}

/**
 * Streams device `inputIndex` (named `name`, which the macOS helper opens) as
 * 44.1 kHz stereo to `onAudio` until stopped. Channels 1-2 of a multichannel
 * device are used; a mono device plays on both sides. Through ffmpeg nothing
 * arrives for the first 750 ms, while the rate is measured.
 */
export function streamInput(
  inputIndex: number,
  onAudio: (l: Float32Array, r: Float32Array) => void,
  onEnd: (error: string | null) => void = () => {},
  name = "",
): InputStream {
  let converter = new InputConverter();
  const cap = openCapture({ index: inputIndex, name }, spawnResident, {
    start: (told) => (converter = new InputConverter(told)),
    data: (chunk, now) => {
      for (const a of converter.push(chunk, now)) onAudio(a.l, a.r);
    },
    rate: (hz) => converter.setRate(hz),
    end: onEnd,
  }, STREAM_MAX_SEC);
  if (typeof cap === "string") {
    setImmediate(() => onEnd(cap));
    return { rate: null, stop: () => {} };
  }
  return {
    get rate() {
      return converter.rate;
    },
    stop: () => cap.stop(),
  };
}
