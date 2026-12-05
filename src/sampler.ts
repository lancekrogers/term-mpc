// Audio input: records from a chosen input device into a WAV via ffmpeg's
// avfoundation backend (macOS). The recording runs in the background and is
// stopped by writing `q` to ffmpeg's stdin (or killed as a fallback).
//
// Device indices come from `listAudioDevices` (the `[n]` in avfoundation's
// device list). The ffmpeg binary can be overridden with TERM_MPC_FFMPEG.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

const FFMPEG = process.env.TERM_MPC_FFMPEG ?? "ffmpeg";
const MAX_SECONDS = 30;

export interface AudioDevice {
  index: number;
  name: string;
}

export interface RecordResult {
  ok: boolean;
  error?: string;
}

export interface Recording {
  path: string;
  /** Gracefully stops ffmpeg and resolves when the file is written (or fails). */
  stop: () => Promise<RecordResult>;
  /** Kills ffmpeg now, without waiting: for quitting mid-record. */
  cancel: () => void;
}

/** The avfoundation audio input devices, in device order. */
export function listAudioDevices(): Promise<AudioDevice[]> {
  return new Promise((resolve) => {
    const child = spawn(FFMPEG, ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""], {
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

export function startRecording(outPath: string, inputIndex: number): Recording {
  const child = spawn(
    FFMPEG,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "avfoundation",
      "-i",
      `:${inputIndex}`,
      "-ac",
      "1",
      "-ar",
      "44100",
      "-t",
      String(MAX_SECONDS),
      "-y",
      outPath,
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );

  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 4000) stderr = stderr.slice(-4000);
  });

  let settled = false;
  const done = new Promise<RecordResult>((resolve) => {
    child.on("error", (err) => {
      settled = true;
      resolve({ ok: false, error: err.message });
    });
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      // A killed ffmpeg can still have written a valid file, so trust the file.
      if (existsSync(outPath)) resolve({ ok: true });
      else {
        const tail = stderr.trim().split("\n").filter(Boolean).slice(-2).join(" ");
        resolve({ ok: false, error: tail || `ffmpeg exit ${code}` });
      }
    });
  });

  return {
    path: outPath,
    stop: () => {
      try {
        child.stdin?.write("q");
      } catch {
        /* ignore */
      }
      const timer = setTimeout(() => cancel(), 1500);
      return done.finally(() => clearTimeout(timer));
    },
    cancel,
  };

  function cancel() {
    try {
      child.kill("SIGINT");
    } catch {
      /* ignore */
    }
  }
}
