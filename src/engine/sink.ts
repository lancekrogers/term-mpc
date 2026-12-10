// Output sinks for the engine. `auto` tries, on macOS, the native CoreAudio
// helper then ffmpeg's audiotoolbox output; on Linux, pw-cat, pacat, paplay,
// ffmpeg's pulse output, ffmpeg's alsa output, then aplay. When none opens the
// engine runs on a null sink. Every sink takes interleaved s16le stereo
// 44.1 kHz; the native helper reports how many frames it has consumed, the
// others are paced by the wall clock.
//
// TERM_MPC_SINK: auto (default) | native | ffmpeg | pw-cat | pacat | paplay |
//   ffmpeg-pulse | ffmpeg-alsa | aplay | null | file:<path>
// TERM_MPC_SINK_BIN: an already-built helper to run instead of compiling one
// TERM_MPC_SINK_LATENCY_MS: the buffer the Linux players are asked for
import { spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { isMainThread } from "node:worker_threads";
import { autoSinks, cacheDir, ffmpegSinks, findBin, osOf, type Os } from "../platform.ts";
import { envInt, spawnResident, spawnWatched } from "../proc.ts";
import { SR } from "./dsp.ts";

export type PipeKind = "ffmpeg" | "pw-cat" | "pacat" | "paplay" | "ffmpeg-pulse" | "ffmpeg-alsa" | "aplay";
export type SinkKind = "native" | PipeKind | "file" | "null" | "none";

export interface Sink {
  /** "none" means every real sink failed and this one discards audio. */
  readonly kind: SinkKind;
  /** Device buffering beyond our lead, in frames (0 when unknown). */
  readonly deviceFrames: number;
  readonly pid: number | null;
  write(chunk: Buffer): void;
  consumed(): number;
  /** Ends the stream; resolves once the sink process is gone. */
  close(): Promise<void>;
  /** Listeners are called once if the sink process dies on its own. */
  onExit(listener: (reason: string) => void): void;
  readonly error: string | null;
}

const NATIVE = join(import.meta.dirname, "..", "..", "native");
const READY_MS = 3000;
const CLOSE_GRACE_MS = 600;

type Built = { bin: string } | { error: string };

/** Where native/<name>.c builds to, or why it cannot; `cc` is the compile to run when the binary is not cached yet. */
function nativeTarget(name: string, frameworks: string[]): Built | { cc: string[]; tmp: string; bin: string } {
  const file = join(NATIVE, `${name}.c`);
  let source: Buffer;
  try {
    source = readFileSync(file);
  } catch (err) {
    return { error: `${name} source missing: ${(err as Error).message}` };
  }
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 12);
  const dir = cacheDir();
  const bin = join(dir, `${name}-${hash}`);
  if (existsSync(bin)) return { bin };
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    return { error: `cache dir: ${(err as Error).message}` };
  }
  const tmp = `${bin}.${process.pid}.tmp`;
  return { cc: ["-O2", "-o", tmp, file, ...frameworks.flatMap((f) => ["-framework", f])], tmp, bin };
}

/** Compiles native/<name>.c once per source hash into the cache; returns the binary or an error. */
export function buildNative(name: string, frameworks: string[]): Built {
  const target = nativeTarget(name, frameworks);
  if (!("cc" in target)) return target;
  const cc = spawnSync(process.env.CC ?? "cc", target.cc, { encoding: "utf8", timeout: 60000 });
  if (cc.status !== 0) return { error: `cc failed: ${(cc.stderr || cc.error?.message || "").trim().slice(0, 200)}` };
  renameSync(target.tmp, target.bin);
  return { bin: target.bin };
}

/** buildNative without blocking the thread: for the main thread, where a compile would freeze the screen. */
export function buildNativeAsync(name: string, frameworks: string[]): Promise<Built> {
  const target = nativeTarget(name, frameworks);
  if (!("cc" in target)) return Promise.resolve(target);
  return new Promise((resolve) => {
    let stderr = "";
    const cc = spawnWatched(60000, process.env.CC ?? "cc", target.cc, { stdio: ["ignore", "ignore", "pipe"] });
    cc.stderr?.on("data", (d) => (stderr = (stderr + String(d)).slice(-400)));
    cc.on("error", (err) => resolve({ error: `cc failed: ${err.message}` }));
    cc.on("close", (code) => {
      if (code !== 0) return resolve({ error: `cc failed: ${stderr.trim().slice(0, 200) || `exit ${code}`}` });
      try {
        renameSync(target.tmp, target.bin);
        resolve({ bin: target.bin });
      } catch (err) {
        resolve({ error: (err as Error).message });
      }
    });
  });
}

/** The CoreAudio output helper, native/sink.c. */
export function buildHelper(): { bin: string } | { error: string } {
  return buildNative("sink", ["AudioToolbox", "CoreAudio"]);
}

/** Consumption estimated from the wall clock, for sinks that report nothing. */
function clock(): () => number {
  const t0 = performance.now();
  return () => Math.floor(((performance.now() - t0) * SR) / 1000);
}

export function nullSink(kind: "null" | "none" = "null", error: string | null = null): Sink {
  return {
    kind,
    deviceFrames: 0,
    pid: null,
    error,
    write() {},
    consumed: clock(),
    close: () => Promise.resolve(),
    onExit() {},
  };
}

export interface FileStamp {
  format: "s16le";
  sampleRate: number;
  channels: 2;
  /** Wall clock (ms since the epoch) at frame 0: frame n is due at startEpochMs + n / sampleRate * 1000. */
  startEpochMs: number;
  /** The engine's target lead: a hit lands this many frames after it was sent. */
  leadFrames: number;
  /** True when the engine rendering into it runs in a worker thread. */
  worker: boolean;
  /** Written on close: frames in the file and the wall clock then. */
  frames?: number;
  endEpochMs?: number;
}

/**
 * Captures the output stream to `path` instead of a device, paced by the wall
 * clock like the null sink. Writes are synchronous, so the file is complete up
 * to the last block even if the process is killed. `<path>.json` holds the
 * start stamp, which lines the capture up with anything else timed by the clock.
 */
export function fileSink(path: string, leadFrames = 0): Sink {
  const fd = openSync(path, "w");
  const stampPath = `${path}.json`;
  const stamp: FileStamp = { format: "s16le", sampleRate: SR, channels: 2, startEpochMs: Date.now(), leadFrames, worker: !isMainThread };
  const t0 = performance.now();
  const writeStamp = () => {
    writeFileSync(`${stampPath}.tmp`, JSON.stringify(stamp, null, 1));
    renameSync(`${stampPath}.tmp`, stampPath);
  };
  writeStamp();
  let frames = 0;
  let open = true;
  const maxFrames = envInt("TERM_MPC_SINK_FILE_MAX_SEC", 3600) * SR;
  return {
    kind: "file",
    deviceFrames: 0,
    pid: null,
    error: null,
    write(chunk: Buffer) {
      if (!open) return;
      // Past the cap the clock keeps running but nothing more reaches the disk.
      if (frames < maxFrames) {
        const bytes = Math.min(chunk.length, (maxFrames - frames) * 4);
        for (let off = 0; off < bytes; ) off += writeSync(fd, chunk, off, bytes - off);
      }
      frames += chunk.length / 4;
    },
    // Never ahead of what was written: after a stall the runner renders the
    // gap instead of skipping it, so frame n stays at wall-clock time n.
    consumed: () => Math.min(frames, Math.floor(((performance.now() - t0) * SR) / 1000)),
    close() {
      if (open) {
        open = false;
        closeSync(fd);
        stamp.frames = frames;
        stamp.endEpochMs = Date.now();
        writeStamp();
      }
      return Promise.resolve();
    },
    onExit() {},
  };
}

/** Shared plumbing for a sink that is a child process fed on stdin. */
function processSink(
  kind: "native" | PipeKind,
  child: ChildProcess,
  deviceFrames: number,
  consumed: () => number,
): Sink & { fail(reason: string): void } {
  const exitListeners: ((reason: string) => void)[] = [];
  let closed = false;
  let error: string | null = null;
  const sink = {
    kind,
    deviceFrames,
    pid: child.pid ?? null,
    get error() {
      return error;
    },
    write(chunk: Buffer) {
      if (!closed && child.stdin?.writable) child.stdin.write(chunk);
    },
    consumed,
    close() {
      closed = true;
      if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
      return new Promise<void>((resolve) => {
        // The helper drains and exits on EOF; one that doesn't is killed.
        const timer = setTimeout(() => child.kill("SIGKILL"), CLOSE_GRACE_MS);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        child.stdin?.end();
      });
    },
    onExit(listener: (reason: string) => void) {
      exitListeners.push(listener);
    },
    fail(reason: string) {
      if (closed) return;
      closed = true;
      error = reason;
      for (const listener of exitListeners) listener(reason);
    },
  };
  child.stdin?.on("error", () => {});
  child.once("exit", (code, signal) => sink.fail(`${kind} sink exited (${signal ?? code})`));
  return sink;
}

function startNative(bin: string): Promise<Sink | string> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawnResident(bin, [], { stdio: ["pipe", "pipe", "pipe"] });
    } catch (err) {
      resolve(`helper: ${(err as Error).message}`);
      return;
    }
    let consumed = 0;
    let ready = false;
    let buffered = "";
    let stderr = "";
    let sink: ReturnType<typeof processSink> | null = null;
    const timer = setTimeout(() => {
      if (ready) return;
      child.kill("SIGKILL");
      resolve(`helper did not start: ${stderr.trim() || "no ready line"}`);
    }, READY_MS);
    child.stderr?.on("data", (d) => (stderr = (stderr + String(d)).slice(-400)));
    child.on("error", (err) => {
      clearTimeout(timer);
      if (!ready) resolve(`helper: ${err.message}`);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (!ready) resolve(`helper exited (${code}): ${stderr.trim()}`);
    });
    child.stdout?.on("data", (data) => {
      buffered += String(data);
      let nl: number;
      while ((nl = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, nl).trim();
        buffered = buffered.slice(nl + 1);
        if (!ready) {
          const m = /^ready (\d+)/.exec(line);
          if (!m) continue;
          ready = true;
          clearTimeout(timer);
          sink = processSink("native", child, Number(m[1]), () => consumed);
          resolve(sink);
        } else if (/^\d+$/.test(line)) {
          consumed = Number(line);
        }
      }
    });
  });
}

/** How a pipe sink is started: the command, its argv, and its device buffering estimate. */
export interface PipeCommand {
  kind: PipeKind;
  cmd: string;
  args: string[];
  deviceFrames: number;
}

const PRIME_FRAMES = 256;
const RAW_IN = ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", String(SR), "-ac", "2", "-i", "pipe:0"];

/** The command for pipe sink `name`, or null when there is no such sink. */
export function pipeCommand(name: string, env: Record<string, string | undefined> = process.env): PipeCommand | null {
  const ffmpeg = env.TERM_MPC_FFMPEG ?? "ffmpeg";
  const ms = envInt("TERM_MPC_SINK_LATENCY_MS", 30);
  const frames = Math.round((ms * SR) / 1000);
  switch (name) {
    case "ffmpeg":
      return { kind: "ffmpeg", cmd: ffmpeg, args: [...RAW_IN, "-f", "audiotoolbox", "-"], deviceFrames: 0 };
    case "pw-cat":
      return {
        kind: "pw-cat",
        cmd: "pw-cat",
        args: ["--playback", "--raw", "--format=s16", `--rate=${SR}`, "--channels=2", `--latency=${ms}ms`, "-"],
        deviceFrames: frames,
      };
    case "pacat":
    case "paplay":
      return {
        kind: name,
        cmd: name,
        args: ["--playback", "--raw", "--format=s16le", `--rate=${SR}`, "--channels=2", `--latency-msec=${ms}`, "--client-name=term-mpc"],
        deviceFrames: frames,
      };
    case "ffmpeg-pulse":
      return { kind: "ffmpeg-pulse", cmd: ffmpeg, args: [...RAW_IN, "-f", "pulse", "-buffer_duration", String(ms), "term-mpc"], deviceFrames: frames };
    case "ffmpeg-alsa":
      // No buffer option on ffmpeg's alsa output; assume about twice the others.
      return { kind: "ffmpeg-alsa", cmd: ffmpeg, args: [...RAW_IN, "-f", "alsa", "default"], deviceFrames: frames * 2 };
    case "aplay":
      return {
        kind: "aplay",
        cmd: "aplay",
        args: ["-q", "-t", "raw", "-f", "S16_LE", "-r", String(SR), "-c", "2", `--buffer-time=${ms * 1000}`],
        deviceFrames: frames,
      };
    default:
      return null;
  }
}

/**
 * The sinks a preference names, in the order they are tried. On Linux, auto
 * still runs a helper named by TERM_MPC_SINK_BIN first, as it always has.
 */
export function sinkOrder(pref: string, os: Os = osOf(), env: Record<string, string | undefined> = process.env): string[] {
  if (pref === "auto") return os === "linux" && env.TERM_MPC_SINK_BIN ? ["native", ...autoSinks(os)] : autoSinks(os);
  if (pref === "ffmpeg") return ffmpegSinks(os);
  return [pref];
}

/** Starts a pipe sink; it counts as open once it is still running after a short settle. */
function startPiped(command: PipeCommand): Promise<Sink | string> {
  const { kind, cmd, args, deviceFrames } = command;
  if (!findBin(cmd)) return Promise.resolve(`${kind}: ${cmd} not found`);
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawnResident(cmd, args, { stdio: ["pipe", "ignore", "pipe"] });
    } catch (err) {
      resolve(`${kind}: ${(err as Error).message}`);
      return;
    }
    let stderr = "";
    let settled = false;
    child.stderr?.on("data", (d) => (stderr = (stderr + String(d)).slice(-400)));
    child.stdin?.on("error", () => {});
    // ffmpeg may open its device only once audio arrives, so the Linux sinks
    // get a little silence now: a device that fails then fails within the settle.
    if (kind !== "ffmpeg") child.stdin?.write(Buffer.alloc(PRIME_FRAMES * 4));
    const fail = (why: string) => {
      if (settled) return;
      settled = true;
      resolve(why);
    };
    child.on("error", (err) => fail(`${kind}: ${err.message}`));
    child.once("exit", (code) => fail(`${kind} exited (${code}): ${stderr.trim()}`));
    // Still running after the settle time counts as open.
    setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(processSink(kind, child, deviceFrames, clock()));
    }, envInt("TERM_MPC_SINK_SETTLE_MS", 400));
  });
}

/** Opens the preferred sink, falling back as described at the top. */
export async function openSink(pref = process.env.TERM_MPC_SINK ?? "auto", leadFrames = 0, os: Os = osOf()): Promise<Sink> {
  if (pref === "null") return nullSink("null");
  if (pref.startsWith("file:")) {
    try {
      return fileSink(pref.slice(5), leadFrames);
    } catch (err) {
      return nullSink("none", `file sink: ${(err as Error).message}`);
    }
  }
  const errors: string[] = [];
  for (const name of sinkOrder(pref, os)) {
    let result: Sink | string;
    if (name === "native") {
      const override = process.env.TERM_MPC_SINK_BIN;
      const built = override ? { bin: override } : buildHelper();
      result = "bin" in built ? await startNative(built.bin) : built.error;
    } else {
      const command = pipeCommand(name);
      if (!command) continue;
      result = await startPiped(command);
    }
    if (typeof result !== "string") return result;
    errors.push(result);
  }
  if (errors.length === 0) errors.push(`unknown sink "${pref}"`);
  return nullSink("none", errors.join("; "));
}
