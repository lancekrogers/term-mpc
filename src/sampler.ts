// Audio input: records from a chosen input device with ffmpeg's avfoundation
// backend (macOS).
//
// ffmpeg streams raw PCM to stdout and we keep it in memory; stopping kills the
// process and writes a correct WAV ourselves. That is deliberate: writing to a
// file and stopping ffmpeg with `q`/signals proved unreliable (stdin isn't a
// TTY, and some audio drivers block SIGINT/SIGTERM), which left processes
// holding the device and truncated files. Both spawns also go through proc.ts
// so quitting mid-record can never leave ffmpeg holding the device either.
import { envInt, spawnWatched } from "./proc.ts";
import { writeFileSync } from "node:fs";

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

/** The avfoundation audio input devices, in device order. */
export function listAudioDevices(): Promise<AudioDevice[]> {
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

/** Starts capturing from avfoundation device `inputIndex` to `outPath`. */
export function startRecording(outPath: string, inputIndex: number, maxSeconds = 30): Recording {
  const seconds = Math.max(1, Math.round(maxSeconds));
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
      "-f",
      "avfoundation",
      "-i",
      `:${inputIndex}`,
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
