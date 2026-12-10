// Knob FX filters and drives: HP/LP/BP Filter, Amp Sim, Tube Drive, Soft Clipper.
import { Svf } from "../../dsp.ts";
import { Biquad, type BiquadKind, clamp, coef, dbGain, safeClip, tanhish } from "../blocks.ts";
import type { Unit } from "../params.ts";

export class Filter implements Unit {
  private svf = new Svf();
  private readonly kind: "lp" | "hp" | "bp";
  constructor(kind: "lp" | "hp" | "bp") {
    this.kind = kind;
    this.svf.mode = kind === "lp" ? 0 : kind === "bp" ? 1 : 2;
  }
  set(v: readonly number[]): void {
    const q = this.kind === "bp" ? v[1] : 0.707 + (clamp(v[1], 0, 100) / 100) * 11.3;
    this.svf.set(v[0], q);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      l[i] = safeClip(this.svf.left(l[i]));
      r[i] = safeClip(this.svf.right(r[i]));
    }
  }
  reset(): void {
    this.svf.reset();
  }
}

type Band = [BiquadKind, number, number, number];
/** Speaker/cabinet colouring per model: [kind, Hz, Q, dB]. */
const CAB_EQ: Band[][] = [
  [],
  [["hp", 90, 0.7, 0], ["peak", 1800, 1.2, 4], ["lp", 5200, 0.8, 0]],
  [["hp", 180, 0.7, 0], ["peak", 1200, 1.5, 5], ["lp", 3800, 0.9, 0]],
  [["hp", 100, 0.7, 0], ["peak", 2200, 1.1, 3], ["lp", 5000, 0.8, 0]],
  [["hp", 110, 0.7, 0], ["peak", 2600, 1.0, 3], ["lp", 5800, 0.8, 0]],
  [["hp", 80, 0.7, 0], ["peak", 1500, 1.0, 3], ["lp", 5500, 0.8, 0]],
  [["hp", 75, 0.7, 0], ["peak", 900, 0.9, 2], ["lp", 6000, 0.8, 0]],
  [["hp", 70, 0.7, 0], ["peak", 120, 1.0, 3], ["lp", 4800, 0.8, 0]],
  [["hp", 40, 0.7, 0], ["peak", 90, 1.0, 4], ["lp", 3000, 0.8, 0]],
  [["hp", 45, 0.7, 0], ["peak", 250, 1.0, 3], ["lp", 4200, 0.8, 0]],
  [["hp", 400, 0.8, 0], ["peak", 1600, 1.4, 6], ["lp", 3200, 1.0, 0]],
];

export class AmpSim implements Unit {
  private cab = [new Biquad(), new Biquad(), new Biquad()];
  private cabBands = 0;
  private bass = new Biquad();
  private mid = new Biquad();
  private treble = new Biquad();
  private pre = 1;
  private soft = 0.5;
  set(v: readonly number[]): void {
    const eq = CAB_EQ[clamp(Math.round(v[0]), 0, CAB_EQ.length - 1)];
    this.cabBands = eq.length;
    eq.forEach(([kind, hz, q, db], i) => this.cab[i].set(kind, hz, q, db));
    this.pre = dbGain(v[1] * 4);
    this.soft = v[2] / 100;
    this.bass.set("lowshelf", 120, 0.707, v[3]);
    this.mid.set("peak", 800, 0.8, v[4]);
    this.treble.set("highshelf", 3200, 0.707, v[5]);
  }
  private clip(x: number): number {
    const hard = x > 1 ? 1 : x < -1 ? -1 : x;
    return hard + this.soft * (tanhish(x) - hard);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      let yl = this.clip(l[i] * this.pre);
      let yr = this.clip(r[i] * this.pre);
      yl = this.treble.left(this.mid.left(this.bass.left(yl)));
      yr = this.treble.right(this.mid.right(this.bass.right(yr)));
      for (let k = 0; k < this.cabBands; k++) {
        yl = this.cab[k].left(yl);
        yr = this.cab[k].right(yr);
      }
      l[i] = safeClip(yl * 0.5);
      r[i] = safeClip(yr * 0.5);
    }
  }
  reset(): void {
    for (const b of this.cab) b.reset();
    this.bass.reset();
    this.mid.reset();
    this.treble.reset();
  }
}

/** Asymmetric tube curve: Headroom sets where clipping starts, Saturation adds even harmonics. */
export class TubeDrive implements Unit {
  private pre = 1;
  private post = 1;
  private bias = 0;
  private tone = new Biquad();
  constructor() {
    this.tone.set("lp", 9000, 0.707);
  }
  set(v: readonly number[]): void {
    const room = dbGain(v[1]);
    this.pre = (1 + (v[0] / 100) * 29) / room;
    this.post = room / (1 + (v[0] / 100) * 4);
    this.bias = (v[2] / 100) * 0.4;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const b = this.bias;
    const tb = tanhish(b);
    for (let i = 0; i < n; i++) {
      l[i] = safeClip(this.tone.left((tanhish(l[i] * this.pre + b) - tb) * this.post));
      r[i] = safeClip(this.tone.right((tanhish(r[i] * this.pre + b) - tb) * this.post));
    }
  }
  reset(): void {
    this.tone.reset();
  }
}

export class SoftClipper implements Unit {
  private drive = 1;
  private shape = 0;
  private truePeak = false;
  private rel = 1;
  private post = 1;
  private g = 1;
  private pl = 0;
  private pr = 0;
  set(v: readonly number[]): void {
    this.drive = v[0] / 100;
    this.shape = Math.round(v[1]);
    this.truePeak = v[3] >= 1;
    this.rel = coef(v[4] / 1000);
    this.post = dbGain(v[5]);
  }
  private clip(x: number): number {
    const u = x * this.drive;
    if (this.shape === 0) return tanhish(u);
    if (this.shape === 1) return u > Math.PI / 2 ? 1 : u < -Math.PI / 2 ? -1 : Math.sin(u);
    return u > 2 ? 1 : u < -2 ? -1 : u - (u * Math.abs(u)) / 4;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      let yl = this.clip(l[i]);
      let yr = this.clip(r[i]);
      if (this.truePeak) {
        // Inter-sample peak estimate from the midpoint to the previous sample.
        const p = Math.max(Math.abs(yl), Math.abs(yr), Math.abs((yl + this.pl) * 0.5), Math.abs((yr + this.pr) * 0.5));
        this.pl = yl;
        this.pr = yr;
        const need = p > 0.98 ? 0.98 / p : 1;
        this.g = need < this.g ? need : this.g + this.rel * (1 - this.g);
        yl *= this.g;
        yr *= this.g;
      }
      l[i] = yl * this.post;
      r[i] = yr * this.post;
    }
  }
  reset(): void {
    this.g = 1;
    this.pl = this.pr = 0;
  }
}
