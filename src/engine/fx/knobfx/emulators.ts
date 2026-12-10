// Knob FX emulators: combinations of rate/bit reduction, filtering,
// saturation, wow/flutter and noise.
import { Biquad, clamp, DelayLine, flush, Lfo, OnePole, Rng, SR, tanhish } from "../blocks.ts";
import type { Unit } from "../params.ts";

/** [sample rate, bits, output low-pass Hz, low-pass Q, drive] per machine. */
const MACHINES: [number, number, number, number, number][] = [
  [44100, 16, 16000, 0.707, 1.1],
  [40000, 12, 14000, 0.707, 1.3],
  [26040, 12, 20000, 0.707, 1.0],
  [26040, 12, 9500, 3.5, 1.2],
];

export class Vintage implements Unit {
  private rate = 1;
  private q = 32768;
  private drive = 1;
  private hasLp = true;
  private lp = new Biquad();
  private phase = 1;
  private hl = 0;
  private hr = 0;
  set(v: readonly number[]): void {
    const [sr, bits, lpHz, q, drive] = MACHINES[clamp(Math.round(v[0]), 0, 3)];
    this.rate = sr / SR;
    this.q = Math.pow(2, bits - 1);
    this.drive = drive;
    this.hasLp = lpHz < 19000;
    this.lp.set("lp", lpHz, q);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      this.phase += this.rate;
      if (this.phase >= 1) {
        this.phase -= 1;
        this.hl = Math.round(tanhish(l[i] * this.drive) * this.q) / this.q;
        this.hr = Math.round(tanhish(r[i] * this.drive) * this.q) / this.q;
      }
      l[i] = this.hasLp ? this.lp.left(this.hl) : this.hl;
      r[i] = this.hasLp ? this.lp.right(this.hr) : this.hr;
    }
  }
  reset(): void {
    this.lp.reset();
    this.phase = 1;
    this.hl = this.hr = 0;
  }
}

export class Vinyl implements Unit {
  private dl = new DelayLine(1024);
  private dr = new DelayLine(1024);
  private wow = new Lfo();
  private hp = new Biquad();
  private lp = new Biquad();
  private rng = new Rng(4242);
  private hissLp = new OnePole();
  private crackle = 0;
  private rate = 0;
  private wowDepth = 0;
  private level = 0;
  constructor() {
    this.hp.set("hp", 30, 0.707);
    this.hissLp.setHz(5000);
  }
  set(v: readonly number[]): void {
    this.lp.set("lp", 3000 * Math.pow(6, v[0] / 100), 0.707);
    this.rate = (v[1] / 100) * 40;
    this.level = v[1] / 100;
    this.wowDepth = (v[2] / 100) * 0.0015 * SR;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const p = this.rate / SR;
    for (let i = 0; i < n; i++) {
      const d = 2 + this.wowDepth * (1 + this.wow.sine(0.55));
      this.dl.write(l[i]);
      this.dr.write(r[i]);
      let yl = this.dl.read(d);
      let yr = this.dr.read(d);
      if (this.crackle !== 0) this.crackle = flush(this.crackle * -0.55);
      else if ((this.rng.next() + 1) * 0.5 < p) this.crackle = 0.25 * this.level * this.rng.next();
      const hiss = this.hissLp.lp(this.rng.next()) * 0.004 * this.level;
      yl += this.crackle + hiss;
      yr += this.crackle * 0.8 + hiss;
      l[i] = this.lp.left(this.hp.left(yl));
      r[i] = this.lp.right(this.hp.right(yr));
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
    this.hp.reset();
    this.lp.reset();
    this.hissLp.reset();
    this.crackle = 0;
  }
}

/** Cassette: wow, slow random pitch drift, hiss, head-bump EQ and soft saturation. */
export class Tape implements Unit {
  private dl = new DelayLine(2048);
  private dr = new DelayLine(2048);
  private wow = new Lfo();
  private flutter = new Lfo();
  private rng = new Rng(99);
  private drift = 0;
  private driftTarget = 0;
  private driftCount = 0;
  private hissLp = new OnePole();
  private bump = new Biquad();
  private lp = new Biquad();
  private wowDepth = 0;
  private hiss = 0;
  private driftDepth = 0;
  constructor() {
    this.hissLp.setHz(7000);
    this.bump.set("peak", 90, 1, 2.5);
    this.lp.set("lp", 12000, 0.707);
  }
  set(v: readonly number[]): void {
    this.wowDepth = (v[0] / 100) * 0.002 * SR;
    this.hiss = Math.pow(10, (-75 + (v[1] / 100) * 35) / 20);
    this.driftDepth = (v[2] / 100) * 0.003 * SR;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      if (--this.driftCount <= 0) {
        this.driftCount = Math.round(SR * 0.25);
        this.driftTarget = 0.5 + 0.5 * this.rng.next();
      }
      this.drift += 0.00002 * (this.driftTarget - this.drift);
      const d = 2 + this.wowDepth * (1 + this.wow.sine(0.7)) + this.wowDepth * 0.1 * (1 + this.flutter.sine(8)) + this.driftDepth * this.drift;
      this.dl.write(l[i]);
      this.dr.write(r[i]);
      const h = this.hissLp.lp(this.rng.next()) * this.hiss;
      const yl = tanhish(this.dl.read(d) * 1.15) / 1.15 + h;
      const yr = tanhish(this.dr.read(d) * 1.15) / 1.15 + h;
      l[i] = this.lp.left(this.bump.left(yl));
      r[i] = this.lp.right(this.bump.right(yr));
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
    this.hissLp.reset();
    this.bump.reset();
    this.lp.reset();
    this.drift = 0;
    this.driftCount = 0;
  }
}
