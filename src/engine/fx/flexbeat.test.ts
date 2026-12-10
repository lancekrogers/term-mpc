import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { newProject } from "../../model.ts";
import { Engine } from "../engine.ts";
import { FLEX_EFFECTS, FLEX_PADS, FlexBeat } from "./flexbeat.ts";
import { installFx } from "./index.ts";
import { finite, maxDiff, noise, rms, rmsDiff, run, sine, SR, stereo, tone } from "./testkit.ts";

// 126 BPM makes a beat 21000 frames, so every 16th lands on a whole frame.
const BPM = 126;
const BEAT = (60 * SR) / BPM;
const padOf = (name: string) => FLEX_PADS.indexOf(name);

function flex(opts: { mode?: "oneshot" | "loop"; quantize?: boolean; mix?: number } = {}): FlexBeat {
  const f = new FlexBeat();
  f.mode = opts.mode ?? "oneshot";
  f.quantize = opts.quantize ?? false;
  f.setMix(opts.mix ?? 1);
  return f;
}

/** Plays `input` and selects `pad` at frame `at` (a block boundary). */
function play(f: FlexBeat, input: Float32Array, pad: number, at = 0, playing = false) {
  return run(f, stereo(input), { bpm: BPM, playing, each: (frame) => frame === at && f.trigger(pad) });
}

describe("Flex Beat table", () => {
  test("pad 1 Empty and fifteen effects", () => {
    assert.equal(FLEX_PADS.length, 16);
    assert.equal(FLEX_PADS[0], "Empty");
    assert.equal(new Set(FLEX_PADS).size, 16);
  });

  test("every read curve stays at or behind the trigger-relative present", () => {
    for (const fx of FLEX_EFFECTS) {
      for (let b = 0; b < fx.beats; b += 1 / 256) assert.ok(fx.read(b) <= b + 1e-9, `${fx.name} at ${b}`);
    }
  });
});

describe("Flex Beat transparency", () => {
  test("Empty is bit-identical", () => {
    const input = noise(1);
    const out = play(flex(), input, 0);
    assert.equal(maxDiff(out.l, input), 0);
  });

  test("Mix 0 is bit-identical with an effect running", () => {
    const input = noise(1);
    const out = play(flex({ mix: 0, mode: "loop" }), input, padOf("Reverse Bar"));
    assert.equal(maxDiff(out.l, input), 0);
  });

  test("One Shot returns to Empty and then leaves the signal alone", () => {
    const f = flex();
    const seen: number[] = [];
    f.onChange = (p) => seen.push(p);
    const input = noise(3);
    const out = play(f, input, padOf("Stutter 16th"));
    assert.deepEqual(seen, [padOf("Stutter 16th"), 0]);
    assert.ok(rmsDiff(out.l, input, 0, BEAT) > 0.05, "effect while it runs");
    const after = BEAT + Math.round(0.02 * SR);
    assert.equal(maxDiff(out.l.subarray(after), input.subarray(after)), 0, "untouched after it ends");
  });

  test("Loop keeps repeating until Empty is chosen", () => {
    const f = flex({ mode: "loop" });
    const input = noise(4);
    const out = run(f, stereo(input), {
      bpm: BPM,
      each: (frame) => {
        if (frame === 0) f.trigger(padOf("Stutter 16th"));
        if (frame === 256 * 600) f.trigger(0);
      },
    });
    const L = BEAT / 4;
    assert.ok(rmsDiff(out.l.subarray(3 * BEAT + 200, 3 * BEAT + L - 200), out.l.subarray(3 * BEAT + L + 200, 3 * BEAT + 2 * L - 200)) < 1e-6, "still stuttering in beat 4");
    const end = 256 * 600 + Math.round(0.02 * SR);
    assert.equal(maxDiff(out.l.subarray(end), input.subarray(end)), 0);
  });
});

describe("Flex Beat effects", () => {
  test("every effect changes the signal and stays finite", () => {
    const input = noise(2.5);
    for (let pad = 1; pad < 16; pad++) {
      const out = play(flex({ mode: "loop" }), input, pad, 256 * 40);
      assert.ok(finite(out.l) && finite(out.r), FLEX_PADS[pad]);
      assert.ok(rmsDiff(out.l, input, 256 * 40) > 0.05, `${FLEX_PADS[pad]} changes the sound`);
    }
  });

  test("Stutter 16th repeats one 16th", () => {
    const input = noise(1);
    const out = play(flex(), input, padOf("Stutter 16th"));
    const L = BEAT / 4;
    assert.ok(maxDiff(out.l.subarray(L + 200, 2 * L - 200), input.subarray(200, L - 200)) < 1e-6);
  });

  test("Reverse Bar plays the bar before the trigger backwards", () => {
    const input = noise(4);
    const at = 256 * 400;
    const out = play(flex(), input, padOf("Reverse Bar"), at);
    let d = 0;
    for (let k = 1000; k < 3 * BEAT; k++) d = Math.max(d, Math.abs(out.l[at + k] - input[at - k]));
    assert.ok(d < 1e-6, `max error ${d}`);
  });

  test("Tape Stop slows the pitch down", () => {
    const input = sine(1000, 2);
    const out = play(flex(), input, padOf("Tape Stop"));
    const lateFrom = Math.round(1.5 * BEAT);
    const late = out.l.subarray(lateFrom, lateFrom + 2048);
    assert.ok(tone(late, 1000) < 0.05, "no longer at the original pitch");
    assert.ok(tone(late, 250) > tone(late, 1000), "lower");
  });

  test("Gate 16ths silences the closed steps", () => {
    const input = sine(300, 2, 0.5);
    const out = play(flex(), input, padOf("Gate 16ths"));
    const step = BEAT / 4;
    assert.ok(rms(out.l, step + 300, 2 * step - 300) < 0.01, "step 2 closed");
    assert.ok(rms(out.l, 300, step * 0.7) > 0.3, "step 1 open");
  });

  test("Half Time plays each 8th twice", () => {
    const input = noise(2);
    const out = play(flex(), input, padOf("Half Time"));
    const e = BEAT / 2;
    assert.ok(maxDiff(out.l.subarray(e + 200, 2 * e - 200), input.subarray(200, e - 200)) < 1e-6);
  });

  test("Double Time plays the previous bar at twice the speed", () => {
    const input = sine(500, 4);
    const at = 256 * 400;
    const out = play(flex(), input, padOf("Double Time"), at);
    assert.ok(tone(out.l, 1000, at + 2000, at + 6000) > 0.3);
  });

  test("Quantize starts the effect on the nearest 16th", () => {
    const input = noise(2);
    // Frame 9216 is tick 421: 181 past a 16th, so the start waits for tick 480.
    const at = 256 * 36;
    const out = play(flex({ quantize: true }), input, padOf("Reverse Bar"), at, true);
    const boundary = Math.round((480 / 960) * BEAT);
    assert.equal(maxDiff(out.l.subarray(0, boundary - 2), input.subarray(0, boundary - 2)), 0, "untouched until the 16th");
    assert.ok(rmsDiff(out.l, input, boundary + 300, boundary + 4000) > 0.1, "running after it");
  });
});

describe("Flex Beat commands", () => {
  test("commands and setProject drive the slot; malformed ones are ignored", () => {
    const e = new Engine();
    const fx = installFx(e);
    e.apply({ type: "flex.mode", mode: "loop" });
    e.apply({ type: "flex.quantize", on: false });
    e.apply({ type: "flex.mix", value: 0.4 });
    e.apply({ type: "flex.mix", value: Number.NaN });
    e.apply({ type: "flex.mode", mode: "sideways" });
    e.apply({ type: "flex.pad", pad: 99 });
    assert.equal(fx.flexBeat.mode, "loop");
    assert.equal(fx.flexBeat.quantize, false);
    assert.equal(fx.flexBeat.mix, 0.4);
    const p = newProject();
    p.flexBeat = { mode: "oneshot", quantize: true, mix: 0.7 };
    e.apply({ type: "setProject", project: p });
    assert.equal(fx.flexBeat.mode, "oneshot");
    assert.equal(fx.flexBeat.quantize, true);
    assert.equal(fx.flexBeat.mix, 0.7);
    e.apply({ type: "flex.pad", pad: 3 });
    const l = new Float32Array(256);
    e.process(l, new Float32Array(256), 256);
    assert.deepEqual(e.drain().filter((ev) => ev.type === "flexBeat"), [{ type: "flexBeat", pad: 3 }]);
  });
});
