// Audio input: records from the system's default input into a WAV via ffmpeg's
// avfoundation backend (macOS). The recording runs in the background and is
// stopped by writing `q` to ffmpeg's stdin (or killed as a fallback).
//
// Override the input device with TERM_MPC_INPUT (an avfoundation spec, e.g.
// ":0" for default audio input, ":1" for the second device) and the ffmpeg
// binary with TERM_MPC_FFMPEG.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

const FFMPEG = process.env.TERM_MPC_FFMPEG ?? "ffmpeg";
const INPUT = process.env.TERM_MPC_INPUT ?? ":0";
const MAX_SECONDS = 30;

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

export function startRecording(outPath: string): Recording {
  const child = spawn(
    FFMPEG,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "avfoundation",
      "-i",
      INPUT,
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
      if (code === 0 && existsSync(outPath)) resolve({ ok: true });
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

/** The avfoundation device list, as ffmpeg prints it (for diagnostics). */
export function listInputDevices(): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(FFMPEG, ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let text = "";
    child.stderr?.on("data", (chunk) => {
      text += String(chunk);
    });
    child.on("error", (err) => resolve(`ffmpeg not available: ${err.message}`));
    child.on("exit", () => resolve(text));
  });
}
