// Slice hits: a pad's chop points select what a hit plays, with the pad's
// own parameters, live and from a sequence, and slice hits record.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { chopRegions } from "../chop.ts";
import { newProject, type Pad } from "../model.ts";
import { SR } from "./dsp.ts";
import { Engine, type EngineCommand, type EngineEvent } from "./engine.ts";

/** 1 s in four quarters at levels 0.1, 0.2, 0.3, 0.4. */
function steps(): Float32Array {
  const out = new Float32Array(SR);
  for (let i = 0; i < SR; i++) out[i] = 0.1 * (1 + Math.floor((i * 4) / SR));
  return out;
}

function setup(params: Partial<Pad>): Engine {
  const e = new Engine();
  const p = newProject();
  e.apply({ type: "setProject", project: p });
  const s = steps();
  e.apply({ type: "loadSample", id: "s", l: s, r: s.slice() });
  e.apply({ type: "setPad", pad: 0, params: { sample: "s", velSens: 0, chop: { on: true, type: "regions4", threshold: 50, points: chopRegions(4) }, ...params } });
  return e;
}

function render(e: Engine, frames: number): Float32Array {
  const out = new Float32Array(frames);
  const l = new Float32Array(256);
  const r = new Float32Array(256);
  for (let at = 0; at < frames; at += 256) {
    const n = Math.min(256, frames - at);
    e.process(l, r, n);
    out.set(l.subarray(0, n), at);
  }
  return out;
}

/** [first, last] frame above a tiny level, and the level in the middle of that span. */
function sound(x: Float32Array): { first: number; last: number; mid: number } {
  let first = -1;
  let last = -1;
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i]) > 1e-4) {
      if (first < 0) first = i;
      last = i;
    }
  }
  return { first, last, mid: x[Math.floor((first + last) / 2)] };
}

const hit = (e: Engine, slice?: number) =>
  e.apply({ type: "padDown", pad: 0, vel: 127, ...(slice === undefined ? {} : { slice }) } as EngineCommand);

describe("slice playback", () => {
  test("a slice hit plays only that slice", () => {
    const whole = setup({});
    hit(whole);
    const unit = render(whole, SR + 2048)[1000] / 0.1;
    for (let k = 0; k < 4; k++) {
      const e = setup({});
      hit(e, k);
      const s = sound(render(e, SR + 2048));
      assert.ok(Math.abs(s.last - s.first + 1 - SR / 4) <= 2, `slice ${k} length ${s.last - s.first + 1}`);
      assert.ok(Math.abs(s.mid / unit - 0.1 * (k + 1)) < 0.002, `slice ${k} level`);
    }
  });

  test("slices follow the pad's Start/End, level and tune", () => {
    const e = setup({ start: 0.5, end: 1, volumeDb: -6.0206, semi: 12 });
    const ref = setup({});
    hit(ref, 0);
    const refLevel = sound(render(ref, SR)).mid / 0.1;
    hit(e, 1);
    const s = sound(render(e, SR));
    assert.ok(Math.abs(s.last - s.first + 1 - SR / 16) <= 2, "an eighth of the window at double speed");
    // Slice 2 of the second half is the end of the third quarter (0.3), at -6 dB.
    assert.ok(Math.abs(s.mid / refLevel - 0.5 * 0.3) < 0.005, "the slice's audio at half level");
  });

  test("a slice past the list plays the whole region", () => {
    const e = setup({ chop: { on: true, type: "manual", threshold: 50, points: [0, 0.5] } });
    hit(e, 5);
    const s = sound(render(e, SR + 2048));
    assert.ok(Math.abs(s.last - s.first + 1 - SR) <= 2);
  });

  test("warp stretches every slice by the window's ratio", () => {
    const e = setup({ warp: 200 });
    hit(e, 2);
    const s = sound(render(e, SR));
    assert.ok(Math.abs(s.last - s.first + 1 - SR / 2) <= 64, `length ${s.last - s.first + 1}`);
    const seqWarp = setup({ warp: "seq", beats: 4 });
    hit(seqWarp, 3);
    // 4 beats at 120 BPM = 2 s for the whole window, so each quarter lasts 0.5 s.
    const q = sound(render(seqWarp, SR));
    assert.ok(Math.abs(q.last - q.first + 1 - SR / 2) <= 64, `seq warp slice ${q.last - q.first + 1}`);
  });

  test("a sequenced slice event plays its slice", () => {
    const e = setup({});
    const p = newProject();
    p.pads[0] = { ...p.pads[0], sample: "s", velSens: 0, chop: { on: true, type: "regions4", threshold: 50, points: chopRegions(4) } };
    p.sequences[0].events = [{ tick: 0, pad: 0, vel: 127, dur: 240, slice: 3 }];
    e.apply({ type: "setProject", project: p });
    e.apply({ type: "play" } as EngineCommand);
    const s = sound(render(e, SR / 2));
    assert.equal(s.first, 0);
    assert.ok(Math.abs(s.last - s.first + 1 - SR / 4) <= 2);
  });

  test("slice hits record into the sequence with their slice", () => {
    const e = setup({});
    e.apply({ type: "record", on: true } as EngineCommand);
    e.apply({ type: "play" } as EngineCommand);
    render(e, 4096);
    hit(e, 2);
    render(e, 256);
    const notes = e.drain().filter((ev: EngineEvent) => ev.type === "note") as { slice?: number }[];
    assert.equal(notes.length, 1);
    assert.equal(notes[0].slice, 2);
  });
});
