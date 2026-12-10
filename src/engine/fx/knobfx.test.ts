import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { newProject } from "../../model.ts";
import { Engine } from "../engine.ts";
import { installFx } from "./index.ts";
import { KNOB_FX, KNOB_FX_NAMES, KnobFx } from "./knobfx/index.ts";
import { formatParam, paramNorm } from "./params.ts";
import { band, crest, distinct, drums, maxDiff, noise, peak, rms, rmsDiff, run, sine, SR, stereo, tone } from "./testkit.ts";

const SKIP = Math.round(0.05 * SR);

/** Normalised value for a display value of parameter `k`. */
function norm(name: string, k: number, value: number | string): number {
  const spec = KNOB_FX.find((s) => s.name === name)!.params[k]!;
  if (typeof value === "string") {
    const list = spec.choices ?? spec.sync?.choices ?? [];
    return list.length > 1 ? list.indexOf(value) / (list.length - 1) : 0;
  }
  return paramNorm(spec, value);
}

function knob(name: string, params: Record<number, number | string> = {}): KnobFx {
  const fx = new KnobFx();
  assert.ok(fx.load(name), name);
  for (const [k, v] of Object.entries(params)) fx.setParam(Number(k), norm(name, Number(k), v));
  fx.setState(true, false);
  return fx;
}

function apply(name: string, input: Float32Array | { l: Float32Array; r: Float32Array }, params: Record<number, number | string> = {}, opts = {}) {
  return run(knob(name, params), input instanceof Float32Array ? stereo(input) : input, opts);
}

const impulse = (at: number, sec = 1) => {
  const x = new Float32Array(Math.round(sec * SR));
  x[at] = 1;
  return x;
};
const argmax = (x: Float32Array, from: number, to: number) => {
  let best = from;
  for (let i = from; i < to; i++) if (Math.abs(x[i]) > Math.abs(x[best])) best = i;
  return best;
};

describe("Knob FX table", () => {
  test("every effect in the guide's list, with metadata for six knobs", () => {
    assert.equal(KNOB_FX.length, 28);
    assert.deepEqual(KNOB_FX_NAMES.slice(0, 8), ["Delay", "Diff Delay", "Tape Delay", "Sample Delay", "Reverb Small", "Reverb Medium", "Reverb Large", "Spring Reverb"]);
    for (const s of KNOB_FX) assert.equal(s.params.length, 6, s.name);
    const delay = KNOB_FX[0];
    assert.equal(formatParam(delay.params[0]!, 1, [1, 0, 0, 1]), "8/4");
    assert.equal(formatParam(delay.params[0]!, 1, [1, 0, 0, 0]), "2.00 s");
    assert.equal(formatParam(KNOB_FX[4].params[1]!, 1), "+inf s");
    assert.equal(formatParam(KNOB_FX.find((s) => s.name === "Soft Clipper")!.params[5]!, 0), "-Inf");
  });

  test("unknown names are refused", () => {
    const fx = new KnobFx();
    assert.equal(fx.load("Nope"), false);
    assert.equal(fx.type, "Delay");
    assert.equal(fx.setParam(6, 0.5), false);
    assert.equal(fx.setParam(0, Number.NaN), false);
  });
});

describe("Knob FX bypass", () => {
  test("off or bypassed is bit-identical for every effect", () => {
    const input = stereo(noise(0.2));
    for (const name of KNOB_FX_NAMES) {
      const fx = knob(name);
      fx.setState(true, true);
      assert.equal(maxDiff(run(fx, input).l, input.l), 0, `${name} bypassed`);
      fx.setState(false, false);
      assert.equal(maxDiff(run(fx, input).l, input.l), 0, `${name} off`);
    }
  });

  test("Mix 0 is bit-identical", () => {
    const input = stereo(noise(0.2));
    for (const spec of KNOB_FX) {
      const k = spec.params.findIndex((p) => p?.label === "Mix");
      if (k < 0) continue;
      const fx = knob(spec.name);
      fx.setParam(k, 0);
      assert.equal(maxDiff(run(fx, input).l, input.l), 0, spec.name);
    }
  });

  test("neutral settings of effects without a Mix leave the signal unchanged", () => {
    const input = noise(0.3, 0.3);
    const cases: [string, Record<number, number | string>][] = [
      ["Sample Delay", { 0: 0, 1: 0 }],
      ["Transient", { 0: 0, 2: 0 }],
      ["Noise Gate", { 1: 0 }],
      ["Pumper", { 2: 0 }],
      ["Limiter", { 0: 0, 1: 0 }],
    ];
    for (const [name, p] of cases) assert.ok(maxDiff(apply(name, input, p).l, input) < 1e-6, name);
  });
});

describe("Knob FX effects", () => {
  test("Delay echoes at the free time and at the synced division", () => {
    const free = apply("Delay", impulse(100), { 0: 100, 1: 0, 2: 100, 3: "Off", 4: 20000 });
    assert.equal(argmax(free.l, 200, SR - 1), 100 + 4410);
    const synced = apply("Delay", impulse(100), { 0: "1/8", 1: 0, 2: 100, 3: "On" });
    assert.equal(argmax(synced.l, 200, SR - 1), 100 + SR / 4);
  });

  test("Diff Delay smears the echo", () => {
    const plain = apply("Delay", impulse(100), { 0: "1/8", 1: 50, 2: 100 });
    const diff = apply("Diff Delay", impulse(100), { 0: "1/8", 1: 50, 2: 100, 4: 100 });
    const count = (x: Float32Array) => x.subarray(200).filter((v) => Math.abs(v) > 1e-3).length;
    assert.ok(count(diff.l) > 3 * count(plain.l), `${count(diff.l)} vs ${count(plain.l)}`);
  });

  test("Tape Delay echoes near the synced time and wobbles", () => {
    const out = apply("Tape Delay", impulse(100, 1.5), { 0: "1/8", 1: 0, 2: 100, 3: 0 });
    const at = argmax(out.l, 200, out.l.length);
    assert.ok(Math.abs(at - (100 + SR / 4)) < 50, `echo at ${at}`);
    const spread = apply("Tape Delay", impulse(100, 1.5), { 0: "1/8", 1: 0, 2: 100, 3: 0, 5: 100 });
    assert.ok(argmax(spread.r, 200, spread.r.length) > at + 1000, "Spread delays the right head");
  });

  test("Sample Delay shifts each side", () => {
    const input = noise(0.2);
    const out = apply("Sample Delay", input, { 0: 10, 1: 0 });
    assert.ok(maxDiff(out.l.subarray(441), input.subarray(0, input.length - 441)) < 1e-6);
    assert.ok(maxDiff(out.r, input) < 1e-6);
  });

  test("reverbs ring after the input stops; +inf freezes the tail", () => {
    const burst = new Float32Array(SR * 4);
    burst.set(noise(0.2));
    for (const name of ["Reverb Small", "Reverb Medium", "Reverb Large", "Spring Reverb"]) {
      const out = apply(name, burst, { 2: 100 });
      assert.ok(rms(out.l, Math.round(0.4 * SR), Math.round(0.6 * SR)) > 0.003, `${name} tail`);
    }
    const frozen = apply("Reverb Large", burst, { 1: Infinity, 2: 100 });
    const a = rms(frozen.l, SR, 2 * SR);
    const b = rms(frozen.l, 3 * SR, 4 * SR);
    assert.ok(a > 0.005 && b > 0.5 * a, `frozen ${a} -> ${b}`);
    const decaying = apply("Reverb Large", burst, { 1: 0.4, 2: 100 });
    assert.ok(rms(decaying.l, 3 * SR, 4 * SR) < 1e-4, "short time decays");
  });

  test("HP, LP and BP filters move band energy", () => {
    const low = sine(100, 0.5, 0.3);
    const high = sine(8000, 0.5, 0.3);
    const mixIn = low.map((v, i) => v + high[i]);
    const hp = apply("HP Filter", mixIn, { 0: 2000 });
    assert.ok(tone(hp.l, 100, SKIP) < 0.01 && tone(hp.l, 8000, SKIP) > 0.25);
    const lp = apply("LP Filter", mixIn, { 0: 500 });
    assert.ok(tone(lp.l, 8000, SKIP) < 0.01 && tone(lp.l, 100, SKIP) > 0.25);
    const bp = apply("BP Filter", mixIn, { 0: 1000, 1: 5 });
    assert.ok(tone(bp.l, 100, SKIP) < 0.03 && tone(bp.l, 8000, SKIP) < 0.03);
    const res = apply("LP Filter", noise(0.5), { 0: 1000, 1: 100 });
    const flat = apply("LP Filter", noise(0.5), { 0: 1000, 1: 0 });
    assert.ok(tone(res.l, 1000, SKIP) > 2 * tone(flat.l, 1000, SKIP), "resonance peaks at the cutoff");
  });

  test("Bus Compressor lowers the crest factor; Output adds gain", () => {
    const input = drums(2, 0.2);
    const out = apply("Bus Compressor", input, { 0: 0, 1: 0, 2: -30, 3: 10 });
    assert.ok(crest(out.l, SR / 2) < crest(input, SR / 2) * 0.85);
    const loud = apply("Bus Compressor", input, { 2: 0, 3: 1, 4: 12 });
    assert.ok(rms(loud.l) > 2 * rms(input));
  });

  test("Limiter raises the level and never passes the ceiling", () => {
    const input = drums(1, 0.3);
    const out = apply("Limiter", input, { 0: 24, 1: -6 });
    const ceiling = Math.pow(10, -6 / 20);
    assert.ok(peak(out.l) <= ceiling + 1e-6, `peak ${peak(out.l)}`);
    const fast = apply("Limiter", drums(1), { 0: 36, 1: -6, 2: 10 });
    assert.ok(peak(fast.l) <= ceiling + 1e-6, `fast release peak ${peak(fast.l)}`);
    assert.ok(rms(out.l) > 2 * rms(input));
  });

  test("Pumper ducks on every division, in time with the transport", () => {
    const input = sine(200, 1, 0.5);
    const out = apply("Pumper", input, { 0: "1/4", 2: 100, 3: 0, 5: 100 });
    const beat = SR / 2;
    assert.ok(rms(out.l, beat + 200, beat + 600) < 0.1 * rms(out.l, beat - 2000, beat - 1000), "down at the beat, up before it");
  });

  test("Transient boosts or softens attacks", () => {
    const input = drums(2, 0.2);
    assert.ok(crest(apply("Transient", input, { 0: 100, 1: 0, 2: 0 }).l, SR / 2) > crest(input, SR / 2) * 1.1);
    assert.ok(crest(apply("Transient", input, { 0: -100, 2: 0 }).l, SR / 2) < crest(input, SR / 2) * 0.9);
  });

  test("Noise Gate closes below the threshold", () => {
    const quiet = noise(1, 0.001);
    const out = apply("Noise Gate", quiet, { 0: -40, 1: -80 });
    assert.ok(rms(out.l, SR / 2) < rms(quiet, SR / 2) * 0.01);
    const loud = noise(1, 0.5);
    assert.ok(rms(apply("Noise Gate", loud, { 0: -40, 1: -80 }).l, SR / 2) > 0.2);
  });

  test("Amp Sim, Tube Drive and Soft Clipper add harmonics", () => {
    const input = sine(220, 0.5, 0.5);
    for (const [name, p] of [
      ["Amp Sim", { 0: "D.I.", 1: 6 }],
      ["Tube Drive", { 0: 80, 2: 60 }],
      ["Soft Clipper", { 0: 1000 }],
    ] as const) {
      const out = apply(name, input, p);
      assert.ok(tone(out.l, 660, SKIP) > 0.02 || tone(out.l, 440, SKIP) > 0.02, `${name} harmonics`);
    }
    const clipped = apply("Soft Clipper", input, { 0: 10000 });
    assert.ok(peak(clipped.l) <= 1, "clipped to full scale");
    const muted = apply("Soft Clipper", input, { 5: -Infinity });
    assert.equal(peak(muted.l), 0, "Post Lvl -Inf");
    const cabs = apply("Amp Sim", noise(0.5), { 0: "Radio", 1: 0 });
    assert.ok(band(cabs.l, 200, false, SKIP) < 0.5 * band(noise(0.5), 200, false, SKIP), "Radio cab cuts lows");
  });

  test("modulation effects change the signal; voices and models matter", () => {
    const input = noise(0.5);
    for (const name of ["Ensemble", "Multi-Chorus", "Phaser", "Flanger", "Auto-Wah"]) {
      const out = apply(name, input, { 2: 100 });
      assert.ok(rmsDiff(out.l, input, SKIP) > 0.05, name);
    }
    const three = apply("Multi-Chorus", input, { 2: 100, 3: "3" });
    const six = apply("Multi-Chorus", input, { 2: 100, 3: "6" });
    assert.ok(rmsDiff(three.l, six.l, SKIP) > 0.02, "voice count");
    const vibe = apply("Phaser", input, { 2: 100, 3: "Vibe" });
    const tron = apply("Phaser", input, { 2: 100, 3: "Tron" });
    assert.ok(rmsDiff(vibe.l, tron.l, SKIP) > 0.02, "model");
  });

  test("Auto-Pan moves the signal between sides", () => {
    const input = sine(300, 2, 0.5);
    const out = apply("Auto-Pan", input, { 0: 60, 2: 100 });
    const w = SR / 20;
    let lo = Infinity;
    let hi = 0;
    for (let i = 0; i + w < out.l.length; i += w) {
      const v = rms(out.l, i, i + w);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    assert.ok(hi > 4 * lo, `${lo}..${hi}`);
  });

  test("emulators: Vintage reduces resolution, Vinyl and Tape add noise", () => {
    const input = noise(0.5, 0.3);
    const sp = apply("Vintage Emulator", input, { 0: "SP1200" });
    assert.ok(distinct(sp.l, SKIP) < (sp.l.length - SKIP) * 0.7, "rate reduction holds samples");
    const mpc60 = apply("Vintage Emulator", input, { 0: "MPC60" });
    assert.ok(rmsDiff(mpc60.l, sp.l, SKIP) > 0.01, "machines differ");
    const silence = new Float32Array(SR);
    assert.ok(peak(apply("Vinyl Emulator", silence, { 1: 100 }).l) > 0.01, "crackle");
    assert.ok(rms(apply("Tape Emulator", silence, { 1: 100 }).l) > 1e-4, "hiss");
    assert.ok(rmsDiff(apply("Tape Emulator", input, { 0: 100 }).l, input, SKIP) > 0.05, "wow");
  });
});

describe("Knob FX routing in the engine", () => {
  function engineWithPads() {
    const e = new Engine();
    const fx = installFx(e);
    const s = sine(330, 1, 0.5);
    e.apply({ type: "loadSample", id: "s", l: s, r: s.slice() });
    e.apply({ type: "setPad", pad: 0, params: { sample: "s" } });
    e.apply({ type: "setPad", pad: 1, params: { sample: "s" } });
    return { e, fx };
  }
  const render = (e: Engine, sec: number) => {
    const n = Math.round(sec * SR);
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    const bl = new Float32Array(256);
    const br = new Float32Array(256);
    for (let at = 0; at < n; at += 256) {
      const k = Math.min(256, n - at);
      e.process(bl, br, k);
      l.set(bl.subarray(0, k), at);
      r.set(br.subarray(0, k), at);
    }
    return { l, r };
  };

  test("a pad outside the mask is bit-identical with the effect on and off", () => {
    const play = (on: boolean, pad: number) => {
      const { e } = engineWithPads();
      e.apply({ type: "knobFx.load", name: "LP Filter" });
      e.apply({ type: "knobFx.param", index: 0, value: 0.2 });
      e.apply({ type: "knobFx.pad", pad: 0, on: true });
      e.apply({ type: "knobFx.on", on });
      e.apply({ type: "padDown", pad, vel: 127 });
      return render(e, 0.3).l;
    };
    assert.equal(maxDiff(play(true, 1), play(false, 1)), 0, "pad 2 is not in the mask");
    assert.ok(rmsDiff(play(true, 0), play(false, 0)) > 0.05, "pad 1 is filtered");
  });

  test("B2 all pads, B3 bypass", () => {
    const { e, fx } = engineWithPads();
    e.apply({ type: "knobFx.all" });
    assert.ok(fx.knobPads.every(Boolean));
    e.apply({ type: "knobFx.load", name: "Soft Clipper" });
    e.apply({ type: "knobFx.param", index: 5, value: 0 });
    e.apply({ type: "knobFx.on", on: true });
    e.apply({ type: "padDown", pad: 1, vel: 127 });
    assert.equal(peak(render(e, 0.1).l), 0, "muted by the effect");
    e.apply({ type: "knobFx.bypass", bypass: true });
    assert.ok(peak(render(e, 0.1).l) > 0.1, "bypass restores the dry pad");
  });

  test("Rec Input Effects sends the monitored input through Knob FX", () => {
    const { e } = engineWithPads();
    e.apply({ type: "knobFx.load", name: "Soft Clipper" });
    e.apply({ type: "knobFx.param", index: 5, value: 0 });
    e.apply({ type: "knobFx.on", on: true });
    e.apply({ type: "monitor", on: true, fx: true });
    const input = sine(440, 0.1, 0.5);
    e.feedInput(input, input);
    assert.equal(peak(render(e, 0.05).l), 0, "input muted by the effect");
    e.apply({ type: "monitor", on: true, fx: false });
    e.feedInput(input, input);
    assert.ok(peak(render(e, 0.05).l) > 0.1, "dry monitor");
  });

  test("setProject restores the effect, its parameters, state and mask", () => {
    const { e, fx } = engineWithPads();
    const p = newProject();
    p.knobFx = { on: true, bypass: false, type: "LP Filter", params: [0.1, 0.3, 0, 0, 0, 0], pads: p.knobFx.pads.map((_, i) => i === 1) };
    e.apply({ type: "setProject", project: p });
    assert.equal(fx.knobFx.type, "LP Filter");
    assert.deepEqual(fx.knobFx.params.slice(0, 2), [0.1, 0.3]);
    assert.ok(fx.knobFx.active && fx.knobPads[1] && !fx.knobPads[0]);
    p.knobFx.type = "Bogus";
    e.apply({ type: "setProject", project: p });
    assert.equal(fx.knobFx.type, "Delay", "unknown type falls back to Delay");
  });
});
