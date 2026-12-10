import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { newProject } from "../../model.ts";
import { Engine, type EngineCommand } from "../engine.ts";
import { renderOffline } from "../render.ts";
import { COMPRESSOR, FLEX_BEAT, formatParam, installFx, KNOB_FX, KNOBS, PAD_FX, paramNorm, paramValue } from "./index.ts";
import { maxDiff, rms, rmsDiff, sine, SR } from "./testkit.ts";

function engine() {
  const e = new Engine();
  const fx = installFx(e);
  const s = sine(220, 2, 0.5);
  e.apply({ type: "loadSample", id: "s", l: s, r: s.slice() });
  e.apply({ type: "setPad", pad: 0, params: { sample: "s" } });
  return { e, fx };
}
function render(e: Engine, sec: number): Float32Array {
  const n = Math.round(sec * SR);
  const out = new Float32Array(n);
  const bl = new Float32Array(256);
  const br = new Float32Array(256);
  for (let at = 0; at < n; at += 256) {
    const k = Math.min(256, n - at);
    e.process(bl, br, k);
    out.set(bl.subarray(0, k), at);
  }
  return out;
}

describe("effect commands through the engine", () => {
  test("Pad FX down/up reach the mix and report what is engaged", () => {
    const dry = engine();
    dry.e.apply({ type: "padDown", pad: 0, vel: 127 });
    const ref = render(dry.e, 0.4);
    const { e } = engine();
    e.apply({ type: "padFx.param", pad: 9, index: 0, value: 1 });
    e.apply({ type: "padFx.down", pad: 9, pressure: 1 });
    e.apply({ type: "padDown", pad: 0, vel: 127 });
    const wet = render(e, 0.4);
    assert.ok(rmsDiff(wet, ref, SR / 10) > 0.05, "LoFi heard");
    const events = e.drain().filter((ev) => ev.type === "padFx");
    assert.deepEqual(events.at(-1), { type: "padFx", engaged: [9], active: [9], latched: [], latch: false });
    e.apply({ type: "padFx.up", pad: 9 });
    const after = render(e, 0.4);
    const later = engine();
    later.e.apply({ type: "padDown", pad: 0, vel: 127 });
    const refAfter = render(later.e, 0.8).subarray(Math.round(0.4 * SR));
    assert.ok(maxDiff(after.subarray(SR / 10), refAfter.subarray(SR / 10)) < 1e-6, "released: dry again");
  });

  test("comp.set engages the master compressor", () => {
    const { e, fx } = engine();
    e.apply({ type: "comp.set", bypass: false, amount: 1, inBoost: 1 });
    assert.equal(fx.compressor.settings.bypass, false);
    e.apply({ type: "padDown", pad: 0, vel: 127 });
    const out = render(e, 0.5);
    const dry = engine();
    dry.e.apply({ type: "padDown", pad: 0, vel: 127 });
    assert.ok(rmsDiff(out, render(dry.e, 0.5), SR / 10) > 0.01);
  });

  test("malformed payloads never throw and change nothing", () => {
    const { e, fx } = engine();
    const bad: EngineCommand[] = [
      { type: "padFx.down", pad: "x" },
      { type: "padFx.down", pad: 16 },
      { type: "padFx.down", pad: 1.5 },
      { type: "padFx.pressure", pad: 0, pressure: "hard" },
      { type: "padFx.up" },
      { type: "padFx.param", pad: 0, index: 9, value: 1 },
      { type: "padFx.param", pad: 0, index: 0, value: Number.POSITIVE_INFINITY },
      { type: "padFx.latch", on: "yes" },
      { type: "padFx.unlatch", pad: -1 },
      { type: "knobFx.load", name: 42 },
      { type: "knobFx.load", name: "Unknown" },
      { type: "knobFx.param", index: -1, value: 0.5 },
      { type: "knobFx.param", index: 0 },
      { type: "knobFx.on" },
      { type: "knobFx.bypass", bypass: 1 },
      { type: "knobFx.pad", pad: 128 },
      { type: "flex.pad", pad: null },
      { type: "flex.mix", value: "loud" },
      { type: "comp.set", amount: Number.NaN, attack: "fast", bypass: "no" },
    ];
    for (const cmd of bad) assert.doesNotThrow(() => e.apply(cmd), JSON.stringify(cmd));
    assert.deepEqual(fx.padFx.state().engaged, []);
    assert.equal(fx.knobFx.type, "Delay");
    assert.equal(fx.knobFx.on, false);
    assert.ok(fx.knobPads.every((p) => !p));
    assert.equal(fx.compressor.settings.bypass, true);
    assert.equal(fx.compressor.settings.amount, 0);
    assert.doesNotThrow(() => render(e, 0.05));
  });

  test("setProject restores Pad FX parameters, latch and the compressor", () => {
    const { e, fx } = engine();
    e.apply({ type: "padFx.down", pad: 2 });
    const p = newProject();
    p.padFx.params[4] = [0.9, 0.1, 0.2];
    p.padFx.latch = true;
    p.compressor = { bypass: false, color: true, attack: 0.1, release: 0.2, amount: 0.6, inBoost: 0.3 };
    e.apply({ type: "setProject", project: p });
    assert.deepEqual(fx.padFx.params[4], [0.9, 0.1, 0.2]);
    assert.equal(fx.padFx.latch, true);
    assert.deepEqual(fx.padFx.state().engaged, [], "held effects are released");
    assert.deepEqual(fx.compressor.settings, p.compressor);
  });

  test("offline renders include the effects", () => {
    const p = newProject();
    p.pads[0].sample = "s";
    p.sequences[0].events = [{ tick: 0, pad: 0, vel: 127, dur: 240 }];
    const samples = new Map([["s", { l: sine(220, 1, 0.5), r: sine(220, 1, 0.5) }]]);
    const plain = renderOffline(p, samples).l;
    p.compressor = { bypass: false, color: true, attack: 0, release: 0.5, amount: 1, inBoost: 1 };
    const squashed = renderOffline(p, samples).l;
    assert.ok(rmsDiff(plain, squashed) > 0.01);
    assert.ok(rms(squashed) > 0);
  });
});

describe("parameter metadata", () => {
  test("every spec maps 0..1 to its range and back, and formats", () => {
    const all = [...PAD_FX, ...KNOB_FX, COMPRESSOR, FLEX_BEAT];
    for (const spec of all) {
      assert.ok(spec.params.length <= KNOBS.length, spec.name);
      for (const p of spec.params) {
        if (!p) continue;
        assert.ok(p.default >= 0 && p.default <= 1, `${spec.name} ${p.label} default`);
        for (const n of [0, 0.25, 0.5, 1]) {
          const v = paramValue(p, n);
          if (Number.isFinite(v)) assert.ok(Math.abs(paramNorm(p, v) - n) < 0.02 || p.curve === "choice", `${spec.name} ${p.label} ${n}`);
          assert.equal(typeof formatParam(p, n), "string");
        }
      }
    }
    const comp = COMPRESSOR.params;
    assert.equal(formatParam(comp[0]!, 0), "0.100 ms");
    assert.equal(formatParam(comp[0]!, 1), "150.000 ms");
    assert.equal(formatParam(comp[1]!, 1), "300.0 ms");
    assert.equal(formatParam(PAD_FX[11].params[0]!, 1), "300.0/s");
    assert.equal(formatParam(PAD_FX[9].params[0]!, 0), "24.00");
  });
});
