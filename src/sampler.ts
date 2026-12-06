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

function wavFromPcm(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE, 28);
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
      "-ar",
      String(SAMPLE_RATE),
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
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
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
        writeFileSync(outPath, wavFromPcm(Buffer.concat(chunks)));
        resolveDone({ ok: true, bytes });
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
