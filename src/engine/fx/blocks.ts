// Effect building blocks. All state is preallocated; nothing here allocates
// inside a process loop.
import { SR } from "../dsp.ts";

export { SR };

/** Unity below |1|, then a soft knee that never exceeds |2| (+6 dBFS). */
export function safeClip(x: number): number {
  if (x <= 1 && x >= -1) return x;
  if (x !== x) return 0;
  const s = x < 0 ? -1 : 1;
  const over = x * s - 1;
  return s * (1 + over / (1 + over));
}

/** Rational tanh approximation (exact sign, |y| < 1). */
export function tanhish(x: number): number {
  if (x > 4.97) return 1;
  if (x < -4.97) return -1;
  const x2 = x * x;
  return (x * (135135 + x2 * (17325 + x2 * (378 + x2)))) / (135135 + x2 * (62370 + x2 * (3150 + x2 * 28)));
}

export function flush(x: number): number {
  return x > 1e-18 || x < -1e-18 ? x : 0;
}

export function dbGain(db: number): number {
  return db === -Infinity ? 0 : Math.pow(10, db / 20);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** One-pole coefficient for a time constant in seconds. */
export function coef(seconds: number): number {
  return seconds <= 0 ? 1 : 1 - Math.exp(-1 / (seconds * SR));
}

/** Deterministic noise in [-1, 1). */
export class Rng {
  private s: number;
  constructor(seed = 0x9e3779b9) {
    this.s = seed >>> 0 || 1;
  }
  next(): number {
    let s = this.s;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.s = s >>> 0;
    return this.s / 2147483648 - 1;
  }
}

// ---- tempo ----

export function framesPerBeat(bpm: number): number {
  return (60 * SR) / clamp(bpm || 120, 1, 1000);
}

/**
 * Beats in a musical division: "1/4" = 1, "1/8t" = 1/3, "1/8d" or "1/8." = 0.75,
 * "2/4T" = 4/3, "1 bar" / "Bar" = 4, "2 bars" = 8, "1" = 4 (a whole note).
 */
export function divisionBeats(name: string): number {
  const s = name.trim().toLowerCase();
  const bars = /^(\d*)\s*bars?$/.exec(s);
  if (bars) return 4 * (bars[1] ? Number(bars[1]) : 1);
  const m = /^(\d+)(?:\/(\d+))?\s*([td.]?)$/.exec(s);
  if (!m) return 1;
  let beats = (4 * Number(m[1])) / (m[2] ? Number(m[2]) : 1);
  if (m[3] === "t") beats *= 2 / 3;
  else if (m[3] === "d" || m[3] === ".") beats *= 1.5;
  return beats;
}

// ---- oscillators ----

/** Sine/triangle LFO; `phase` is in cycles. */
export class Lfo {
  phase = 0;
  /** Advances by `hz` for one sample and returns sin in [-1, 1]. */
  sine(hz: number): number {
    const v = Math.sin(2 * Math.PI * this.phase);
    this.phase += hz / SR;
    if (this.phase >= 1) this.phase -= Math.floor(this.phase);
    return v;
  }
  /** Locks the phase to the transport when it plays, so tempo-synced LFOs land on the beat. */
  sync(ctx: { playing: boolean; tick: number }, beats: number): void {
    if (ctx.playing && beats > 0) {
      const cycles = ctx.tick / 960 / beats;
      this.phase = cycles - Math.floor(cycles);
    }
  }
  reset(): void {
    this.phase = 0;
  }
}

// ---- delay lines ----

/** Mono delay line with a power-of-two ring and a cubic fractional read. */
export class DelayLine {
  readonly buf: Float32Array;
  private mask: number;
  private w = 0;
  constructor(maxFrames: number) {
    let n = 4;
    while (n < maxFrames + 4) n <<= 1;
    this.buf = new Float32Array(n);
    this.mask = n - 1;
  }
  get max(): number {
    return this.mask - 3;
  }
  write(x: number): void {
    this.buf[this.w] = x;
    this.w = (this.w + 1) & this.mask;
  }
  /** Sample written `d` frames before the most recent one (d = 0 is the latest). */
  read(d: number): number {
    if (!(d > 0)) d = 0;
    else if (d > this.mask - 3) d = this.mask - 3;
    const i = Math.floor(d);
    const f = d - i;
    const b = this.buf;
    const m = this.mask;
    const base = this.w - 1 - i;
    const x0 = b[base & m];
    if (f === 0) return x0;
    const xm1 = i === 0 ? x0 : b[(base + 1) & m];
    const x1 = b[(base - 1) & m];
    const x2 = b[(base - 2) & m];
    const c1 = 0.5 * (x1 - xm1);
    const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
    const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
    return ((c3 * f + c2) * f + c1) * f + x0;
  }
  reset(): void {
    this.buf.fill(0);
    this.w = 0;
  }
}

/** Schroeder allpass diffuser around a delay line. */
export class Diffuser {
  private d: DelayLine;
  len: number;
  g = 0.6;
  constructor(len: number, max = len) {
    this.d = new DelayLine(max + 2);
    this.len = len;
  }
  process(x: number, mod = 0): number {
    const v = this.d.read(this.len - 1 + mod);
    const u = x + this.g * v;
    this.d.write(flush(u));
    return v - this.g * u;
  }
  reset(): void {
    this.d.reset();
  }
}

/** First-order allpass (phaser stage). */
export class Allpass1 {
  private x1 = 0;
  private y1 = 0;
  process(x: number, a: number): number {
    const y = a * x + this.x1 - a * this.y1;
    this.x1 = x;
    this.y1 = flush(y);
    return y;
  }
  reset(): void {
    this.x1 = this.y1 = 0;
  }
}

/** Coefficient of a first-order allpass with its 90° point at `hz`. */
export function allpassCoef(hz: number): number {
  const t = Math.tan((Math.PI * clamp(hz, 5, SR * 0.45)) / SR);
  return (t - 1) / (t + 1);
}

// ---- filters ----

export class OnePole {
  private z = 0;
  a = 1;
  setHz(hz: number): void {
    this.a = 1 - Math.exp((-2 * Math.PI * clamp(hz, 1, SR * 0.49)) / SR);
  }
  lp(x: number): number {
    this.z = flush(this.z + this.a * (x - this.z));
    return this.z;
  }
  hp(x: number): number {
    return x - this.lp(x);
  }
  reset(): void {
    this.z = 0;
  }
}

export type BiquadKind = "lp" | "hp" | "bp" | "peak" | "lowshelf" | "highshelf";

/** RBJ biquad, stereo state, transposed direct form II. */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private l1 = 0;
  private l2 = 0;
  private r1 = 0;
  private r2 = 0;

  set(kind: BiquadKind, hz: number, q: number, db = 0): void {
    const w = (2 * Math.PI * clamp(hz, 5, SR * 0.47)) / SR;
    const cw = Math.cos(w);
    const alpha = Math.sin(w) / (2 * Math.max(0.05, q));
    const A = Math.pow(10, db / 40);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    switch (kind) {
      case "lp":
        b1 = 1 - cw;
        b0 = b2 = b1 / 2;
        a0 = 1 + alpha;
        a1 = -2 * cw;
        a2 = 1 - alpha;
        break;
      case "hp":
        b1 = -(1 + cw);
        b0 = b2 = (1 + cw) / 2;
        a0 = 1 + alpha;
        a1 = -2 * cw;
        a2 = 1 - alpha;
        break;
      case "bp":
        b0 = alpha;
        b1 = 0;
        b2 = -alpha;
        a0 = 1 + alpha;
        a1 = -2 * cw;
        a2 = 1 - alpha;
        break;
      case "peak":
        b0 = 1 + alpha * A;
        b1 = -2 * cw;
        b2 = 1 - alpha * A;
        a0 = 1 + alpha / A;
        a1 = -2 * cw;
        a2 = 1 - alpha / A;
        break;
      default: {
        const sq = 2 * Math.sqrt(A) * alpha;
        const sign = kind === "lowshelf" ? 1 : -1;
        b0 = A * (A + 1 - sign * (A - 1) * cw + sq);
        b1 = sign * 2 * A * (A - 1 - sign * (A + 1) * cw);
        b2 = A * (A + 1 - sign * (A - 1) * cw - sq);
        a0 = A + 1 + sign * (A - 1) * cw + sq;
        a1 = -sign * 2 * (A - 1 + sign * (A + 1) * cw);
        a2 = A + 1 + sign * (A - 1) * cw - sq;
      }
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  left(x: number): number {
    const y = this.b0 * x + this.l1;
    this.l1 = flush(this.b1 * x - this.a1 * y + this.l2);
    this.l2 = flush(this.b2 * x - this.a2 * y);
    return y;
  }
  right(x: number): number {
    const y = this.b0 * x + this.r1;
    this.r1 = flush(this.b1 * x - this.a1 * y + this.r2);
    this.r2 = flush(this.b2 * x - this.a2 * y);
    return y;
  }
  reset(): void {
    this.l1 = this.l2 = this.r1 = this.r2 = 0;
  }
}

/** Peak envelope follower with separate attack and release. */
export class Follower {
  env = 0;
  private att = 1;
  private rel = 1;
  set(attackSec: number, releaseSec: number): void {
    this.att = coef(attackSec);
    this.rel = coef(releaseSec);
  }
  process(x: number): number {
    const a = x < 0 ? -x : x;
    this.env = flush(this.env + (a > this.env ? this.att : this.rel) * (a - this.env));
    return this.env;
  }
  reset(): void {
    this.env = 0;
  }
}

// ---- capture ----

/**
 * Stereo ring of recent audio addressed by absolute frame number, for effects
 * that replay what they heard. Allocated on first use.
 */
export class Capture {
  l: Float32Array = new Float32Array(0);
  r: Float32Array = new Float32Array(0);
  private mask = 0;
  /** Absolute frame number of the next write. */
  pos = 0;
  readonly size: number;
  constructor(size = 1 << 20) {
    this.size = size;
  }

  get length(): number {
    return this.size;
  }
  write(l: number, r: number): void {
    if (this.mask === 0) {
      this.l = new Float32Array(this.size);
      this.r = new Float32Array(this.size);
      this.mask = this.size - 1;
    }
    const i = this.pos & this.mask;
    this.l[i] = l;
    this.r[i] = r;
    this.pos++;
  }
  /** Clamps an absolute position into what the ring still holds. */
  clampPos(p: number): number {
    const newest = this.pos - 1;
    const oldest = Math.max(0, this.pos - this.size + 4);
    return p > newest ? newest : p < oldest ? oldest : p;
  }
  outL = 0;
  outR = 0;
  /** Linear read at an absolute (fractional) frame into outL/outR. */
  read(p: number): void {
    if (this.mask === 0 || this.pos === 0) {
      this.outL = this.outR = 0;
      return;
    }
    p = this.clampPos(p);
    const i = Math.floor(p);
    const f = p - i;
    const m = this.mask;
    const a = i & m;
    if (f === 0) {
      this.outL = this.l[a];
      this.outR = this.r[a];
      return;
    }
    const b = (i + 1) & m;
    this.outL = this.l[a] + f * (this.l[b] - this.l[a]);
    this.outR = this.r[a] + f * (this.r[b] - this.r[a]);
  }
  /** Reads are clamped to frames written since, so old contents never need clearing. */
  reset(): void {
    this.pos = 0;
  }
}

const XF = 96;

/**
 * Reads a Capture at a position chosen per sample and crossfades whenever the
 * position jumps, so loops, repeats and reversals do not click.
 */
export class JumpReader {
  private prev = NaN;
  private step = 1;
  private oldPos = 0;
  private oldStep = 1;
  private fade = 0;
  l = 0;
  r = 0;

  read(cap: Capture, p: number): void {
    if (this.prev === this.prev) {
      const expected = this.prev + this.step;
      if (Math.abs(p - expected) > 2) {
        this.oldPos = expected;
        this.oldStep = this.step;
        this.fade = XF;
      } else this.step = p - this.prev;
    }
    this.prev = p;
    cap.read(p);
    if (this.fade > 0) {
      const g = this.fade / XF;
      const nl = cap.outL;
      const nr = cap.outR;
      cap.read(this.oldPos);
      this.l = nl + g * (cap.outL - nl);
      this.r = nr + g * (cap.outR - nr);
      this.oldPos += this.oldStep;
      this.fade--;
      return;
    }
    this.l = cap.outL;
    this.r = cap.outR;
  }
  reset(): void {
    this.prev = NaN;
    this.step = 1;
    this.fade = 0;
  }
}

/** Per-sample linear ramp between block-rate targets. */
export class Ramp {
  value = 0;
  private from = 0;
  private delta = 0;
  /** Prepares a ramp from the current value to `target` over `n` samples, at most `maxStep` per sample. */
  begin(target: number, n: number, maxStep = Infinity): void {
    this.from = this.value;
    let d = target - this.value;
    const lim = maxStep * n;
    if (d > lim) d = lim;
    else if (d < -lim) d = -lim;
    this.value += d;
    this.delta = n > 0 ? d / n : 0;
  }
  at(i: number): number {
    return this.from + this.delta * (i + 1);
  }
  get flat(): boolean {
    return this.delta === 0;
  }
}
