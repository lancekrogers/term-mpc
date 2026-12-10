// Knob FX modulation: Ensemble, Multi-Chorus, Phaser, Flanger, Auto-Wah, Auto-Pan.
// All render wet only (each has a Mix the slot applies).
import { Svf } from "../../dsp.ts";
import { Allpass1, allpassCoef, clamp, DelayLine, Follower, Lfo, safeClip, SR } from "../blocks.ts";
import type { Unit } from "../params.ts";

const MS = SR / 1000;

/** Three detuned voices; Shimmer adds a fast second LFO, Width spreads the voices. */
export class Ensemble implements Unit {
  private dl = new DelayLine(4096);
  private dr = new DelayLine(4096);
  private lfo = [new Lfo(), new Lfo(), new Lfo()];
  private fast = [new Lfo(), new Lfo(), new Lfo()];
  private rate = 0.8;
  private depth = 4;
  private base = 8;
  private shimmer = 0.3;
  private width = 0.8;
  private pan = [0, 0, 0];
  constructor() {
    this.lfo.forEach((o, k) => (o.phase = k / 3));
    this.fast.forEach((o, k) => (o.phase = k / 3 + 0.1));
  }
  set(v: readonly number[]): void {
    this.rate = v[0];
    this.depth = v[1] * MS;
    this.base = v[3] * MS;
    this.shimmer = v[4] / 100;
    this.width = v[5] / 100;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const pan = this.pan;
    pan[0] = -this.width;
    pan[2] = this.width;
    for (let i = 0; i < n; i++) {
      this.dl.write(l[i]);
      this.dr.write(r[i]);
      let yl = 0;
      let yr = 0;
      for (let k = 0; k < 3; k++) {
        const s = this.lfo[k].sine(this.rate);
        const f = this.fast[k].sine(this.rate * 7.3);
        const d = this.base + this.depth * (0.5 + 0.5 * s) + this.shimmer * 0.4 * MS * (0.5 + 0.5 * f);
        const p = pan[k];
        yl += this.dl.read(d) * (1 - p);
        yr += this.dr.read(d) * (1 + p);
      }
      l[i] = yl / 3;
      r[i] = yr / 3;
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
  }
}

const VOICES = [3, 4, 6];

export class MultiChorus implements Unit {
  private dl = new DelayLine(4096);
  private dr = new DelayLine(4096);
  private lfo = Array.from({ length: 6 }, () => new Lfo());
  private voices = 4;
  private rate = 0.6;
  private depth = 3;
  private base = 10;
  set(v: readonly number[]): void {
    this.rate = v[0];
    this.depth = v[1] * MS;
    this.voices = VOICES[v[3]] ?? 4;
    this.base = v[4] * MS;
    this.lfo.forEach((o, k) => (o.phase = k / this.voices));
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const N = this.voices;
    const nl = 1 / Math.ceil(N / 2);
    const nr = 1 / Math.floor(N / 2);
    for (let i = 0; i < n; i++) {
      this.dl.write(l[i]);
      this.dr.write(r[i]);
      let yl = 0;
      let yr = 0;
      for (let k = 0; k < N; k++) {
        const s = this.lfo[k].sine(this.rate * (1 + k * 0.07));
        const d = this.base + this.depth * (0.5 + 0.5 * s) + k * 0.3 * MS;
        if (k & 1) yr += this.dr.read(d);
        else yl += this.dl.read(d);
      }
      l[i] = yl * nl;
      r[i] = yr * nr;
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
  }
}

/** [stages, centre Hz, sweep octaves, built-in feedback] per model. */
const PHASERS: [number, number, number, number][] = [
  [4, 700, 2.5, 0],
  [4, 900, 3, 0.25],
  [4, 1000, 3.5, 0],
  [8, 600, 4, 0.4],
];

export class Phaser implements Unit {
  private al = Array.from({ length: 8 }, () => new Allpass1());
  private ar = Array.from({ length: 8 }, () => new Allpass1());
  private lfo = new Lfo();
  private rate = 0.5;
  private depth = 0.7;
  private model = PHASERS[0];
  private fb = 0;
  private lastL = 0;
  private lastR = 0;
  set(v: readonly number[]): void {
    this.rate = v[0];
    this.depth = v[1] / 100;
    this.model = PHASERS[v[3]] ?? PHASERS[0];
    this.fb = Math.min(0.9, this.model[3] + (v[4] / 100) * 0.8);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const [stages, centre, oct] = this.model;
    let a = 0;
    let b = 0;
    for (let i = 0; i < n; i++) {
      const s = this.lfo.sine(this.rate);
      if ((i & 15) === 0) {
        a = allpassCoef(centre * Math.pow(2, this.depth * oct * 0.5 * s));
        b = allpassCoef(centre * Math.pow(2, this.depth * oct * 0.5 * -s));
      }
      let xl = l[i] + this.fb * this.lastL;
      let xr = r[i] + this.fb * this.lastR;
      for (let k = 0; k < stages; k++) {
        xl = this.al[k].process(xl, a);
        xr = this.ar[k].process(xr, b);
      }
      this.lastL = safeClip(xl);
      this.lastR = safeClip(xr);
      l[i] = this.lastL;
      r[i] = this.lastR;
    }
  }
  reset(): void {
    for (const x of this.al) x.reset();
    for (const x of this.ar) x.reset();
    this.lfo.reset();
    this.lastL = this.lastR = 0;
  }
}

export class Flanger implements Unit {
  private dl = new DelayLine(1024);
  private dr = new DelayLine(1024);
  private lfo = new Lfo();
  private rate = 0.25;
  private depth = 0.6;
  private fb = 0.5;
  set(v: readonly number[]): void {
    this.rate = v[0];
    this.depth = v[1] / 100;
    this.fb = (v[3] / 100) * 0.9;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      const ph = this.lfo.phase;
      const s = this.lfo.sine(this.rate);
      const c = Math.sin(2 * Math.PI * (ph + 0.25));
      const yl = this.dl.read(0.3 * MS + this.depth * 6 * MS * (0.5 + 0.5 * s));
      const yr = this.dr.read(0.3 * MS + this.depth * 6 * MS * (0.5 + 0.5 * c));
      this.dl.write(safeClip(l[i] + this.fb * yl));
      this.dr.write(safeClip(r[i] + this.fb * yr));
      // The wet path carries the input too, so a 50% mix gives the classic comb.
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

export class AutoWah implements Unit {
  private env = new Follower();
  private svf = new Svf();
  private sens = 0.6;
  private q = 3;
  private centre = 500;
  set(v: readonly number[]): void {
    this.sens = v[0] / 100;
    this.q = 0.707 + (v[1] / 100) * 9;
    this.centre = 200 * Math.pow(10, v[3] / 100);
    this.env.set(0.001 * Math.pow(100, v[4] / 100), 0.01 * Math.pow(100, v[5] / 100));
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      const e = this.env.process(Math.max(Math.abs(l[i]), Math.abs(r[i])));
      if ((i & 7) === 0) this.svf.set(clamp(this.centre * Math.pow(2, this.sens * 5 * Math.min(1, e * 3)), 40, 18000), this.q);
      l[i] = safeClip(this.svf.left(l[i]));
      r[i] = safeClip(this.svf.right(r[i]));
    }
  }
  reset(): void {
    this.env.reset();
    this.svf.reset();
  }
}

export class AutoPan implements Unit {
  private lfo = new Lfo();
  private hz = 0;
  set(v: readonly number[]): void {
    this.hz = v[0] === 0 ? 0 : 0.05 * Math.pow(200, v[0] / 100);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      const s = this.lfo.sine(this.hz);
      const a = ((1 + s) * Math.PI) / 4;
      l[i] *= Math.cos(a) * Math.SQRT2;
      r[i] *= Math.sin(a) * Math.SQRT2;
    }
  }
  reset(): void {
    this.lfo.reset();
  }
}
