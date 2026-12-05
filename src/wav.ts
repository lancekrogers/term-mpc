// Minimal WAV reader: parses PCM RIFF/WAVE files and computes a peak envelope
// (one value per bucket, 0..1) used to draw the real waveform in the display.
import { readFileSync } from "node:fs";
import { basename } from "node:path";

export interface Sample {
  name: string;
  path: string;
  sampleRate: number;
  channels: number;
  bits: number;
  duration: number;
  /** Peak amplitude per bucket, normalized 0..1 for display. */
  peaks: Float32Array;
  /** Linear makeup gain so quiet samples reach a usable playback level. */
  gain: number;
}

const BUCKETS = 512;

interface Fmt {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  bits: number;
}

export function loadWav(path: string): Sample | null {
  let buf: Buffer;
  try {
    buf = readFileSync(path);
  } catch {
    return null;
  }
  if (buf.length < 44) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }

  let offset = 12;
  let fmt: Fmt | null = null;
  let dataStart = -1;
  let dataLen = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= buf.length) {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      dataStart = body;
      dataLen = Math.max(0, Math.min(size, buf.length - body));
    }
    offset = body + size + (size % 2);
  }
  if (!fmt || dataStart < 0) return null;

  const bytesPerSample = fmt.bits / 8;
  const frameBytes = bytesPerSample * fmt.channels;
  const frames = frameBytes > 0 ? Math.floor(dataLen / frameBytes) : 0;
  const duration = fmt.sampleRate > 0 ? frames / fmt.sampleRate : 0;

  const peaks = new Float32Array(BUCKETS);
  if (frames > 0) {
    const per = Math.max(1, Math.floor(frames / BUCKETS));
    for (let b = 0; b < BUCKETS; b++) {
      const start = b * per;
      const end = Math.min(frames, start + per);
      let peak = 0;
      for (let f = start; f < end; f++) {
        for (let ch = 0; ch < fmt.channels; ch++) {
          const o = dataStart + f * frameBytes + ch * bytesPerSample;
          if (o + bytesPerSample > buf.length) break;
          let v = 0;
          if (fmt.bits === 16) v = buf.readInt16LE(o) / 32768;
          else if (fmt.bits === 8) v = (buf.readUInt8(o) - 128) / 128;
          else if (fmt.bits === 24) v = buf.readIntLE(o, 3) / 8388608;
          else if (fmt.bits === 32) v = buf.readIntLE(o, 4) / 2147483648;
          const a = Math.abs(v);
          if (a > peak) peak = a;
        }
      }
      peaks[b] = Math.min(1, peak);
    }
  }

  const rawMax = peaks.reduce((m, v) => (v > m ? v : m), 0);
  const gain = rawMax > 0.001 ? Math.min(8, 0.9 / rawMax) : 1;
  if (rawMax > 0) {
    for (let b = 0; b < BUCKETS; b++) peaks[b] = Math.min(1, peaks[b] / rawMax);
  }

  return {
    name: basename(path),
    path,
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bits: fmt.bits,
    duration,
    peaks,
    gain,
  };
}
