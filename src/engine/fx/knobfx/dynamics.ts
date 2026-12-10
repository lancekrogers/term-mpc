// Knob FX dynamics: Bus Compressor, Limiter, Pumper, Transient, Noise Gate.
import type { FxContext } from "../../engine.ts";
import { clamp, coef, dbGain, divisionBeats, flush, Follower, framesPerBeat, safeClip, SR } from "../blocks.ts";
import type { Unit } from "../params.ts";
import { PUMP_SPEEDS } from "./specs.ts";

/** 0-100 knob to seconds on an exponential scale. */
function timeOf(v: number, lo: number, hi: number): number {
  return lo * Math.pow(hi / lo, clamp(v, 0, 100) / 100);
}

export class BusCompressor implements Unit {
  private env = new Follower();
  private thr = -18;
  private slope = 0.75;
  private out = 1;
  set(v: readonly number[]): void {
    this.env.set(timeOf(v[0], 0.0001, 0.1), timeOf(v[1], 0.01, 2));
    this.thr = v[2];
    this.slope = 1 - 1 / Math.max(1, v[3]);
    this.out = dbGain(v[4]);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      const e = this.env.process(Math.max(Math.abs(l[i]), Math.abs(r[i])));
      const over = e > 1e-6 ? 20 * Math.log10(e) - this.thr : -1;
      const g = (over > 0 ? Math.pow(10, (-over * this.slope) / 20) : 1) * this.out;
      l[i] = safeClip(l[i] * g);
      r[i] = safeClip(r[i] * g);
    }
  }
  reset(): void {
    this.env.reset();
  }
}

/** Instant-attack peak limiter: the output never passes the ceiling. */
export class Limiter implements Unit {
  private gain = 1;
  private ceil = 1;
  private rel = 1;
  private g = 1;
  set(v: readonly number[]): void {
    this.gain = dbGain(v[0]);
    this.ceil = dbGain(v[1]);
    this.rel = coef(v[2] / 1000);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      const xl = l[i] * this.gain;
      const xr = r[i] * this.gain;
      const p = Math.max(Math.abs(xl), Math.abs(xr));
      const need = p > this.ceil ? this.ceil / p : 1;
      this.g = need < this.g ? need : this.g + this.rel * (1 - this.g);
      l[i] = xl * this.g;
      r[i] = xr * this.g;
    }
  }
  reset(): void {
    this.g = 1;
  }
}

/** Tempo-synced ducking: drop at each division (Attack), stay down (Hold), recover (Release) along Shape. */
export class Pumper implements Unit {
  private beats = 1;
  private curve = 1;
  private depth = 0.7;
  private a = 0.05;
  private h = 0.05;
  private rel = 0.5;
  private free = 0;
  set(v: readonly number[]): void {
    this.beats = divisionBeats(PUMP_SPEEDS[v[0]] ?? "1/4");
    this.curve = Math.pow(2, (v[1] / 100 - 0.5) * 4);
    this.depth = v[2] / 100;
    this.a = 0.01 + 0.24 * (v[3] / 100);
    this.h = 0.5 * (v[4] / 100) * (1 - this.a);
    this.rel = (1 - this.a - this.h) * (0.2 + 0.8 * (v[5] / 100));
  }
  private gainAt(ph: number): number {
    const d = this.depth;
    if (ph < this.a) return 1 - (d * ph) / this.a;
    if (ph < this.a + this.h) return 1 - d;
    const u = (ph - this.a - this.h) / this.rel;
    if (u < 1) return 1 - d + d * Math.pow(u, this.curve);
    return 1;
  }
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    if (this.depth === 0) return;
    const period = framesPerBeat(ctx.bpm) * this.beats;
    const start = ctx.playing ? ((ctx.tick / 960) % this.beats) * (period / this.beats) : this.free;
    for (let i = 0; i < n; i++) {
      const ph = ((start + i) % period) / period;
      const g = this.gainAt(ph);
      l[i] *= g;
      r[i] *= g;
    }
    this.free = (start + n) % period;
  }
  reset(): void {
    this.free = 0;
  }
}

/** Boosts or cuts attacks and sustain from the gap between a fast and a slow envelope. */
export class Transient implements Unit {
  private fast = new Follower();
  private slow = new Follower();
  private attack = 0;
  private sustain = 0;
  constructor() {
    this.fast.set(0.0005, 0.03);
  }
  set(v: readonly number[]): void {
    this.attack = v[0] / 100;
    this.sustain = v[2] / 100;
    this.slow.set(0.005 + (v[1] / 100) * 0.06, 0.2);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (this.attack === 0 && this.sustain === 0) return;
    for (let i = 0; i < n; i++) {
      const x = Math.max(Math.abs(l[i]), Math.abs(r[i]));
      const f = this.fast.process(x);
      const s = this.slow.process(x);
      const diff = 20 * Math.log10((f + 1e-9) / (s + 1e-9));
      const db = clamp(diff > 0 ? this.attack * diff * 2 : this.sustain * -diff * 2, -24, 12);
      const g = Math.pow(10, db / 20);
      l[i] = safeClip(l[i] * g);
      r[i] = safeClip(r[i] * g);
    }
  }
  reset(): void {
    this.fast.reset();
    this.slow.reset();
  }
}

export class NoiseGate implements Unit {
  private env = new Follower();
  private thr = 0;
  private floor = 0;
  private att = 1;
  private rel = 1;
  private holdFrames = 0;
  private held = 0;
  private g = 1;
  constructor() {
    this.env.set(0.0001, 0.01);
  }
  set(v: readonly number[]): void {
    this.thr = dbGain(v[0]);
    this.floor = dbGain(v[1]);
    this.att = coef(v[3] / 1000);
    this.holdFrames = Math.round((v[4] / 1000) * SR);
    this.rel = coef(v[5] / 1000);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (this.floor === 1) return;
    for (let i = 0; i < n; i++) {
      const e = this.env.process(Math.max(Math.abs(l[i]), Math.abs(r[i])));
      let open = e >= this.thr;
      if (open) this.held = this.holdFrames;
      else if (this.held > 0) {
        this.held--;
        open = true;
      }
      const target = open ? 1 : this.floor;
      this.g = flush(this.g + (target > this.g ? this.att : this.rel) * (target - this.g));
      l[i] *= this.g;
      r[i] *= this.g;
    }
  }
  reset(): void {
    this.env.reset();
    this.g = 1;
    this.held = 0;
  }
}
