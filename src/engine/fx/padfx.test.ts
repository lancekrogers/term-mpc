import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Compressor } from "./compressor.ts";
import { MAX_ACTIVE, PAD_FX, PadFx } from "./padfx.ts";
import { paramNorm } from "./params.ts";
import { band, crest as crestOf, distinct, drums, maxDiff, noise, peak, rms, rmsDiff, run, sine, SR, stereo, tone } from "./testkit.ts";

const SKIP = Math.round(0.05 * SR);

function engaged(pad: number, input: Float32Array, params: Record<number, number> = {}, pressure = 1, bpm = 120) {
  const fx = new PadFx();
  for (const [k, v] of Object.entries(params)) fx.setParam(pad, Number(k), v);
  fx.down(pad, pressure);
  return run(fx, stereo(input), { bpm });
}

const choiceNorm = (pad: number, k: number, label: string) => {
  const spec = PAD_FX[pad].params[k]!;
  return paramNorm(spec, spec.choices!.indexOf(label));
};

describe("Pad FX table", () => {
  test("16 effects with the guide's names", () => {
    assert.deepEqual(
      PAD_FX.map((s) => s.name),
      ["Half Speed", "Chorus", "Flanger", "Phaser", "Comb Filter", "LP Filter", "HP Filter", "BP Filter", "Ring Mod", "LoFi", "Color", "Granulator", "Beat Repeat", "Rev Stepper", "Delay", "Reverb"],
    );
    assert.equal(PAD_FX[14].params[0]!.choices!.length, 17);
    assert.deepEqual(PAD_FX[3].params[1]!.choices, ["2 bars", "1 bar", "1/2", "1/4", "1/4t", "1/8", "1/8t", "1/16", "1/16t", "1/32", "1/64"]);
  });
});

describe("Pad FX bypass", () => {
  test("nothing engaged is bit-identical", () => {
    const input = stereo(noise(0.3));
    const out = run(new PadFx(), input);
    assert.equal(maxDiff(out.l, input.l), 0);
    assert.equal(maxDiff(out.r, input.r), 0);
  });

  test("every effect returns to bit-identical after release", () => {
    for (let pad = 0; pad < 16; pad++) {
      const fx = new PadFx();
      const input = stereo(noise(pad >= 14 ? 9 : 1, 0.5, pad + 1));
      const tailEnd = Math.round(8.5 * SR);
      const out = run(fx, input, {
        each: (f) => {
          if (f === 0) fx.down(pad, 1);
          if (f === 256 * 40) fx.up(pad);
        },
      });
      // Delay and reverb ring out first; then the slot stops touching the signal.
      const from = pad >= 14 ? tailEnd : Math.round(0.4 * SR);
      assert.equal(maxDiff(out.l.subarray(from), input.l.subarray(from)), 0, `${PAD_FX[pad].name} after release`);
    }
  });

  test("zero pressure is bit-identical", () => {
    for (let pad = 0; pad < 16; pad++) {
      const input = noise(0.2);
      const out = engaged(pad, input, {}, 0);
      assert.equal(maxDiff(out.l, input), 0, PAD_FX[pad].name);
    }
  });
});

describe("Pad FX effects", () => {
  test("Half Speed drops a tone an octave", () => {
    const input = sine(1000, 0.5);
    const out = engaged(0, input, { 0: choiceNorm(0, 0, "x2") });
    assert.ok(tone(out.l, 500, SKIP) > 5 * tone(out.l, 1000, SKIP), "energy moves to 500 Hz");
    const half = engaged(0, input, { 0: choiceNorm(0, 0, "x2"), 1: 0 });
    assert.ok(maxDiff(half.l, input) < 1e-6, "Mix 0 leaves the input");
  });

  test("Chorus, Flanger, Phaser and Comb Filter change the signal and keep its level", () => {
    const input = noise(0.5);
    for (const pad of [1, 2, 3, 4]) {
      const out = engaged(pad, input);
      const d = rmsDiff(out.l, input, SKIP);
      assert.ok(d > 0.05, `${PAD_FX[pad].name} differs (${d})`);
      assert.ok(rms(out.l, SKIP) > 0.1 && rms(out.l, SKIP) < 0.6, `${PAD_FX[pad].name} level`);
    }
  });

  test("LP, HP and BP filters move band energy; pressure drives the cutoff", () => {
    const input = noise(0.5);
    const hiIn = band(input, 4000, true, SKIP);
    const loIn = band(input, 300, false, SKIP);
    const lp = engaged(5, input, { 2: 0 });
    assert.ok(band(lp.l, 4000, true, SKIP) < hiIn * 0.2, "LP removes highs");
    const two = sine(100, 0.5, 0.3);
    const highTone = sine(8000, 0.5, 0.3);
    for (let i = 0; i < two.length; i++) two[i] += highTone[i];
    const hp = engaged(6, two, { 2: 0 });
    assert.ok(tone(hp.l, 100, SKIP) < 0.3 * 0.05 && tone(hp.l, 8000, SKIP) > 0.15, "HP removes lows, keeps highs");
    const bp = engaged(7, input, { 2: 0 }, 0.5);
    assert.ok(band(bp.l, 4000, true, SKIP) < hiIn * 0.7 && band(bp.l, 300, false, SKIP) < loIn * 0.7, "BP removes both");
    const light = engaged(5, input, { 2: 0 }, 0.3);
    assert.ok(band(light.l, 4000, true, SKIP) > band(lp.l, 4000, true, SKIP) * 2, "less pressure, higher cutoff");
  });

  test("Ring Mod moves a tone to sidebands", () => {
    const input = sine(1000, 0.5);
    const out = engaged(8, input, { 0: 1 });
    assert.ok(tone(out.l, 1400, SKIP) > 0.1 && tone(out.l, 600, SKIP) > 0.1, "sidebands at 1000±400 Hz");
    assert.ok(tone(out.l, 1000, SKIP) < 0.05, "carrier suppressed");
  });

  test("LoFi reduces distinct sample values and holds samples", () => {
    const input = noise(0.3);
    const out = engaged(9, input, { 0: paramNorm(PAD_FX[9].params[0]!, 4), 1: 0 });
    assert.ok(distinct(out.l, SKIP) <= 16, `4 bits: ${distinct(out.l, SKIP)} values`);
    const held = engaged(9, input, { 0: 0, 1: 1 });
    let repeats = 0;
    for (let i = SKIP; i < held.l.length - 1; i++) if (held.l[i] === held.l[i + 1]) repeats++;
    assert.ok(repeats > (held.l.length - SKIP) * 0.9, "decimator holds samples");
  });

  test("Color modes each change the sound", () => {
    const input = noise(0.4, 0.4);
    const outs = [];
    for (let m = 0; m < 6; m++) {
      const out = engaged(10, input, { 0: m / 5 });
      assert.ok(rmsDiff(out.l, input, SKIP) > 0.02, `mode ${m}`);
      outs.push(out.l);
    }
    assert.ok(rmsDiff(outs[0], outs[5], SKIP) > 0.02, "Cassette differs from Radio");
  });

  test("Granulator replays grains from the past", () => {
    const input = sine(440, 1, 0.5);
    input.fill(0, Math.round(0.5 * SR));
    const out = engaged(11, input, { 0: 0.8, 1: 0 });
    assert.ok(rms(out.l, Math.round(0.55 * SR), Math.round(0.7 * SR)) > 0.02, "grains continue after the input stops");
  });

  test("Beat Repeat loops one division; Reverse plays it backwards", () => {
    const input = noise(1);
    const out = engaged(12, input, { 0: choiceNorm(12, 0, "1/16"), 1: 0 });
    const L = Math.round((SR / 2) * 0.25);
    assert.ok(maxDiff(out.l.subarray(0, L), input.subarray(0, L)) < 1e-6, "first slice is live");
    assert.ok(rmsDiff(out.l.subarray(L + 200, 2 * L - 200), out.l.subarray(2 * L + 200, 3 * L - 200)) < 1e-6, "repeats are identical");
    const rev = engaged(12, input, { 0: choiceNorm(12, 0, "1/16"), 1: 1 });
    let d = 0;
    for (let k = 200; k < L - 200; k++) d = Math.max(d, Math.abs(rev.l[L + k] - input[L - 1 - k]));
    assert.ok(d < 1e-6, "reverse repeat");
  });

  test("Beat Repeat held longer than its capture still repeats the same slice", () => {
    const input = noise(8);
    const out = engaged(12, input, { 0: choiceNorm(12, 0, "1/4"), 1: 0 });
    const L = SR / 2;
    const late = 14 * L;
    assert.ok(maxDiff(out.l.subarray(late + 200, late + L - 200), out.l.subarray(L + 200, 2 * L - 200)) < 1e-6);
  });

  test("Rev Stepper alternates forward and reverse slices", () => {
    const input = noise(2);
    const out = engaged(13, input, { 0: choiceNorm(13, 0, "1/8"), 1: paramNorm(PAD_FX[13].params[1]!, 4) });
    const D = Math.round((SR / 2) * 0.5);
    let back = 0;
    let fwd = 0;
    for (let k = 200; k < D - 200; k++) {
      back = Math.max(back, Math.abs(out.l[D + k] - input[D - 1 - k]));
      fwd = Math.max(fwd, Math.abs(out.l[2 * D + k] - input[k]));
    }
    assert.ok(back < 1e-6, "second step reversed");
    assert.ok(fwd < 1e-6, "third step forward");
    assert.ok(maxDiff(out.l.subarray(4 * D + 200, 5 * D - 200), input.subarray(4 * D + 200, 5 * D - 200)) < 1e-6, "after 4 repeats a new slice is taken");
  });

  test("Delay echoes at the set time; Ping-Pong alternates sides", () => {
    const input = new Float32Array(SR * 2);
    input[2000] = 1;
    const time = choiceNorm(14, 0, "1/8");
    const out = engaged(14, input, { 0: time, 1: 0.5 });
    const echo = 2000 + SR / 4;
    assert.ok(Math.abs(out.l[echo]) > 0.3, `echo at ${echo}: ${out.l[echo]}`);
    assert.ok(peak(out.l, 2100, echo - 10) < 1e-3, "nothing before the echo");
    const pp = engaged(14, input, { 0: time, 1: 0.5, 2: 1 });
    assert.ok(Math.abs(pp.l[echo]) > 0.2 && Math.abs(pp.r[echo]) < 1e-3, "first repeat on the left");
    assert.ok(Math.abs(pp.r[echo + SR / 4]) > 0.1, "second repeat on the right");
  });

  test("a Delay tapped shorter than its time still returns its echo after release", () => {
    const input = new Float32Array(SR);
    input[2000] = 1;
    const fx = new PadFx();
    fx.setParam(14, 0, choiceNorm(14, 0, "1/8"));
    fx.setParam(14, 1, 0.5);
    const out = run(fx, stereo(input), {
      each: (f) => {
        if (f === 0) fx.down(14, 1);
        if (f === 256 * 20) fx.up(14);
      },
    });
    assert.ok(Math.abs(out.l[2000 + SR / 4]) > 0.3, `echo ${out.l[2000 + SR / 4]}`);
    assert.ok(Math.abs(out.l[2000 + SR / 2]) > 0.1, "and the next repeat");
  });

  test("Reverb leaves a tail, longer with more Decay", () => {
    const input = noise(0.3);
    const pad = new Float32Array(SR * 2);
    pad.set(input);
    const short = engaged(15, pad, { 1: 0.1 });
    const long = engaged(15, pad, { 1: 0.9 });
    const tail = Math.round(0.8 * SR);
    assert.ok(rms(long.l, tail, tail + SR / 2) > 0.005, "tail rings");
    assert.ok(rms(long.l, tail, tail + SR / 2) > 4 * rms(short.l, tail, tail + SR / 2), "decay lengthens the tail");
  });

  test("pressure scales the amount", () => {
    const input = noise(0.5);
    const full = rmsDiff(engaged(2, input, {}, 1).l, input, SKIP);
    const half = rmsDiff(engaged(2, input, {}, 0.3).l, input, SKIP);
    assert.ok(half < full * 0.5 && half > 0, `0.3 pressure ${half} vs full ${full}`);
  });
});

describe("Pad FX engage rules", () => {
  test("at most four at once: a fifth bypasses the oldest, which returns on release", () => {
    const fx = new PadFx();
    for (const pad of [0, 1, 2, 3]) fx.down(pad);
    assert.deepEqual(fx.state().active, [0, 1, 2, 3]);
    fx.down(4);
    assert.deepEqual(fx.state().active, [1, 2, 3, 4]);
    fx.down(5);
    assert.deepEqual(fx.state().active, [2, 3, 4, 5]);
    fx.up(5);
    assert.deepEqual(fx.state().active, [1, 2, 3, 4]);
    fx.up(4);
    assert.deepEqual(fx.state().active, [0, 1, 2, 3]);
    assert.equal(MAX_ACTIVE, 4);
  });

  test("a bypassed effect is not heard", () => {
    const input = noise(0.5);
    const fx = new PadFx();
    fx.setParam(9, 0, paramNorm(PAD_FX[9].params[0]!, 2));
    fx.setParam(9, 1, 0);
    for (const pad of [9, 1, 2, 3, 4]) fx.down(pad);
    const out = run(fx, stereo(input));
    assert.ok(distinct(out.l, SKIP) > 1000, "LoFi (oldest) was bypassed");
  });

  test("latch holds effects after release; turning it off releases them", () => {
    const fx = new PadFx();
    fx.down(3, 0.6);
    fx.setLatch(true);
    fx.up(3);
    fx.down(7);
    fx.up(7);
    assert.deepEqual(fx.state().engaged, [3, 7]);
    assert.deepEqual(fx.state().latched, [3, 7]);
    fx.unlatch(7);
    assert.deepEqual(fx.state().engaged, [3]);
    fx.setLatch(false);
    assert.deepEqual(fx.state().engaged, []);
  });

  test("pressure back up after resting at zero brings the effect back", () => {
    const input = noise(1);
    const fx = new PadFx();
    fx.setParam(9, 0, paramNorm(PAD_FX[9].params[0]!, 2));
    fx.setParam(9, 1, 0);
    const out = run(fx, stereo(input), {
      each: (f) => {
        if (f === 0) fx.down(9, 0);
        if (f === 256 * 80) fx.pressure(9, 1);
      },
    });
    assert.equal(maxDiff(out.l.subarray(0, 256 * 80), input.subarray(0, 256 * 80)), 0, "silent at zero pressure");
    assert.ok(distinct(out.l, 256 * 90) <= 4, "2-bit LoFi once pressed");
  });

  test("malformed calls are ignored", () => {
    const fx = new PadFx();
    assert.equal(fx.down(16), false);
    assert.equal(fx.down(-1), false);
    assert.equal(fx.setParam(0, 5, 0.5), false);
    assert.equal(fx.setParam(0, 0, Number.NaN), false);
    fx.down(0, Number.NaN);
    assert.deepEqual(fx.state().engaged, [0]);
  });
});

describe("Compressor", () => {
  const crest = (x: Float32Array) => crestOf(x, SR / 2);

  test("bypassed, and engaged at zero amount, are bit-identical", () => {
    const input = stereo(drums(1));
    const c = new Compressor();
    assert.equal(maxDiff(run(c, input).l, input.l), 0);
    c.set({ bypass: false, amount: 0, inBoost: 0, color: false });
    assert.equal(maxDiff(run(c, input).l, input.l), 0);
  });

  test("Amount reduces the crest factor, with make-up gain", () => {
    const input = stereo(drums(2));
    const c = new Compressor();
    c.set({ bypass: false, amount: 1, attack: 0, release: 0.5 });
    const out = run(c, input);
    assert.ok(crest(out.l) < crest(input.l) * 0.8, `crest ${crest(out.l)} vs ${crest(input.l)}`);
    assert.ok(rms(out.l, SR) > 0.5 * rms(input.l, SR), "make-up keeps the level within 6 dB");
  });

  test("Release sets how fast the level comes back after a loud passage", () => {
    const loud = sine(200, 0.4, 0.9);
    const input = new Float32Array(loud.length + Math.round(0.4 * SR));
    input.set(loud);
    input.set(sine(200, 0.4, 0.05), loud.length);
    const after = (release: number) => {
      const c = new Compressor();
      c.set({ bypass: false, amount: 1, attack: 0, release });
      const out = run(c, stereo(input)).l;
      const at = loud.length + Math.round(0.03 * SR);
      return rms(out, at, at + Math.round(0.05 * SR));
    };
    const fast = after(0);
    const slow = after(1);
    assert.ok(slow < fast * 0.8, `still held down with a slow release (${slow} vs ${fast})`);
  });

  test("In Boost drives it harder; Attack lets transients through", () => {
    const input = stereo(drums(2, 0.3));
    const base = new Compressor();
    base.set({ bypass: false, amount: 0.5, attack: 0 });
    const boosted = new Compressor();
    boosted.set({ bypass: false, amount: 0.5, attack: 0, inBoost: 1 });
    assert.ok(crest(run(boosted, input).l) < crest(run(base, input).l), "boost compresses more");
    const slow = new Compressor();
    slow.set({ bypass: false, amount: 1, attack: 1 });
    assert.ok(crest(run(slow, input).l) > crest(run(base, input).l), "slow attack keeps more punch");
  });

  test("Color adds low end and changes the sound", () => {
    const input = stereo(sine(80, 1, 0.2));
    const c = new Compressor();
    c.set({ bypass: false, color: true });
    const out = run(c, input);
    assert.ok(tone(out.l, 80, SR / 2) > tone(input.l, 80, SR / 2) * 1.2, "bass boost");
  });
});
