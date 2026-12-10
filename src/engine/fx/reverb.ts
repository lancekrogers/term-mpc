// Reverbs: one 8-line feedback delay network with size presets (room and
// hall reverbs, the Pad FX reverb) and a dispersive spring model.
import { Allpass1, allpassCoef, clamp, DelayLine, Diffuser, flush, OnePole, safeClip, SR } from "./blocks.ts";

const LINES = [1123, 1291, 1447, 1621, 1789, 1951, 2137, 2311];
const DIFF = [142, 107, 379, 277];
const ER_TAPS = [
  [190, 0.84],
  [347, 0.66],
  [601, 0.55],
  [887, 0.42],
  [1171, 0.33],
  [1499, 0.25],
] as const;
const MAX_SIZE = 1.4;
const MAX_PRE = Math.ceil(0.25 * SR) + 8;

export interface ReverbSettings {
  /** Seconds to decay 60 dB; Infinity freezes the tail. */
  rt60: number;
  preDelayMs: number;
  /** 0..1: input diffusion strength. */
  diffusion: number;
  /** 0 = early reflections only, 1 = tail only. */
  erTail: number;
  lowCutHz: number;
  dampHz: number;
}

export class Fdn {
  private lines: DelayLine[];
  private len: number[];
  private gain = new Float64Array(8);
  private damp: OnePole[] = LINES.map(() => new OnePole());
  private outs = new Float64Array(8);
  private fb = new Float64Array(8);
  private preL = new DelayLine(MAX_PRE);
  private preR = new DelayLine(MAX_PRE);
  private cutL = new OnePole();
  private cutR = new OnePole();
  private difL: Diffuser[];
  private difR: Diffuser[];
  private er = new DelayLine(1600);
  private pre = 0;
  private erMix = 0.5;
  private freeze = false;
  private dampOn = true;
  l = 0;
  r = 0;

  constructor(size: number) {
    const s = clamp(size, 0.1, MAX_SIZE);
    this.len = LINES.map((n) => Math.round(n * s));
    this.lines = this.len.map((n) => new DelayLine(n + 4));
    this.difL = DIFF.map((n) => new Diffuser(Math.round(n * Math.max(0.5, s))));
    this.difR = DIFF.map((n) => new Diffuser(Math.round(n * Math.max(0.5, s) * 1.07)));
  }

  set(p: ReverbSettings): void {
    this.freeze = !Number.isFinite(p.rt60);
    const rt = Math.max(0.05, p.rt60);
    for (let i = 0; i < 8; i++) this.gain[i] = this.freeze ? 1 : Math.pow(10, (-3 * this.len[i]) / (rt * SR));
    this.pre = clamp((p.preDelayMs / 1000) * SR, 0, MAX_PRE - 4);
    const g = 0.15 + 0.6 * clamp(p.diffusion, 0, 1);
    for (const d of this.difL) d.g = g;
    for (const d of this.difR) d.g = g;
    this.erMix = clamp(p.erTail, 0, 1);
    this.cutL.setHz(p.lowCutHz);
    this.cutR.setHz(p.lowCutHz);
    this.dampOn = !this.freeze && p.dampHz < 19000;
    for (const d of this.damp) d.setHz(p.dampHz);
  }

  /** One stereo frame; the wet result is left in `l`/`r`. */
  process(inL: number, inR: number): void {
    this.preL.write(inL);
    this.preR.write(inR);
    let a = this.cutL.hp(this.preL.read(this.pre));
    let b = this.cutR.hp(this.preR.read(this.pre));
    this.er.write((a + b) * 0.5);
    let erL = 0;
    let erR = 0;
    for (let k = 0; k < ER_TAPS.length; k++) {
      const v = this.er.read(ER_TAPS[k][0]) * ER_TAPS[k][1];
      if (k & 1) erR += v;
      else erL += v;
    }
    for (const d of this.difL) a = d.process(a);
    for (const d of this.difR) b = d.process(b);
    if (this.freeze) a = b = 0;

    const o = this.outs;
    for (let i = 0; i < 8; i++) {
      const v = this.lines[i].read(this.len[i] - 1) * this.gain[i];
      o[i] = this.dampOn ? this.damp[i].lp(v) : v;
    }
    // 8-point Hadamard (orthogonal, scaled), so the loop gain is the line gain.
    const s0 = o[0] + o[1], d0 = o[0] - o[1], s1 = o[2] + o[3], d1 = o[2] - o[3];
    const s2 = o[4] + o[5], d2 = o[4] - o[5], s3 = o[6] + o[7], d3 = o[6] - o[7];
    const t0 = s0 + s1, t1 = d0 + d1, t2 = s0 - s1, t3 = d0 - d1;
    const t4 = s2 + s3, t5 = d2 + d3, t6 = s2 - s3, t7 = d2 - d3;
    const k = 0.35355339059327373;
    const fb = this.fb;
    fb[0] = t0 + t4;
    fb[1] = t1 + t5;
    fb[2] = t2 + t6;
    fb[3] = t3 + t7;
    fb[4] = t0 - t4;
    fb[5] = t1 - t5;
    fb[6] = t2 - t6;
    fb[7] = t3 - t7;
    for (let i = 0; i < 8; i++) {
      const inj = i & 1 ? b : a;
      this.lines[i].write(flush(safeClip(fb[i] * k + inj * 0.5)));
    }
    const tailL = (o[0] + o[2] + o[4] + o[6]) * 0.25;
    const tailR = (o[1] + o[3] + o[5] + o[7]) * 0.25;
    const m = this.erMix;
    this.l = erL * 0.4 * (1 - m) + tailL * m;
    this.r = erR * 0.4 * (1 - m) + tailR * m;
  }

  reset(): void {
    for (const d of this.lines) d.reset();
    for (const d of this.damp) d.reset();
    for (const d of this.difL) d.reset();
    for (const d of this.difR) d.reset();
    this.preL.reset();
    this.preR.reset();
    this.er.reset();
    this.cutL.reset();
    this.cutR.reset();
  }
}

const SPRING_STAGES = 12;

/** Spring tank: a chain of allpasses (the dispersion "chirp") inside a feedback delay, per channel. */
export class Spring {
  private apL: Allpass1[] = Array.from({ length: SPRING_STAGES }, () => new Allpass1());
  private apR: Allpass1[] = Array.from({ length: SPRING_STAGES }, () => new Allpass1());
  private dL = new DelayLine(4096);
  private dR = new DelayLine(4096);
  private preL = new DelayLine(MAX_PRE);
  private preR = new DelayLine(MAX_PRE);
  private cutL = new OnePole();
  private cutR = new OnePole();
  private toneL = new OnePole();
  private toneR = new OnePole();
  private difL = new Diffuser(311);
  private difR = new Diffuser(277);
  private lenL = Math.round(0.0331 * SR);
  private lenR = Math.round(0.0373 * SR);
  private gL = 0.5;
  private gR = 0.5;
  private ap = allpassCoef(1200);
  private pre = 0;
  private width = 1;
  private fbL = 0;
  private fbR = 0;
  l = 0;
  r = 0;

  set(timeSec: number, preDelayMs: number, width: number, diffusion: number, lowCutHz: number): void {
    const t = Math.max(0.1, timeSec);
    this.gL = Math.pow(10, (-3 * this.lenL) / (t * SR));
    this.gR = Math.pow(10, (-3 * this.lenR) / (t * SR));
    this.pre = clamp((preDelayMs / 1000) * SR, 0, MAX_PRE - 4);
    this.width = clamp(width, 0, 1);
    this.difL.g = this.difR.g = 0.1 + 0.6 * clamp(diffusion, 0, 1);
    this.cutL.setHz(lowCutHz);
    this.cutR.setHz(lowCutHz);
    this.toneL.setHz(4500);
    this.toneR.setHz(4500);
  }

  process(inL: number, inR: number): void {
    this.preL.write(inL);
    this.preR.write(inR);
    const mono = (this.preL.read(this.pre) + this.preR.read(this.pre)) * 0.5;
    let a = this.cutL.hp(mono) + this.fbL;
    let b = this.cutR.hp(mono) + this.fbR;
    for (let i = 0; i < SPRING_STAGES; i++) {
      a = this.apL[i].process(a, this.ap);
      b = this.apR[i].process(b, this.ap);
    }
    a = this.difL.process(this.toneL.lp(a));
    b = this.difR.process(this.toneR.lp(b));
    this.dL.write(flush(safeClip(a)));
    this.dR.write(flush(safeClip(b)));
    const yl = this.dL.read(this.lenL - 1);
    const yr = this.dR.read(this.lenR - 1);
    this.fbL = yl * this.gL;
    this.fbR = yr * this.gR;
    const mid = (yl + yr) * 0.5;
    this.l = (mid + (yl - mid) * this.width) * 0.6;
    this.r = (mid + (yr - mid) * this.width) * 0.6;
  }

  reset(): void {
    for (const a of this.apL) a.reset();
    for (const a of this.apR) a.reset();
    this.dL.reset();
    this.dR.reset();
    this.preL.reset();
    this.preR.reset();
    this.cutL.reset();
    this.cutR.reset();
    this.toneL.reset();
    this.toneR.reset();
    this.difL.reset();
    this.difR.reset();
    this.fbL = this.fbR = 0;
  }
}
