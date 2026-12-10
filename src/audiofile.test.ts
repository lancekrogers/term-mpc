import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeFile, encodeWav24, readWav, writeWav24 } from "./audiofile.ts";

const dir = mkdtempSync(join(tmpdir(), "term-mpc-audio-"));

function crossingsPerSec(x: Float32Array): number {
  let n = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 !== x[i] < 0) n++;
  return (n * 44100) / x.length;
}

/** A 0.5 s 441 Hz sine at 48 kHz mono, encoded by ffmpeg into `name`. */
function fixture(name: string, codecArgs: string[] = []): string {
  const out = join(dir, name);
  const r = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=441:duration=0.5:sample_rate=48000", ...codecArgs, out],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  return out;
}

test("24-bit WAV round trip, read directly into shared buffers", () => {
  const n = 1000;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    l[i] = Math.sin(i / 10) * 0.9;
    r[i] = -l[i] / 2;
  }
  const path = join(dir, "rt.wav");
  writeWav24(path, l, r);
  const back = readWav(path);
  if (!back) throw new Error("the written file did not read back");
  assert.equal(back.frames, n);
  assert.ok(back.l.buffer instanceof SharedArrayBuffer);
  for (let i = 0; i < n; i++) {
    assert.ok(Math.abs(back.l[i] - l[i]) < 2e-7 && Math.abs(back.r[i] - r[i]) < 2e-7, `frame ${i}`);
  }
  assert.equal(encodeWav24(l, r).readUInt16LE(34), 24, "24 bits per sample");
});

test("a mono 16-bit 44.1 kHz WAV is read directly with both channels filled", () => {
  const kick = readWav(join(import.meta.dirname, "..", "samples", "kick.wav"));
  if (!kick) throw new Error("kick.wav did not read");
  assert.ok(kick.frames > 1000);
  assert.deepEqual(kick.l, kick.r);
});

test("other rates and formats decode through ffmpeg to 44.1 kHz stereo", async () => {
  const cases: [string, string[]][] = [
    ["s48.wav", []],
    ["s.mp3", ["-c:a", "libmp3lame"]],
    ["s.aif", []],
    ["s.aiff", []],
    ["s.flac", []],
    ["s.ogg", ["-c:a", "libopus"]],
  ];
  for (const [name, args] of cases) {
    const path = fixture(name, args);
    assert.equal(readWav(path), null, `${name} is not a direct read`);
    const audio = await decodeFile(path);
    assert.ok(Math.abs(audio.frames - 22050) < 2000, `${name}: ${audio.frames} frames`);
    assert.ok(Math.abs(crossingsPerSec(audio.l.subarray(4000, 18000)) - 882) < 15, `${name} pitch`);
    assert.ok(audio.r.buffer instanceof SharedArrayBuffer);
  }
});

test("an undecodable file rejects with a readable error", async () => {
  const path = join(dir, "junk.mp3");
  writeFileSync(path, "not audio");
  await assert.rejects(decodeFile(path), /could not decode/);
});
