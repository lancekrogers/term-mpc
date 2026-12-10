// DSP for the 16 Pad FX. Each unit renders its full effect in place; the Pad
// FX slot blends it with the dry signal by pad pressure.
import type { FxContext } from "../engine.ts";
import { Svf } from "../dsp.ts";
import {
  Allpass1,
  allpassCoef,
  Biquad,
  Capture,
  clamp,
  DelayLine,
  divisionBeats,
  flush,
  framesPerBeat,
  JumpReader,
  Lfo,
  OnePole,
  Rng,
  safeClip,
  SR,
  tanhish,
} from "./blocks.ts";
import type { Unit } from "./params.ts";
import { Fdn } from "./reverb.ts";

export const SPEEDS = ["2 bars", "1 bar", "1/2", "1/4", "1/4t", "1/8", "1/8t", "1/16", "1/16t", "1/32", "1/64"] as const;
export const REPEAT_DIVS = ["1/4", "1/4t", "1/8", "1/8t", "1/16", "1/16t", "1/32", "1/64"] as const;
export const DELAY_DIVS = ["1/1", "1/2", "1/4d", "1/4", "1/4t", "1/8d", "1/8", "1/8t", "1/16d", "1/16", "1/16t", "1/32d", "1/32", "1/32t", "1/64d", "1/64", "1/64t"] as const;
export const COLOR_MODES = ["Cassette", "Flutter", "Tube Amp", "Vinyl", "Saturation", "Radio"] as const;

/** A unit whose sound follows pad pressure directly (filters, ring mod). */
export interface PressureUnit extends Unit {
  amount: number;
}

// ---- 1 Half Speed ----

const HALF_SPEEDS = [1.5, 2, 4];

export class HalfSpeed implements Unit {
  private cap = new Capture(1 << 19);
  private reader = new JumpReader();
  private speed = 2;
  private mix = 1;
  private segStart = -1;
  private segOut = 0;
  set(v: readonly number[]): void {
    this.speed = HALF_SPEEDS[v[0]] ?? 2;
    this.mix = v[1] / 100;
  }
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    const seg = Math.round(framesPerBeat(ctx.bpm));
    for (let i = 0; i < n; i++) {
      this.cap.write(l[i], r[i]);
      if (this.segStart < 0 || this.segOut >= seg) {
        this.segStart = this.cap.pos - 1;
        this.segOut = 0;
      }
      this.reader.read(this.cap, this.segStart + this.segOut / this.speed);
      this.segOut++;
      l[i] += this.mix * (this.reader.l - l[i]);
      r[i] += this.mix * (this.reader.r - r[i]);
    }
  }
  reset(): void {
    this.cap.reset();
    this.reader.reset();
    this.segStart = -1;
  }
}

// ---- 2 Chorus, 3 Flanger ----

export class ModDelay implements Unit {
  private dl = new DelayLine(2048);
  private dr = new DelayLine(2048);
  private lfo = new Lfo();
  private rate = 1;
  private depth = 0.5;
  private fb = 0;
  private readonly base: number;
  private readonly sweep: number;
  private readonly maxFb: number;
  constructor(baseMs: number, sweepMs: number, maxFb: number) {
    this.base = (baseMs / 1000) * SR;
    this.sweep = (sweepMs / 1000) * SR;
    this.maxFb = maxFb;
  }
  set(v: readonly number[]): void {
    this.rate = v[0];
    this.depth = v[1] / 100;
    this.fb = (v[2] / 100) * this.maxFb;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      const ph = this.lfo.phase;
      const s = this.lfo.sine(this.rate);
      const c = Math.sin(2 * Math.PI * (ph + 0.25));
      const yl = this.dl.read(this.base + this.depth * this.sweep * (0.5 + 0.5 * s));
      const yr = this.dr.read(this.base + this.depth * this.sweep * (0.5 + 0.5 * c));
      this.dl.write(safeClip(l[i] + this.fb * yl));
      this.dr.write(safeClip(r[i] + this.fb * yr));
      l[i] = (l[i] + yl) * 0.5;
      r[i] = (r[i] + yr) * 0.5;
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
    this.lfo.reset();
  }
}

// ---- 4 Phaser ----

const STAGES = 6;

export class Phaser implements Unit {
  private al = Array.from({ length: STAGES }, () => new Allpass1());
  private ar = Array.from({ length: STAGES }, () => new Allpass1());
  private lfo = new Lfo();
  private fb = 0;
  private beats = 1;
  private range = 0.7;
  private lastL = 0;
  private lastR = 0;
  set(v: readonly number[]): void {
    this.fb = (v[0] / 100) * 0.85;
    this.beats = divisionBeats(SPEEDS[v[1]] ?? "1/4");
    this.range = v[2] / 100;
  }
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    this.lfo.sync(ctx, this.beats);
    const hz = ctx.bpm / 60 / this.beats;
    let a = 0;
    for (let i = 0; i < n; i++) {
      const s = this.lfo.sine(hz);
      if ((i & 15) === 0) a = allpassCoef(500 * Math.pow(2, this.range * 4 * s));
      let xl = l[i] + this.fb * this.lastL;
      let xr = r[i] + this.fb * this.lastR;
      for (let k = 0; k < STAGES; k++) {
        xl = this.al[k].process(xl, a);
        xr = this.ar[k].process(xr, a);
      }
      this.lastL = safeClip(xl);
      this.lastR = safeClip(xr);
      l[i] = (l[i] + this.lastL) * 0.5;
      r[i] = (r[i] + this.lastR) * 0.5;
    }
  }
  reset(): void {
    for (const a of this.al) a.reset();
    for (const a of this.ar) a.reset();
    this.lfo.reset();
    this.lastL = this.lastR = 0;
  }
}

// ---- 5 Comb Filter ----

export class Comb implements Unit {
  private dl = new DelayLine(1024);
  private dr = new DelayLine(1024);
  private lfo = new Lfo();
  private beats = 1;
  set(v: readonly number[]): void {
    this.beats = divisionBeats(SPEEDS[v[0]] ?? "1/4");
  }
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    this.lfo.sync(ctx, this.beats);
    const hz = ctx.bpm / 60 / this.beats;
    for (let i = 0; i < n; i++) {
      const s = this.lfo.sine(hz);
      const d = SR * (0.001 + 0.0045 * (1 + s));
      const yl = this.dl.read(d);
      const yr = this.dr.read(d * 1.01);
      this.dl.write(safeClip(l[i] + 0.55 * yl));
      this.dr.write(safeClip(r[i] + 0.55 * yr));
      l[i] = (l[i] + yl) * 0.5;
      r[i] = (r[i] + yr) * 0.5;
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
    this.lfo.reset();
  }
}

// ---- 6-8 LP / HP / BP filter ----

/** Pressure moves the cutoff; the LFO sweeps around it by Range at Speed. */
export class SweepFilter implements PressureUnit {
  amount = 0;
  private svf = new Svf();
  private lfo = new Lfo();
  private q = 0.707;
  private beats = 4;
  private range = 0.3;
  private readonly kind: "lp" | "hp" | "bp";
  constructor(kind: "lp" | "hp" | "bp") {
    this.kind = kind;
    this.svf.mode = kind === "lp" ? 0 : kind === "bp" ? 1 : 2;
  }
  set(v: readonly number[]): void {
    this.q = 0.707 + (v[0] / 100) * 9.3;
    this.beats = divisionBeats(SPEEDS[v[1]] ?? "1 bar");
    this.range = v[2] / 100;
  }
  private base(): number {
    const a = this.amount;
    if (this.kind === "lp") return 18000 * Math.pow(2, -7.5 * a);
    if (this.kind === "hp") return 20 * Math.pow(2, 8.5 * a);
    return 150 * Math.pow(2, 5.5 * a);
  }
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    this.lfo.sync(ctx, this.beats);
    const hz = ctx.bpm / 60 / this.beats;
    const base = this.base();
    for (let i = 0; i < n; i++) {
      const s = this.lfo.sine(hz);
      if ((i & 15) === 0) this.svf.set(clamp(base * Math.pow(2, this.range * 3 * s), 20, 20000), this.q);
      l[i] = safeClip(this.svf.left(l[i]));
      r[i] = safeClip(this.svf.right(r[i]));
    }
  }
  reset(): void {
    this.svf.reset();
    this.lfo.reset();
  }
}

// ---- 9 Ring Mod ----

export class RingMod implements PressureUnit {
  amount = 0;
  private lfo = new Lfo();
  private max = 200;
  set(v: readonly number[]): void {
    this.max = v[0];
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const hz = this.max * this.amount * this.amount;
    for (let i = 0; i < n; i++) {
      const m = this.lfo.sine(hz);
      l[i] *= m;
      r[i] *= m;
    }
  }
  reset(): void {
    this.lfo.reset();
  }
}

// ---- 10 LoFi ----

export class LoFi implements Unit {
  private q = 128;
  private hold = 1;
  private phase = 1;
  private hl = 0;
  private hr = 0;
  set(v: readonly number[]): void {
    this.q = Math.pow(2, clamp(v[0], 1, 24) - 1);
    this.hold = 1 + (v[1] / 100) * 31;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const q = this.q;
    for (let i = 0; i < n; i++) {
      this.phase += 1 / this.hold;
      if (this.phase >= 1) {
        this.phase -= Math.floor(this.phase);
        this.hl = Math.round(l[i] * q) / q;
        this.hr = Math.round(r[i] * q) / q;
      }
      l[i] = this.hl;
      r[i] = this.hr;
    }
  }
  reset(): void {
    this.phase = 1;
    this.hl = this.hr = 0;
  }
}

// ---- 11 Color ----

export class Color implements Unit {
  private mode = 0;
  private dl = new DelayLine(512);
  private dr = new DelayLine(512);
  private slow = new Lfo();
  private fast = new Lfo();
  private hp = new Biquad();
  private lp = new Biquad();
  private shelf = new Biquad();
  private rng = new Rng(77);
  private crackle = 0;
  private hissLp = new OnePole();
  set(v: readonly number[]): void {
    const mode = clamp(Math.round(v[0]), 0, COLOR_MODES.length - 1);
    if (mode === this.mode && this.configured) return;
    this.mode = mode;
    this.configured = true;
    const [hpHz, lpHz, shelfDb] = [
      [40, 7500, 2],
      [20, 18000, 0],
      [30, 9000, 3],
      [45, 10000, 1],
      [20, 16000, 0],
      [450, 3000, 0],
    ][mode];
    this.hp.set("hp", hpHz, 0.707);
    this.lp.set("lp", lpHz, mode === 5 ? 1.2 : 0.707);
    this.shelf.set("lowshelf", 150, 0.707, shelfDb);
    this.hissLp.setHz(6000);
  }
  private configured = false;
  process(l: Float32Array, r: Float32Array, n: number): void {
    const m = this.mode;
    const wow = m === 0 ? 0.0012 : m === 1 ? 0.0008 : m === 3 ? 0.0006 : 0;
    const flutter = m === 1 ? 0.0004 : m === 0 ? 0.0001 : 0;
    const noise = m === 0 ? 0.004 : m === 3 ? 0.002 : m === 5 ? 0.006 : 0;
    for (let i = 0; i < n; i++) {
      let xl = l[i];
      let xr = r[i];
      if (wow > 0 || flutter > 0) {
        const d = SR * (0.003 + wow * (1 + this.slow.sine(m === 1 ? 0.9 : 0.5)) + flutter * (1 + this.fast.sine(m === 1 ? 7 : 11)));
        this.dl.write(xl);
        this.dr.write(xr);
        xl = this.dl.read(d);
        xr = this.dr.read(d);
      }
      if (m === 2) {
        xl = (tanhish(1.8 * xl + 0.15) - 0.1488) * 0.7;
        xr = (tanhish(1.8 * xr + 0.15) - 0.1488) * 0.7;
      } else if (m === 4) {
        xl = tanhish(2.5 * xl) * 0.6;
        xr = tanhish(2.5 * xr) * 0.6;
      } else if (m === 5) {
        xl = tanhish(3 * xl) * 0.5;
        xr = tanhish(3 * xr) * 0.5;
      } else if (m === 0) {
        xl = tanhish(1.3 * xl) * 0.85;
        xr = tanhish(1.3 * xr) * 0.85;
      }
      if (noise > 0) {
        const h = this.hissLp.lp(this.rng.next()) * noise;
        xl += h;
        xr += h;
      }
      if (m === 3) {
        if (this.crackle > 0) this.crackle *= 0.6;
        else if (this.rng.next() > 0.9997) this.crackle = 0.15 * this.rng.next();
        this.crackle = flush(this.crackle);
        xl += this.crackle;
        xr += this.crackle;
      }
      l[i] = this.lp.left(this.hp.left(this.shelf.left(xl)));
      r[i] = this.lp.right(this.hp.right(this.shelf.right(xr)));
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
    this.hp.reset();
    this.lp.reset();
    this.shelf.reset();
    this.hissLp.reset();
    this.crackle = 0;
  }
}

// ---- 12 Granulator ----

const GRAINS = 48;

export class Granulator implements Unit {
  private cap = new Capture(1 << 17);
  private rng = new Rng(1234);
  private pos = new Float64Array(GRAINS);
  private age = new Int32Array(GRAINS);
  private len = new Int32Array(GRAINS);
  private pan = new Float64Array(GRAINS);
  private live = new Uint8Array(GRAINS);
  private density = 30;
  private fb = 0;
  private grainLen = 4410;
  private untilNext = 0;
  private lastL = 0;
  private lastR = 0;
  set(v: readonly number[]): void {
    this.density = clamp(v[0], 1, 300);
    this.fb = (v[1] / 100) * 0.9;
    this.grainLen = Math.round((clamp(v[2], 10, 200) / 1000) * SR);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const overlap = Math.max(1, (this.density * this.grainLen) / SR);
    const norm = 1 / Math.sqrt(overlap);
    for (let i = 0; i < n; i++) {
      this.cap.write(safeClip(l[i] + this.fb * this.lastL), safeClip(r[i] + this.fb * this.lastR));
      if (--this.untilNext <= 0) {
        this.untilNext = Math.max(1, Math.round((SR / this.density) * (0.75 + 0.5 * (0.5 + 0.5 * this.rng.next()))));
        this.spawn();
      }
      let sl = 0;
      let sr = 0;
      for (let g = 0; g < GRAINS; g++) {
        if (!this.live[g]) continue;
        const t = this.age[g] / this.len[g];
        const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * t);
        this.cap.read(this.pos[g] + this.age[g]);
        sl += this.cap.outL * w * (1 - this.pan[g]);
        sr += this.cap.outR * w * (1 + this.pan[g]);
        if (++this.age[g] >= this.len[g]) this.live[g] = 0;
      }
      this.lastL = safeClip(sl * norm);
      this.lastR = safeClip(sr * norm);
      l[i] = this.lastL;
      r[i] = this.lastR;
    }
  }
  private spawn(): void {
    for (let g = 0; g < GRAINS; g++) {
      if (this.live[g]) continue;
      const len = this.grainLen;
      const back = len + Math.round((0.5 + 0.5 * this.rng.next()) * 0.3 * SR);
      this.pos[g] = this.cap.pos - 1 - back;
      this.age[g] = 0;
      this.len[g] = len;
      this.pan[g] = this.rng.next() * 0.5;
      this.live[g] = 1;
      return;
    }
  }
  reset(): void {
    this.cap.reset();
    this.live.fill(0);
    this.untilNext = 0;
    this.lastL = this.lastR = 0;
  }
}

// ---- 13 Beat Repeat, 14 Rev Stepper ----

export class BeatRepeat implements Unit {
  private cap = new Capture(1 << 18);
  private reader = new JumpReader();
  private svf = new Svf();
  private beats = 0.25;
  private reverse = false;
  private res = 0;
  private start = -1;
  private sliceLen = 0;
  private t = 0;
  set(v: readonly number[]): void {
    this.beats = divisionBeats(REPEAT_DIVS[v[0]] ?? "1/16");
    this.reverse = v[1] >= 1;
    this.res = v[2] / 100;
    this.svf.set(1400, 0.707 + this.res * 11);
  }
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    for (let i = 0; i < n; i++) {
      if (this.start < 0) {
        this.start = this.cap.pos;
        this.sliceLen = Math.max(32, Math.round(framesPerBeat(ctx.bpm) * this.beats));
        this.t = 0;
      }
      // Only the first slice is kept, so a long hold never overwrites what it repeats.
      if (this.t < this.sliceLen) this.cap.write(l[i], r[i]);
      const L = this.sliceLen;
      let p: number;
      if (this.t < L) p = this.start + this.t;
      else {
        const k = (this.t - L) % L;
        p = this.reverse ? this.start + L - 1 - k : this.start + k;
      }
      this.t++;
      this.reader.read(this.cap, p);
      let yl = this.reader.l;
      let yr = this.reader.r;
      if (this.res > 0) {
        yl = safeClip(this.svf.left(yl));
        yr = safeClip(this.svf.right(yr));
      }
      l[i] = yl;
      r[i] = yr;
    }
  }
  reset(): void {
    this.cap.reset();
    this.reader.reset();
    this.svf.reset();
    this.start = -1;
  }
}

export class RevStepper implements Unit {
  private cap = new Capture(1 << 20);
  private reader = new JumpReader();
  private beats = 0.5;
  private repeats = 4;
  private start = -1;
  private t = 0;
  private len = 0;
  set(v: readonly number[]): void {
    this.beats = divisionBeats(REPEAT_DIVS[v[0]] ?? "1/8");
    this.repeats = clamp(Math.round(v[1]), 2, 8);
  }
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    for (let i = 0; i < n; i++) {
      this.cap.write(l[i], r[i]);
      if (this.start < 0) {
        this.start = this.cap.pos - 1;
        this.t = 0;
      }
      if (this.t % Math.max(1, this.len * this.repeats) === 0) {
        // Picks up tempo and parameter changes at each cycle.
        this.len = Math.max(32, Math.round(framesPerBeat(ctx.bpm) * this.beats));
        this.start = this.start + this.t;
        this.t = 0;
      }
      const D = this.len;
      const j = Math.floor(this.t / D);
      const k = this.t % D;
      const sliceStart = this.start;
      const p = j === 0 || j % 2 === 0 ? sliceStart + k : sliceStart + D - 1 - k;
      this.t++;
      this.reader.read(this.cap, p);
      l[i] = this.reader.l;
      r[i] = this.reader.r;
    }
  }
  reset(): void {
    this.cap.reset();
    this.reader.reset();
    this.start = -1;
    this.len = 0;
  }
}

// ---- 15 Delay, 16 Reverb (wet only: the slot feeds them a pressure-scaled send) ----

export class PadDelay implements Unit {
  private dl = new DelayLine(1 << 19);
  private dr = new DelayLine(1 << 19);
  private beats = 0.5;
  private fb = 0.4;
  private mode = 0;
  private d = -1;
  tailFrames(ctx: FxContext): number {
    return Math.min(this.dl.max, framesPerBeat(ctx.bpm) * this.beats) + 256;
  }
  set(v: readonly number[]): void {
    this.beats = divisionBeats(DELAY_DIVS[v[0]] ?? "1/8");
    this.fb = (v[1] / 100) * 0.95;
    this.mode = v[2];
  }
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    const target = Math.min(this.dl.max, framesPerBeat(ctx.bpm) * this.beats);
    if (this.d < 0) this.d = target;
    const k = 1 - Math.exp(-1 / (0.05 * SR));
    for (let i = 0; i < n; i++) {
      this.d += k * (target - this.d);
      const yl = this.dl.read(this.d - 1);
      const yr = this.dr.read(this.d - 1);
      const xl = l[i];
      const xr = r[i];
      if (this.mode === 0) {
        this.dl.write(safeClip(xl + this.fb * yl));
        this.dr.write(safeClip(xr + this.fb * yr));
      } else if (this.mode === 1) {
        this.dl.write(safeClip(xl + this.fb * yr));
        this.dr.write(safeClip(xr + this.fb * yl));
      } else {
        this.dl.write(safeClip((xl + xr) * 0.5 + this.fb * yr));
        this.dr.write(safeClip(this.fb * yl));
      }
      l[i] = yl;
      r[i] = yr;
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
    this.d = -1;
  }
}

export class PadReverb implements Unit {
  private fdn = new Fdn(0.8);
  private pre = 0;
  tailFrames(): number {
    return this.pre + 4096;
  }
  set(v: readonly number[]): void {
    this.pre = (v[0] / 1000) * SR;
    this.fdn.set({
      preDelayMs: v[0],
      rt60: 0.2 * Math.pow(100, v[1] / 100),
      diffusion: v[2] / 100,
      erTail: 0.75,
      lowCutHz: 60,
      dampHz: 7000,
    });
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const f = this.fdn;
    for (let i = 0; i < n; i++) {
      f.process(l[i], r[i]);
      l[i] = f.l;
      r[i] = f.r;
    }
  }
  reset(): void {
    this.fdn.reset();
  }
}
