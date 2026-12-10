import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readWav, sharedAudio, type Audio } from "./audiofile.ts";
import { sliceBounds, windowFrames } from "./chop.ts";
import { newProject } from "./model.ts";
import {
  assignSample,
  eraseSample,
  extractSlice,
  nextFreePad,
  normalizeSample,
  peakLevel,
  peaks,
  samplePath,
  saveSample,
  trimSample,
  zoomRange,
} from "./sampleedit.ts";

/** Frame i holds i/1000 on the left and -i/1000 on the right. */
function ramp(frames: number): Audio {
  const a = sharedAudio(frames);
  for (let i = 0; i < frames; i++) {
    a.l[i] = i / 1000;
    a.r[i] = -i / 1000;
  }
  return a;
}

function scratch(): string {
  const base = process.env.TERM_MPC_RECORD_DIR;
  if (base) {
    mkdirSync(base, { recursive: true });
    return mkdtempSync(join(base, "edit-"));
  }
  return mkdtempSync(join(tmpdir(), "term-mpc-edit-"));
}

describe("sample edits", () => {
  test("Trim Sample keeps Start..End; the loop point follows the audio", () => {
    const src = ramp(1000);
    const { audio, pad } = trimSample(src, { start: 0.1, end: 0.6, loopPoint: 0.35 });
    assert.equal(audio.frames, 500);
    assert.equal(audio.l[0], src.l[100]);
    assert.equal(audio.l[499], src.l[599]);
    assert.deepEqual(pad, { start: 0, end: 1, loopPoint: 0.5 });
    assert.equal(src.l[0], 0, "the source buffer is untouched");
    assert.ok(audio.l.buffer instanceof SharedArrayBuffer);
  });

  test("Normalize brings the peak between Start and End to 0 dB", () => {
    const src = ramp(1000);
    for (let i = 0; i < 1000; i++) {
      src.l[i] *= 0.1;
      src.r[i] *= 0.1;
    }
    const { audio } = normalizeSample(src, { start: 0, end: 0.5 });
    const [s, e] = windowFrames(1000, 0, 0.5);
    assert.ok(Math.abs(peakLevel(audio, s, e) - 1) < 1e-6);
    assert.ok(Math.abs(audio.l[100] / src.l[100] - 1 / peakLevel(src, s, e)) < 1e-3, "one gain for the whole sample");
    const silent = sharedAudio(10);
    assert.equal(peakLevel(normalizeSample(silent, { start: 0, end: 1 }).audio), 0);
  });

  test("Extract copies exactly the frames the slice plays", () => {
    const src = ramp(2000);
    const pad = { start: 0.25, end: 0.75 };
    const points = [0, 0.3, 0.7];
    const { audio, pad: patch } = extractSlice(src, pad, points, 1);
    const [ws, we] = windowFrames(2000, pad.start, pad.end);
    const [a, b] = sliceBounds(points, 1);
    const from = ws + Math.floor(a * (we - ws));
    const to = ws + Math.ceil(b * (we - ws));
    assert.equal(audio.frames, to - from);
    assert.equal(audio.l[0], src.l[from]);
    assert.equal(audio.r[audio.frames - 1], src.r[to - 1]);
    assert.equal(patch.start, 0);
    assert.equal(patch.end, 1);
  });

  test("peaks at any zoom", () => {
    const src = ramp(1000);
    const all = peaks(src, 0, 1000, 10);
    assert.equal(all.max.length, 10);
    assert.ok(Math.abs(all.max[0] - 0.099) < 1e-6);
    assert.ok(Math.abs(all.min[9] + 0.999) < 1e-6);
    const close = peaks(src, 100, 104, 8);
    assert.equal(close.max[0], close.max[1], "two columns per frame show the same frame");
    assert.ok(Math.abs(close.max[0] - 0.1) < 1e-6);
    assert.equal(peaks(src, 0, 0, 5).max[0], 0);
  });

  test("zoomRange: 0 is the whole sample, 100 the smallest span, always inside", () => {
    assert.deepEqual(zoomRange(10000, 5000, 0), [0, 10000]);
    assert.deepEqual(zoomRange(10000, 5000, 100, 100), [4950, 5050]);
    assert.deepEqual(zoomRange(10000, 0, 100, 100), [0, 100]);
    assert.deepEqual(zoomRange(10000, 10000, 100, 100), [9900, 10000]);
    const [a, b] = zoomRange(10000, 5000, 50, 100);
    assert.equal(b - a, 1000);
  });

  test("next free pad, erase, assign", () => {
    let p = newProject();
    p.pads[0].sample = "a";
    p.pads[1].sample = "b";
    assert.equal(nextFreePad(p.pads), 2);
    assert.equal(nextFreePad(p.pads, 127), 127);
    const full = p.pads.map((pad) => ({ ...pad, sample: "x" }));
    assert.equal(nextFreePad(full), -1);

    p.pads[1].chop = { on: true, type: "manual", threshold: 50, points: [0, 0.5] };
    const erased = eraseSample(p, 1);
    assert.equal(erased.pads[1].sample, null);
    assert.deepEqual(erased.pads[1].chop.points, [0]);
    assert.equal(p.pads[1].sample, "b", "the input project is unchanged");

    const first = assignSample(p, 5, "/rec/take.wav", { start: 0 });
    const again = assignSample(first.project, 6, "/rec/take.wav");
    assert.equal(again.id, first.id);
    assert.equal(again.project.library.filter((e) => e.path === "/rec/take.wav").length, 1);
    p = assignSample(again.project, 7, "/other/take.wav").project;
    assert.notEqual(p.pads[7].sample, first.id);
    assert.equal(p.pads[6].sample, first.id);
  });

  test("saveSample writes a new 24-bit WAV and never replaces a file", () => {
    const dir = scratch();
    const existing = join(dir, "Loop 1.wav");
    writeFileSync(existing, "not mine");
    const audio = ramp(300);
    const path = saveSample(dir, "Loop 1", audio);
    assert.equal(path, join(dir, "Loop 1-2.wav"));
    assert.equal(readFileSync(existing, "utf8"), "not mine");
    const back = readWav(path);
    assert.ok(back);
    assert.equal(back.frames, 300);
    assert.ok(Math.abs(back.l[123] - audio.l[123]) < 1e-6);
    assert.ok(Math.abs(back.r[299] - audio.r[299]) < 1e-6);
    assert.equal(samplePath(dir, "../../etc/x"), join(dir, "-..-etc-x.wav"), "a name cannot leave the folder");
    assert.ok(!existsSync(join(dir, "-..-etc-x.wav")));
  });
});
