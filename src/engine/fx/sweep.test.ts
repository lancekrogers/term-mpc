// Every effect at the minimum and maximum of every parameter, at the slowest
// and fastest tempo, with sustained full-scale input and then silence: the
// output must stay finite and at or below +12 dBFS. Runs the slots directly,
// since the engine's own output guard would hide a failure.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FxSlot } from "../engine.ts";
import { Compressor } from "./compressor.ts";
import { FLEX_EFFECTS, FlexBeat } from "./flexbeat.ts";
import { KNOB_FX, KnobFx } from "./knobfx/index.ts";
import { PAD_FX, PadFx } from "./padfx.ts";
import type { EffectSpec } from "./params.ts";
import { noise, run, SR } from "./testkit.ts";

const BOUND = 4;
const LOUD = 1.5;
const QUIET = 0.5;

const input = (() => {
  const n = Math.round((LOUD + QUIET) * SR);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  const hiss = noise(LOUD, 0.35, 11);
  const loud = Math.round(LOUD * SR);
  for (let i = 0; i < loud; i++) {
    const sq = Math.sin((2 * Math.PI * 110 * i) / SR) >= 0 ? 0.65 : -0.65;
    l[i] = sq + hiss[i];
    r[i] = (i % 2000 < 1000 ? 0.65 : -0.65) + hiss[i];
  }
  return { l, r };
})();

function check(slot: FxSlot, label: string, bpm: number): void {
  const out = run(slot, input, { bpm });
  let p = 0;
  for (let i = 0; i < out.l.length; i++) {
    const a = Math.max(Math.abs(out.l[i]), Math.abs(out.r[i]));
    if (!(a <= BOUND)) assert.fail(`${label} @${bpm} BPM: ${Number.isFinite(a) ? `${a.toFixed(3)} at ${i}` : "not finite"}`);
    if (a > p) p = a;
  }
}

/** Parameter sets: defaults, each parameter at 0 and 1, all at 0, all at 1. */
function variants(spec: EffectSpec, count: number): [string, number[]][] {
  const defaults = Array.from({ length: count }, (_, i) => spec.params[i]?.default ?? 0);
  const out: [string, number[]][] = [["defaults", defaults]];
  for (let k = 0; k < count; k++) {
    if (!spec.params[k]) continue;
    for (const v of [0, 1]) {
      const p = defaults.slice();
      p[k] = v;
      out.push([`${spec.params[k]!.label}=${v}`, p]);
    }
  }
  out.push(["all 0", defaults.map(() => 0)], ["all 1", defaults.map(() => 1)]);
  return out;
}

describe("parameter extremes stay finite and bounded", () => {
  test("Pad FX", () => {
    PAD_FX.forEach((spec, pad) => {
      for (const [label, params] of variants(spec, 3)) {
        for (const bpm of [30, 300]) {
          const fx = new PadFx();
          params.forEach((v, k) => fx.setParam(pad, k, v));
          fx.down(pad, 1);
          check(fx, `${spec.name} ${label}`, bpm);
        }
      }
    });
  });

  test("all four Pad FX at once at full pressure", () => {
    for (const set of [[0, 2, 14, 15], [11, 12, 13, 3], [5, 8, 9, 10], [1, 4, 6, 7]]) {
      const fx = new PadFx();
      for (const pad of set) {
        for (let k = 0; k < 3; k++) fx.setParam(pad, k, 1);
        fx.down(pad, 1);
      }
      check(fx, `pads ${set}`, 30);
    }
  });

  test("Knob FX", () => {
    for (const spec of KNOB_FX) {
      for (const [label, params] of variants(spec, 6)) {
        for (const bpm of [30, 300]) {
          const fx = new KnobFx();
          fx.load(spec.name, params);
          fx.setState(true, false);
          check(fx, `${spec.name} ${label}`, bpm);
        }
      }
    }
  });

  test("Flex Beat", () => {
    for (let pad = 1; pad <= FLEX_EFFECTS.length; pad++) {
      for (const bpm of [30, 300]) {
        const f = new FlexBeat();
        f.mode = "loop";
        f.quantize = false;
        f.trigger(pad);
        check(f, FLEX_EFFECTS[pad - 1].name, bpm);
      }
    }
  });

  test("Compressor", () => {
    const keys = ["attack", "release", "amount", "inBoost"] as const;
    for (const color of [false, true]) {
      for (const v of [0, 1]) {
        for (const k of keys) {
          const c = new Compressor();
          c.set({ bypass: false, color, [k]: v });
          check(c, `color=${color} ${k}=${v}`, 120);
        }
        const c = new Compressor();
        c.set({ bypass: false, color, attack: v, release: v, amount: v, inBoost: v });
        check(c, `color=${color} all=${v}`, 120);
      }
    }
  });
});
