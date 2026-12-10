import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  addSlicePoint,
  chopRegions,
  chopThreshold,
  cleanPoints,
  editedChop,
  MAX_SLICES,
  mergeSlice,
  rechop,
  removeSlice,
  setSliceEnd,
  setSliceStart,
  sliceBounds,
  splitSlice,
} from "./chop.ts";
import { defaultPad, validPad } from "./model.ts";

const SR = 44100;

/** Deterministic noise. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  };
}

/** A noise floor at about -70 dB with a decaying noise burst ("click") at each position. */
function clicks(seconds: number, at: number[], amps: number[] = []): { l: Float32Array; r: Float32Array } {
  const n = Math.round(seconds * SR);
  const l = new Float32Array(n);
  const rand = rng(7);
  for (let i = 0; i < n; i++) l[i] = rand() * 0.0006;
  at.forEach((pos, k) => {
    const amp = amps[k] ?? 0.8;
    const len = Math.round(0.03 * SR);
    for (let i = 0; i < len && pos + i < n; i++) l[pos + i] += amp * rand() * 2 * Math.exp(-i / (0.006 * SR));
  });
  return { l, r: l.slice() };
}

const ms = (x: number) => Math.round((x * SR) / 1000);

describe("chop", () => {
  test("8 clicks give 8 slices at the click positions (within 5 ms)", () => {
    const at = [0, 310, 720, 900, 1333, 1800, 2210, 2650].map(ms);
    const audio = clicks(3, at, [0.9, 0.5, 0.7, 0.3, 0.8, 0.6, 0.4, 0.9]);
    const points = chopThreshold(audio, 0, 1, 50);
    assert.equal(points.length, 8);
    points.forEach((p, i) => assert.ok(Math.abs(p * audio.l.length - at[i]) <= ms(5), `slice ${i + 1}: ${p * audio.l.length} vs ${at[i]}`));
  });

  test("threshold chop works inside the Start/End window", () => {
    const at = [400, 700, 1000, 1300].map(ms);
    const audio = clicks(2, [ms(100), ...at, ms(1900)]);
    const start = ms(400) / audio.l.length;
    const end = ms(1600) / audio.l.length;
    const points = chopThreshold(audio, start, end, 50);
    assert.equal(points.length, 4);
    const span = ms(1600) - ms(400);
    points.forEach((p, i) => assert.ok(Math.abs(ms(400) + p * span - at[i]) <= ms(5)));
  });

  test("a higher threshold gives fewer slices", () => {
    const at = Array.from({ length: 10 }, (_, i) => ms(150 + i * 250));
    const amps = at.map((_, i) => 0.9 * Math.pow(0.5, i));
    const audio = clicks(3, at, amps);
    const counts = [0, 25, 50, 75, 100].map((t) => chopThreshold(audio, 0, 1, t).length);
    for (let i = 1; i < counts.length; i++) assert.ok(counts[i] <= counts[i - 1], `counts ${counts}`);
    assert.ok(counts[0] > counts[4], `counts ${counts}`);
  });

  test("never more than 16 slices; the strongest onsets stay", () => {
    const at = Array.from({ length: 30 }, (_, i) => ms(100 + i * 120));
    const amps = at.map((_, i) => (i % 2 ? 0.2 : 0.9));
    const audio = clicks(4, at, amps);
    const points = chopThreshold(audio, 0, 1, 0);
    assert.equal(points.length, MAX_SLICES);
    for (const p of points.slice(1)) {
      const k = at.findIndex((x) => Math.abs(x - p * audio.l.length) <= ms(5));
      assert.ok(k >= 0 && k % 2 === 0, "a loud click");
    }
  });

  test("silence is one slice", () => {
    assert.deepEqual(chopThreshold({ l: new Float32Array(SR), r: new Float32Array(SR) }, 0, 1, 50), [0]);
  });

  test("regions 4/8/16", () => {
    assert.deepEqual(chopRegions(4), [0, 0.25, 0.5, 0.75]);
    assert.equal(chopRegions(8).length, 8);
    assert.equal(chopRegions(16).length, 16);
    assert.deepEqual(sliceBounds(chopRegions(4), 3), [0.75, 1]);
  });

  test("Split then Merge restores the slice list", () => {
    const points = [0, 0.2, 0.45, 0.8];
    for (let i = 0; i < points.length; i++) {
      const split = splitSlice(points, i);
      assert.equal(split.length, 5);
      const [a, b] = sliceBounds(points, i);
      assert.deepEqual(sliceBounds(split, i), [a, (a + b) / 2]);
      assert.deepEqual(mergeSlice(split, i + 1), points);
    }
    assert.deepEqual(splitSlice(chopRegions(16), 3), chopRegions(16), "no 17th slice");
  });

  test("Merge joins the previous slice; ERASE removes into the previous (slice 1 into the next)", () => {
    const points = [0, 0.25, 0.5, 0.75];
    assert.deepEqual(mergeSlice(points, 2), [0, 0.25, 0.75]);
    assert.deepEqual(mergeSlice(points, 0), points);
    assert.deepEqual(removeSlice(points, 2), [0, 0.25, 0.75]);
    assert.deepEqual(removeSlice(points, 0), [0, 0.5, 0.75]);
    assert.deepEqual(removeSlice([0], 0), [0]);
  });

  test("Manual taps add slices up to 16; Start/End stay between neighbours", () => {
    let points = [0];
    for (let k = 1; k < 20; k++) points = addSlicePoint(points, k / 20);
    assert.equal(points.length, MAX_SLICES);
    assert.deepEqual(addSlicePoint([0, 0.5], 0.5), [0, 0.5]);
    assert.deepEqual(setSliceStart([0, 0.25, 0.5], 1, 0.3), [0, 0.3, 0.5]);
    assert.ok(setSliceStart([0, 0.25, 0.5], 1, 0.9)[1] < 0.5);
    assert.deepEqual(setSliceStart([0, 0.25], 0, 0.1), [0, 0.25], "slice 1 starts at the pad's Start");
    assert.deepEqual(setSliceEnd([0, 0.25, 0.5], 0, 0.1), [0, 0.1, 0.5]);
    assert.deepEqual(setSliceEnd([0, 0.25, 0.5], 2, 0.9), [0, 0.25, 0.5], "the last slice ends at the pad's End");
  });

  test("edits make the chop Manual; a type change re-chops", () => {
    const chop = defaultPad().chop;
    const edited = editedChop(chop, splitSlice([0, 0.5], 0));
    assert.equal(edited.type, "manual");
    assert.deepEqual(edited.points, [0, 0.25, 0.5]);
    const audio = clicks(1, [0, ms(500)]);
    assert.deepEqual(rechop(edited, audio, 0, 1, "regions8").points, chopRegions(8));
    assert.deepEqual(rechop(edited, audio, 0, 1, "manual").points, edited.points);
    assert.equal(rechop(chop, audio, 0, 1).points.length, 2);
  });

  test("points always satisfy the model's validation", () => {
    for (const raw of [[0.5, 0.2, 0.2, 1, -1, NaN], chopRegions(16), []]) {
      const points = cleanPoints(raw);
      assert.deepEqual(validPad({ ...defaultPad(), chop: { ...defaultPad().chop, points } }).chop.points, points);
    }
  });
});
