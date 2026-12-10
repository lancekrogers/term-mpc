// Audio files in and out of the engine's format: Float32 stereo at 44.1 kHz.
// A WAV already at 44.1 kHz is read directly; everything else (other rates,
// mp3, aif/aiff, flac, ogg) is decoded by ffmpeg. Buffers are backed by a
// SharedArrayBuffer so the engine worker and the UI share one copy.
import { renameSync, readFileSync, writeFileSync } from "node:fs";
import { envInt, spawnWatched } from "./proc.ts";

export const SAMPLE_RATE = 44100;
export const AUDIO_EXTENSIONS = [".wav", ".mp3", ".aif", ".aiff", ".flac", ".ogg"];

const FFMPEG = process.env.TERM_MPC_FFMPEG ?? "ffmpeg";
const DECODE_STUCK_MS = envInt("TERM_MPC_DECODE_STUCK_MS", 60000);

export interface Audio {
  l: Float32Array;
  r: Float32Array;
  frames: number;
}

export function sharedAudio(frames: number): Audio {
  const n = Math.max(0, frames);
  return {
    l: new Float32Array(new SharedArrayBuffer(n * 4)),
    r: new Float32Array(new SharedArrayBuffer(n * 4)),
    frames: n,
  };
}

export function isAudioFile(path: string): boolean {
  const lower = path.toLowerCase();
  return AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/**
 * Reads a PCM (8/16/24/32-bit) or float32 WAV at 44.1 kHz directly. Returns
 * null for anything else, which `decodeFile` then hands to ffmpeg.
 */
export function readWav(path: string): Audio | null {
  let buf: Buffer;
  try {
    buf = readFileSync(path);
  } catch {
    return null;
  }
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
  let format = 0;
  let channels = 0;
  let rate = 0;
  let bits = 0;
  let dataStart = -1;
  let dataLen = 0;
  for (let off = 12; off + 8 <= buf.length; ) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === "fmt " && body + 16 <= buf.length) {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      rate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the sub-format GUID's first word.
      if (format === 0xfffe && size >= 26) format = buf.readUInt16LE(body + 24);
    } else if (id === "data") {
      dataStart = body;
      dataLen = Math.min(size, buf.length - body);
    }
    off = body + size + (size % 2);
  }
  const pcm = format === 1 && [8, 16, 24, 32].includes(bits);
  const float = format === 3 && bits === 32;
  if (dataStart < 0 || channels < 1 || rate !== SAMPLE_RATE || !(pcm || float)) return null;
  const bytes = bits / 8;
  const frames = Math.floor(dataLen / (bytes * channels));
  const out = sharedAudio(frames);
  const read = (o: number): number => {
    if (float) return buf.readFloatLE(o);
    if (bits === 16) return buf.readInt16LE(o) / 32768;
    if (bits === 24) return buf.readIntLE(o, 3) / 8388608;
    if (bits === 32) return buf.readInt32LE(o) / 2147483648;
    return (buf[o] - 128) / 128;
  };
  for (let f = 0; f < frames; f++) {
    const o = dataStart + f * bytes * channels;
    const l = read(o);
    out.l[f] = l;
    out.r[f] = channels > 1 ? read(o + bytes) : l;
  }
  return out;
}

/** Decodes any supported file to Float32 stereo 44.1 kHz. */
export function decodeFile(path: string): Promise<Audio> {
  const direct = readWav(path);
  if (direct) return Promise.resolve(direct);
  return new Promise((resolve, reject) => {
    const child = spawnWatched(
      DECODE_STUCK_MS,
      FFMPEG,
      ["-hide_banner", "-loglevel", "error", "-nostdin", "-i", path, "-f", "f32le", "-ac", "2", "-ar", String(SAMPLE_RATE), "-"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout?.on("data", (d: Buffer) => chunks.push(d));
    child.stderr?.on("data", (d) => (stderr = (stderr + String(d)).slice(-400)));
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg could not decode ${path}: ${stderr.trim() || `exit ${code}`}`));
        return;
      }
      const all = Buffer.concat(chunks);
      const frames = Math.floor(all.length / 8);
      const out = sharedAudio(frames);
      for (let f = 0; f < frames; f++) {
        out.l[f] = all.readFloatLE(f * 8);
        out.r[f] = all.readFloatLE(f * 8 + 4);
      }
      resolve(out);
    });
  });
}

/** Encodes stereo float audio as a 24-bit 44.1 kHz WAV. */
export function encodeWav24(l: Float32Array, r: Float32Array): Buffer {
  const frames = Math.min(l.length, r.length);
  const dataLen = frames * 6;
  const out = Buffer.alloc(44 + dataLen);
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + dataLen, 4);
  out.write("WAVE", 8);
  out.write("fmt ", 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(SAMPLE_RATE, 24);
  out.writeUInt32LE(SAMPLE_RATE * 6, 28);
  out.writeUInt16LE(6, 32);
  out.writeUInt16LE(24, 34);
  out.write("data", 36);
  out.writeUInt32LE(dataLen, 40);
  const q = (v: number) => Math.round((v > 1 ? 1 : v < -1 ? -1 : v) * 8388607);
  for (let f = 0; f < frames; f++) {
    out.writeIntLE(q(l[f]), 44 + f * 6, 3);
    out.writeIntLE(q(r[f]), 44 + f * 6 + 3, 3);
  }
  return out;
}

/** Writes a 24-bit WAV atomically (temp file, then rename). */
export function writeWav24(path: string, l: Float32Array, r: Float32Array): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, encodeWav24(l, r));
  renameSync(tmp, path);
}
