// Audio input: records from a chosen input device with ffmpeg: avfoundation
// on macOS, pulse on Linux (PipeWire's pulse server included). On Linux the
// devices are the sources `pactl list short sources` lists; a sink's
// ".monitor" source is the system-audio equivalent of a Mac loopback device.
//
// ffmpeg streams raw PCM to stdout and we keep it in memory; stopping kills the
// process and writes a correct WAV ourselves. That is deliberate: writing to a
// file and stopping ffmpeg with `q`/signals proved unreliable (stdin isn't a
// TTY, and some audio drivers block SIGINT/SIGTERM), which left processes
// holding the device and truncated files. Both spawns also go through proc.ts
// so quitting mid-record can never leave ffmpeg holding the device either.
import { captureInput, osOf, type Os } from "./platform.ts";
import { envInt, spawnResident, spawnWatched } from "./proc.ts";
import { writeFileSync } from "node:fs";
import { RESAMPLE_SOURCE } from "./engine/record.ts";

const FFMPEG = process.env.TERM_MPC_FFMPEG ?? "ffmpeg";
const SAMPLE_RATE = 44100;
const CHANNELS = 1;
const BYTES_PER_SAMPLE = 2;
const COMMON_RATES = [8000, 11025, 16000, 22050, 32000, 44100, 48000, 88200, 96000, 192000];

/**
 * The device's true sample rate, derived from the samples actually captured over
 * wall-clock time. avfoundation can misreport a device's rate (e.g. the Studio
 * Display Microphone claims 96 kHz but runs ~44.1 kHz); forcing `-ar` against a
 * wrong rate resamples with a low-pass at the wrong frequency, which both muffles
 * the audio and halves its length. So we capture at the native rate and label the
 * file with the rate we measured, snapping to the nearest common rate.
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
  /** The sample rate we wrote the WAV at (measured from the capture). */
  rate?: number;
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

/** Starts capturing from device `inputIndex` to `outPath`. */
export function startRecording(outPath: string, inputIndex: number, maxSeconds = 30): Recording {
  const seconds = Math.max(1, Math.round(maxSeconds));
  const input = deviceInput(inputIndex);
  if (typeof input === "string") return { path: outPath, stop: () => Promise.resolve({ ok: false, error: input }), cancel: () => {} };
  const child = spawnWatched(
    // The recorder may legitimately run the full -t; the grace covers driver
    // shutdown. Never capped: a one-shot must not be able to kill a take.
    (seconds + 15) * 1000,
    FFMPEG,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      ...input,
      "-ac",
      String(CHANNELS),
      "-t",
      String(seconds),
      "-f",
      "s16le",
      "-",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const chunks: Buffer[] = [];
  let bytes = 0;
  let firstAt = 0;
  let lastAt = 0;
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    if (firstAt === 0) firstAt = Date.now();
    lastAt = Date.now();
    chunks.push(chunk);
    bytes += chunk.length;
  });
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 4000) stderr = stderr.slice(-4000);
  });

  let settled = false;
  let resolveDone: (result: RecordResult) => void = () => {};
  const done = new Promise<RecordResult>((resolve) => {
    resolveDone = resolve;
  });

  function finalize(code: number | null): void {
    if (settled) return;
    settled = true;
    if (bytes > 0) {
      try {
        const spanSec = firstAt > 0 && lastAt > firstAt ? (lastAt - firstAt) / 1000 : 0;
        const rate = estimateRate(bytes / BYTES_PER_SAMPLE, spanSec);
        writeFileSync(outPath, wavFromPcm(Buffer.concat(chunks), rate));
        resolveDone({ ok: true, bytes, rate });
        return;
      } catch (err) {
        resolveDone({ ok: false, error: (err as Error).message });
        return;
      }
    }
    const tail = stderr.trim().split("\n").filter(Boolean).slice(-2).join(" ");
    resolveDone({ ok: false, error: tail || `ffmpeg exit ${code}` });
  }

  child.on("error", (err) => {
    if (settled) return;
    settled = true;
    resolveDone({ ok: false, error: err.message });
  });
  child.on("close", (code) => finalize(code));

  function kill(signal: NodeJS.Signals): void {
    try {
      child.kill(signal);
    } catch {
      /* ignore */
    }
  }

  return {
    path: outPath,
    stop: () => {
      kill("SIGKILL");
      // If SIGKILL is somehow ignored (a blocked driver), force-close the pipe
      // so ffmpeg gets SIGPIPE and exits; finalize resolves either way.
      const guard = setTimeout(() => {
        try {
          child.stdout?.destroy();
        } catch {
          /* ignore */
        }
      }, 500);
      return done.finally(() => clearTimeout(guard));
    },
    cancel: () => kill("SIGKILL"),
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
 * known. What arrived while measuring is dropped except the newest chunk:
 * the engine pulls input in real time, so a held backlog would stay as latency.
 */
export class InputConverter {
  private decoder = new StereoDecoder();
  private meter = new RateMeter();
  private resampler = new StreamResampler();
  private held: { l: Float32Array; r: Float32Array }[] = [];

  get rate(): number | null {
    return this.meter.rate;
  }

  push(chunk: Buffer, nowMs: number): { l: Float32Array; r: Float32Array }[] {
    const audio = this.decoder.push(chunk);
    const rate = this.meter.add(audio.l.length, nowMs);
    this.held.push(audio);
    if (rate === null) return [];
    const out = this.held.slice(-1).map((a) => this.resampler.process(a.l, a.r, rate)).filter((a) => a.l.length > 0);
    this.held = [];
    return out;
  }
}

export interface InputStream {
  /** The measured device rate, null until known. */
  readonly rate: number | null;
  stop(): void;
}

/**
 * Streams device `inputIndex` as 44.1 kHz stereo to `onAudio`
 * until stopped. Nothing arrives for the first 750 ms (the rate is measured). Channels 1-2 of a multichannel device are used; a mono
 * device plays on both sides.
 */
export function streamInput(
  inputIndex: number,
  onAudio: (l: Float32Array, r: Float32Array) => void,
  onEnd: (error: string | null) => void = () => {},
): InputStream {
  const input = deviceInput(inputIndex);
  if (typeof input === "string") {
    setImmediate(() => onEnd(input));
    return { rate: null, stop: () => {} };
  }
  const child = spawnResident(
    FFMPEG,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      ...input,
      // Positional channels: unity gain for mono (right left empty) and for any channel count.
      "-af",
      "pan=stereo|c0=c0|c1=c1",
      "-f",
      "f32le",
      "-",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const converter = new InputConverter();
  let stderr = "";
  let stopped = false;
  child.stdout?.on("data", (chunk: Buffer) => {
    if (stopped) return;
    for (const a of converter.push(chunk, performance.now())) onAudio(a.l, a.r);
  });
  child.stderr?.on("data", (chunk) => {
    stderr = (stderr + String(chunk)).slice(-4000);
  });
  let ended = false;
  const end = (error: string | null) => {
    if (ended) return;
    ended = true;
    onEnd(error);
  };
  child.on("error", (err) => end(err.message));
  child.on("close", (code) => {
    const tail = stderr.trim().split("\n").filter(Boolean).slice(-2).join(" ");
    end(stopped ? null : tail || `ffmpeg exit ${code}`);
  });
  return {
    get rate() {
      return converter.rate;
    },
    stop: () => {
      stopped = true;
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      // As in startRecording: a blocked driver may ignore SIGKILL; closing the pipe ends it.
      setTimeout(() => child.stdout?.destroy(), 500).unref?.();
    },
  };
}
