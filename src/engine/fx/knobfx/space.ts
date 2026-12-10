// Knob FX delays and reverbs. Units with a Mix parameter render wet only;
// the Knob FX slot blends dry and wet.
import type { FxContext } from "../../engine.ts";
import { clamp, DelayLine, Diffuser, divisionBeats, framesPerBeat, Lfo, OnePole, safeClip, SR, tanhish } from "../blocks.ts";
import type { Unit } from "../params.ts";
import { Fdn, Spring } from "../reverb.ts";
import { DELAY_SYNC, DIFF_SYNC, TAPE_TIMES } from "./specs.ts";

const LONG = 1 << 20;

function slew(seconds: number): number {
  return 1 - Math.exp(-1 / (Math.max(0.001, seconds) * SR));
}

/** Delay and Diff Delay: free or synced time, damped feedback, stereo width; Diff Delay adds allpass diffusion in the loop. */
export class Echo implements Unit {
  private dl = new DelayLine(LONG);
  private dr = new DelayLine(LONG);
  private dampL = new OnePole();
  private dampR = new OnePole();
  private difL: Diffuser[] = [];
  private difR: Diffuser[] = [];
  private syncList: readonly string[];
  private time = 250;
  private sync = false;
  private fb = 0.35;
  private width = 1;
  private d = -1;
  private readonly diffuse: boolean;
  constructor(diffuse: boolean) {
    this.diffuse = diffuse;
    this.syncList = diffuse ? DIFF_SYNC : DELAY_SYNC;
    if (diffuse) {
      this.difL = [113, 337, 541].map((n) => new Diffuser(n));
      this.difR = [127, 353, 563].map((n) => new Diffuser(n));
    }
  }
  set(v: readonly number[]): void {
    this.sync = v[3] >= 1;
    this.time = v[0];
    this.fb = (v[1] / 100) * 0.95;
    if (this.diffuse) {
      const g = (v[4] / 100) * 0.7;
      for (const d of this.difL) d.g = g;
      for (const d of this.difR) d.g = g;
      const hz = 20000 * Math.pow(2, -(v[5] / 100) * 5);
      this.dampL.setHz(hz);
      this.dampR.setHz(hz);
      this.width = 1;
    } else {
      this.dampL.setHz(v[4]);
      this.dampR.setHz(v[4]);
      this.width = v[5] / 100;
    }
  }
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    const frames = this.sync ? framesPerBeat(ctx.bpm) * divisionBeats(this.syncList[this.time] ?? "1/8") : (this.time / 1000) * SR;
    const target = clamp(frames, 1, this.dl.max);
    if (this.d < 0) this.d = target;
    const k = slew(0.05);
    for (let i = 0; i < n; i++) {
      this.d += k * (target - this.d);
      let yl = this.dl.read(this.d - 1);
      let yr = this.dr.read(this.d - 1);
      let fl = this.dampL.lp(yl);
      let fr = this.dampR.lp(yr);
      if (this.diffuse) {
        for (const d of this.difL) fl = d.process(fl);
        for (const d of this.difR) fr = d.process(fr);
      }
      this.dl.write(safeClip(l[i] + this.fb * fl));
      this.dr.write(safeClip(r[i] + this.fb * fr));
      const mid = (yl + yr) * 0.5;
      yl = mid + (yl - mid) * this.width;
      yr = mid + (yr - mid) * this.width;
      l[i] = yl;
      r[i] = yr;
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
    this.dampL.reset();
    this.dampR.reset();
    for (const d of this.difL) d.reset();
    for (const d of this.difR) d.reset();
    this.d = -1;
  }
}

/** Tape loop: synced heads, saturating and darkening feedback, wow/flutter, time glides at the Ramp rate. */
export class TapeDelay implements Unit {
  private dl = new DelayLine(LONG);
  private dr = new DelayLine(LONG);
  private toneL = new OnePole();
  private toneR = new OnePole();
  private wow = new Lfo();
  private flutter = new Lfo();
  private beats = 0.5;
  private fb = 0.4;
  private wf = 0.2;
  private ramp = 0.3;
  private spread = 0.3;
  private d = -1;
  constructor() {
    this.toneL.setHz(4500);
    this.toneR.setHz(4500);
  }
  set(v: readonly number[]): void {
    this.beats = divisionBeats(TAPE_TIMES[v[0]] ?? "1/8");
    this.fb = (v[1] / 100) * 0.95;
    this.wf = v[3] / 100;
    this.ramp = v[4] / 100;
    this.spread = v[5] / 100;
  }
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void {
    const target = clamp(framesPerBeat(ctx.bpm) * this.beats, 1, this.dl.max / 1.3);
    if (this.d < 0) this.d = target;
    const k = slew(0.005 + this.ramp * 2);
    for (let i = 0; i < n; i++) {
      this.d += k * (target - this.d);
      const mod = SR * this.wf * (0.002 * this.wow.sine(0.45) + 0.0003 * this.flutter.sine(6.3));
      const dl = clamp(this.d + mod, 1, this.dl.max);
      const dr = clamp(this.d * (1 + this.spread * 0.25) + mod, 1, this.dr.max);
      const yl = this.dl.read(dl - 1);
      const yr = this.dr.read(dr - 1);
      this.dl.write(safeClip(l[i] + this.fb * tanhish(this.toneL.lp(yl) * 1.2) / 1.2));
      this.dr.write(safeClip(r[i] + this.fb * tanhish(this.toneR.lp(yr) * 1.2) / 1.2));
      l[i] = yl;
      r[i] = yr;
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
    this.toneL.reset();
    this.toneR.reset();
    this.wow.reset();
    this.flutter.reset();
    this.d = -1;
  }
}

export class SampleDelay implements Unit {
  private dl = new DelayLine(Math.ceil(0.26 * SR));
  private dr = new DelayLine(Math.ceil(0.26 * SR));
  private left = 0;
  private right = 0;
  set(v: readonly number[]): void {
    this.left = (v[0] / 1000) * SR;
    this.right = (v[1] / 1000) * SR;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    for (let i = 0; i < n; i++) {
      this.dl.write(l[i]);
      this.dr.write(r[i]);
      l[i] = this.dl.read(this.left);
      r[i] = this.dr.read(this.right);
    }
  }
  reset(): void {
    this.dl.reset();
    this.dr.reset();
  }
}

export class Room implements Unit {
  private fdn: Fdn;
  constructor(size: number) {
    this.fdn = new Fdn(size);
  }
  set(v: readonly number[]): void {
    this.fdn.set({ preDelayMs: v[0], rt60: v[1], erTail: v[3] / 100, diffusion: v[4] / 100, lowCutHz: v[5], dampHz: 9000 });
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

export class SpringReverb implements Unit {
  private s = new Spring();
  set(v: readonly number[]): void {
    this.s.set(v[1], v[0], v[3] / 100, v[4] / 100, v[5]);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const s = this.s;
    for (let i = 0; i < n; i++) {
      s.process(l[i], r[i]);
      l[i] = s.l;
      r[i] = s.r;
    }
  }
  reset(): void {
    this.s.reset();
  }
}
