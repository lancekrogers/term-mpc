// Pad FX: 16 pressure-controlled effects on the summed mix, up to four at
// once. Engaging a fifth bypasses the oldest engaged one, which comes back
// when a later one is released.
import type { FxContext, FxSlot } from "../engine.ts";
import { Ramp, SR } from "./blocks.ts";
import { choice, defaultParams, type EffectSpec, exp, lin, pct, resolve, type Unit, unit01 } from "./params.ts";
import {
  BeatRepeat,
  Color,
  COLOR_MODES,
  Comb,
  DELAY_DIVS,
  Granulator,
  HalfSpeed,
  LoFi,
  ModDelay,
  PadDelay,
  PadReverb,
  Phaser,
  type PressureUnit,
  REPEAT_DIVS,
  RevStepper,
  RingMod,
  SPEEDS,
  SweepFilter,
} from "./padunits.ts";

export const PAD_FX_SLOTS = 16;
export const MAX_ACTIVE = 4;

const filter = (name: string): EffectSpec => ({
  name,
  params: [pct("Resonance", 0.4), choice("Speed", SPEEDS, 1), pct("Range", 0.3)],
});

/** Pad 1..16 in order. Three parameter slots each (K1-K3). */
export const PAD_FX: readonly EffectSpec[] = [
  { name: "Half Speed", params: [choice("Speed", ["x1.5", "x2", "x4"], 1), pct("Mix", 1), null] },
  { name: "Chorus", params: [lin("Rate", 0.4, 3.2, "Hz", 2, 0.25), pct("Depth", 0.5), pct("Feedback", 0.2)] },
  { name: "Flanger", params: [exp("Rate", 0.02, 10, "Hz", 2, 0.5), pct("Depth", 0.6), pct("Feedback", 0.5)] },
  { name: "Phaser", params: [pct("Feedback", 0.5), choice("Speed", SPEEDS, 3), pct("Range", 0.7)] },
  { name: "Comb Filter", params: [choice("Speed", SPEEDS, 3), null, null] },
  filter("LP Filter"),
  filter("HP Filter"),
  filter("BP Filter"),
  { name: "Ring Mod", params: [lin("Max Freq", 40, 400, "Hz", 2, 0.5), null, null] },
  { name: "LoFi", params: [lin("Bitcrush", 24, 2, "", 2, 0.75), pct("Decimator", 0.4), null] },
  { name: "Color", params: [choice("Mode", COLOR_MODES), null, null] },
  { name: "Granulator", params: [exp("Density", 1, 300, "/s", 1, 0.6), pct("Feedback", 0.2), exp("Grain Len", 10, 200, "ms", 1, 0.5)] },
  { name: "Beat Repeat", params: [choice("Division", REPEAT_DIVS, 4), choice("Reverse", ["Off", "On"]), pct("Resonance", 0)] },
  { name: "Rev Stepper", params: [choice("Delay Time", REPEAT_DIVS, 2), lin("Repeats", 2, 8, "", 0, 1 / 3), null] },
  { name: "Delay", params: [choice("Time", DELAY_DIVS, 6), pct("Feedback", 0.4), choice("Range", ["Normal", "X-Feedback", "Ping-Pong"])] },
  { name: "Reverb", params: [lin("Pre-Delay", 0, 250, "ms", 0, 0.08), pct("Decay", 0.5), pct("Diffusion", 0.7)] },
];

/** A send effect that can be silent for this long and still have sound to come. */
interface TailUnit extends Unit {
  tailFrames?(ctx: FxContext): number;
}

/** How pressure applies: crossfade to the effect, drive the effect itself, or feed a send that keeps ringing. */
type Blend = "mix" | "own" | "send";
const BLEND: readonly Blend[] = ["mix", "mix", "mix", "mix", "mix", "own", "own", "own", "own", "mix", "mix", "mix", "mix", "mix", "send", "send"];

export function padFxDefaults(): number[][] {
  return PAD_FX.map((s) => defaultParams(s, 3));
}

function makeUnit(index: number): Unit {
  switch (index) {
    case 0: return new HalfSpeed();
    case 1: return new ModDelay(12, 9, 0.8);
    case 2: return new ModDelay(0.3, 6, 0.9);
    case 3: return new Phaser();
    case 4: return new Comb();
    case 5: return new SweepFilter("lp");
    case 6: return new SweepFilter("hp");
    case 7: return new SweepFilter("bp");
    case 8: return new RingMod();
    case 9: return new LoFi();
    case 10: return new Color();
    case 11: return new Granulator();
    case 12: return new BeatRepeat();
    case 13: return new RevStepper();
    case 14: return new PadDelay();
    default: return new PadReverb();
  }
}

/** Full pressure travel takes this long, so presses and releases never click. */
const RAMP_SEC = 0.015;
const TAIL_FLOOR = 1e-6;

interface PadState {
  held: boolean;
  latched: boolean;
  pressure: number;
  stamp: number;
  running: boolean;
  /** Frames of silent send output since the pressure reached zero. */
  quiet: number;
  ramp: Ramp;
}

export interface PadFxState {
  /** Pads (0..15) engaged by a press or latch, oldest first. */
  engaged: number[];
  /** Engaged pads actually heard (the newest four). */
  active: number[];
  latched: number[];
  latch: boolean;
}

export class PadFx implements FxSlot {
  readonly params: number[][] = padFxDefaults();
  latch = false;
  private units: (Unit | null)[] = new Array(PAD_FX_SLOTS).fill(null);
  private pads: PadState[] = Array.from({ length: PAD_FX_SLOTS }, () => ({
    held: false,
    latched: false,
    pressure: 0,
    stamp: 0,
    running: false,
    quiet: 0,
    ramp: new Ramp(),
  }));
  private stamp = 0;
  private values = [0, 0, 0];
  private sl = new Float32Array(0);
  private sr = new Float32Array(0);
  private order: number[] = [];
  private active = new Uint8Array(PAD_FX_SLOTS);
  /** Called after any change to which effects are engaged. */
  onChange: ((state: PadFxState) => void) | null = null;

  private unit(i: number): Unit {
    let u = this.units[i];
    if (!u) {
      u = makeUnit(i);
      u.set(resolve(PAD_FX[i], this.params[i], this.values));
      this.units[i] = u;
    }
    return u;
  }

  down(pad: number, pressure = 1): boolean {
    const p = this.pads[pad];
    if (!p) return false;
    p.pressure = unit01(pressure) ?? 1;
    if (!p.held && !p.latched) p.stamp = ++this.stamp;
    p.held = true;
    if (this.latch) p.latched = true;
    this.changed();
    return true;
  }

  pressure(pad: number, pressure: number): boolean {
    const p = this.pads[pad];
    const v = unit01(pressure);
    if (!p || v === null || (!p.held && !p.latched)) return false;
    p.pressure = v;
    // A pad whose effect faded out at zero pressure comes back when pressed harder.
    if (this.active[pad]) p.running = true;
    return true;
  }

  up(pad: number): boolean {
    const p = this.pads[pad];
    if (!p || !p.held) return false;
    p.held = false;
    this.changed();
    return true;
  }

  /** Latch mode on latches every held effect at its current pressure; off releases every latched one. */
  setLatch(on: boolean): void {
    this.latch = on;
    for (const p of this.pads) p.latched = on && (p.latched || p.held);
    this.changed();
  }

  unlatch(pad: number): boolean {
    const p = this.pads[pad];
    if (!p) return false;
    p.latched = false;
    this.changed();
    return true;
  }

  setParam(pad: number, index: number, value: number): boolean {
    const v = unit01(value);
    if (!this.params[pad] || !(index >= 0 && index < 3) || v === null) return false;
    this.params[pad][index] = v;
    this.units[pad]?.set(resolve(PAD_FX[pad], this.params[pad], this.values));
    return true;
  }

  /** Restores parameters and latch mode; releases every pad. */
  load(params: readonly (readonly number[])[], latch: boolean): void {
    for (let i = 0; i < PAD_FX_SLOTS; i++) {
      for (let k = 0; k < 3; k++) this.params[i][k] = unit01(params[i]?.[k]) ?? PAD_FX[i].params[k]?.default ?? 0;
      this.units[i]?.set(resolve(PAD_FX[i], this.params[i], this.values));
    }
    this.latch = latch;
    for (const p of this.pads) p.held = p.latched = false;
    this.changed();
  }

  state(): PadFxState {
    const engaged = this.engaged();
    return {
      engaged,
      active: engaged.slice(-MAX_ACTIVE),
      latched: this.pads.flatMap((p, i) => (p.latched ? [i] : [])),
      latch: this.latch,
    };
  }

  private engaged(): number[] {
    const list: number[] = [];
    for (let i = 0; i < PAD_FX_SLOTS; i++) if (this.pads[i].held || this.pads[i].latched) list.push(i);
    return list.sort((a, b) => this.pads[a].stamp - this.pads[b].stamp);
  }

  private changed(): void {
    const active = this.engaged().slice(-MAX_ACTIVE);
    this.active.fill(0);
    for (const i of active) {
      this.active[i] = 1;
      this.pads[i].running = true;
    }
    this.onChange?.(this.state());
  }

  reset(): void {
    for (const p of this.pads) {
      p.held = p.latched = p.running = false;
      p.ramp.value = 0;
    }
    this.active.fill(0);
    for (const u of this.units) u?.reset();
  }

  process(l: Float32Array, r: Float32Array, frames: number, ctx: FxContext): void {
    const order = this.order;
    order.length = 0;
    for (let i = 0; i < PAD_FX_SLOTS; i++) if (this.pads[i].running) order.push(i);
    if (order.length === 0) return;
    order.sort((a, b) => this.pads[a].stamp - this.pads[b].stamp);
    if (this.sl.length < frames) {
      this.sl = new Float32Array(frames);
      this.sr = new Float32Array(frames);
    }
    const step = 1 / (RAMP_SEC * SR);
    for (const i of order) {
      const p = this.pads[i];
      const target = this.active[i] ? p.pressure : 0;
      p.ramp.begin(target, frames, step);
      this.run(i, l, r, frames, ctx);
      if (p.ramp.value === 0 && target === 0) {
        const tail = (this.units[i] as TailUnit | null)?.tailFrames?.(ctx) ?? 0;
        if (BLEND[i] !== "send" || p.quiet > tail) {
          p.running = false;
          p.quiet = 0;
          this.units[i]?.reset();
        }
      }
    }
  }

  private run(i: number, l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    const p = this.pads[i];
    const unit = this.unit(i);
    const { sl, sr } = this;
    const ramp = p.ramp;
    const blend = BLEND[i];
    if (blend === "send") {
      for (let k = 0; k < n; k++) {
        const a = ramp.at(k);
        sl[k] = l[k] * a;
        sr[k] = r[k] * a;
      }
      unit.process(sl, sr, n, ctx);
      let peak = 0;
      for (let k = 0; k < n; k++) {
        l[k] += sl[k];
        r[k] += sr[k];
        const m = Math.max(Math.abs(sl[k]), Math.abs(sr[k]));
        if (m > peak) peak = m;
      }
      // A delay can be silent for a whole delay time before its echo returns.
      p.quiet = peak < TAIL_FLOOR && ramp.value === 0 ? p.quiet + n : 0;
      return;
    }
    sl.set(l.subarray(0, n));
    sr.set(r.subarray(0, n));
    if (blend === "own") (unit as PressureUnit).amount = ramp.value;
    unit.process(sl, sr, n, ctx);
    for (let k = 0; k < n; k++) {
      let a = ramp.at(k);
      if (blend === "own") a = a * 4 > 1 ? 1 : a * 4;
      l[k] += a * (sl[k] - l[k]);
      r[k] += a * (sr[k] - r[k]);
    }
  }
}
