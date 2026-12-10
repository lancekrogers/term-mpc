// Output sinks for the engine, tried in order: the native CoreAudio helper,
// ffmpeg's audiotoolbox output, then a null sink. Every sink takes
// interleaved s16le stereo 44.1 kHz and reports how many frames it has
// consumed, which is what paces the engine.
//
// TERM_MPC_SINK: auto (default) | native | ffmpeg | null | file:<path>
// TERM_MPC_SINK_BIN: an already-built helper to run instead of compiling one
import { spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isMainThread } from "node:worker_threads";
import { spawnResident } from "../proc.ts";
import { SR } from "./dsp.ts";

export type SinkKind = "native" | "ffmpeg" | "file" | "null" | "none";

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

const FFMPEG = process.env.TERM_MPC_FFMPEG ?? "ffmpeg";
const SOURCE = join(import.meta.dirname, "..", "..", "native", "sink.c");
const READY_MS = 3000;
const FFMPEG_SETTLE_MS = 400;
const CLOSE_GRACE_MS = 600;

function cacheDir(): string {
  return process.env.TERM_MPC_CACHE_DIR ?? join(homedir(), "Library", "Caches", "term-mpc");
}

/** Compiles native/sink.c once per source hash; returns the binary or an error. */
export function buildHelper(): { bin: string } | { error: string } {
  let source: Buffer;
  try {
    source = readFileSync(SOURCE);
  } catch (err) {
    return { error: `sink source missing: ${(err as Error).message}` };
  }
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 12);
  const dir = cacheDir();
  const bin = join(dir, `sink-${hash}`);
  if (existsSync(bin)) return { bin };
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    return { error: `cache dir: ${(err as Error).message}` };
  }
  const tmp = `${bin}.${process.pid}.tmp`;
  const cc = spawnSync(
    process.env.CC ?? "cc",
    ["-O2", "-o", tmp, SOURCE, "-framework", "AudioToolbox", "-framework", "CoreAudio"],
    { encoding: "utf8", timeout: 60000 },
  );
  if (cc.status !== 0) return { error: `cc failed: ${(cc.stderr || cc.error?.message || "").trim().slice(0, 200)}` };
  renameSync(tmp, bin);
  return { bin };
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
  return {
    kind: "file",
    deviceFrames: 0,
    pid: null,
    error: null,
    write(chunk: Buffer) {
      if (!open) return;
      for (let off = 0; off < chunk.length; ) off += writeSync(fd, chunk, off);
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
  kind: "native" | "ffmpeg",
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

function startFfmpeg(): Promise<Sink | string> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawnResident(
        FFMPEG,
        ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", String(SR), "-ac", "2", "-i", "pipe:0", "-f", "audiotoolbox", "-"],
        { stdio: ["pipe", "ignore", "pipe"] },
      );
    } catch (err) {
      resolve(`ffmpeg: ${(err as Error).message}`);
      return;
    }
    let stderr = "";
    let settled = false;
    child.stderr?.on("data", (d) => (stderr = (stderr + String(d)).slice(-400)));
    const fail = (why: string) => {
      if (settled) return;
      settled = true;
      resolve(why);
    };
    child.on("error", (err) => fail(`ffmpeg: ${err.message}`));
    child.once("exit", (code) => fail(`ffmpeg exited (${code}): ${stderr.trim()}`));
    setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(processSink("ffmpeg", child, 0, clock()));
    }, FFMPEG_SETTLE_MS);
  });
}

/** Opens the preferred sink, falling back as described at the top. */
export async function openSink(pref = process.env.TERM_MPC_SINK ?? "auto", leadFrames = 0): Promise<Sink> {
  if (pref === "null") return nullSink("null");
  if (pref.startsWith("file:")) {
    try {
      return fileSink(pref.slice(5), leadFrames);
    } catch (err) {
      return nullSink("none", `file sink: ${(err as Error).message}`);
    }
  }
  const errors: string[] = [];
  if (pref === "auto" || pref === "native") {
    const override = process.env.TERM_MPC_SINK_BIN;
    const built = override ? { bin: override } : buildHelper();
    const result = "bin" in built ? await startNative(built.bin) : built.error;
    if (typeof result !== "string") return result;
    errors.push(result);
  }
  if (pref === "auto" || pref === "ffmpeg") {
    const result = await startFfmpeg();
    if (typeof result !== "string") return result;
    errors.push(result);
  }
  if (errors.length === 0) errors.push(`unknown sink "${pref}"`);
  return nullSink("none", errors.join("; "));
}
