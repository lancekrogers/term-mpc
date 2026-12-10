// DSP building blocks. Everything here works on preallocated state so the
// audio path never allocates.
import { cutoffHz, resoQ, type FilterType } from "../model.ts";

export { cutoffHz, dbToGain, envSeconds, gainToDb, resoQ } from "../model.ts";

export const SR = 44100;

/** Per-sample coefficient of a one-pole smoother reaching ~63% in `seconds`. */
export function smoothCoef(seconds: number): number {
  return 1 - Math.exp(-1 / (Math.max(1e-4, seconds) * SR));
}

/** Rational tanh approximation, accurate to ~2% and cheap. */
export function softClip(x: number): number {
  if (x > 3) return 1;
  if (x < -3) return -1;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

/** 4-point, 3rd-order Hermite interpolation at fractional index `pos`. */
export function hermite(buf: Float32Array, pos: number): number {
  const last = buf.length - 1;
  const i = Math.floor(pos);
  const f = pos - i;
  const xm1 = buf[i > 0 ? (i - 1 > last ? last : i - 1) : 0];
  const x0 = buf[i < 0 ? 0 : i > last ? last : i];
  const x1 = buf[i + 1 < 0 ? 0 : i + 1 > last ? last : i + 1];
  const x2 = buf[i + 2 < 0 ? 0 : i + 2 > last ? last : i + 2];
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * f + c2) * f + c1) * f + x0;
}

/** Topology-preserving state-variable filter (Simper), stereo. */
export class Svf {
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  private k = 1;
  private l1 = 0;
  private l2 = 0;
  private r1 = 0;
  private r2 = 0;
  /** 0 low, 1 band (unity peak), 2 high. */
  mode = 0;

  set(hz: number, q: number): void {
    const fc = Math.min(hz, SR * 0.45);
    const g = Math.tan((Math.PI * fc) / SR);
    this.k = 1 / q;
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }

  reset(): void {
    this.l1 = this.l2 = this.r1 = this.r2 = 0;
  }

  left(v0: number): number {
    const v3 = v0 - this.l2;
    const v1 = this.a1 * this.l1 + this.a2 * v3;
    const v2 = this.l2 + this.a2 * this.l1 + this.a3 * v3;
    this.l1 = 2 * v1 - this.l1;
    this.l2 = 2 * v2 - this.l2;
    return this.mode === 0 ? v2 : this.mode === 1 ? this.k * v1 : v0 - this.k * v1 - v2;
  }

  right(v0: number): number {
    const v3 = v0 - this.r2;
    const v1 = this.a1 * this.r1 + this.a2 * v3;
    const v2 = this.r2 + this.a2 * this.r1 + this.a3 * v3;
    this.r1 = 2 * v1 - this.r1;
    this.r2 = 2 * v2 - this.r2;
    return this.mode === 0 ? v2 : this.mode === 1 ? this.k * v1 : v0 - this.k * v1 - v2;
  }
}

const MODE: Record<FilterType, number> = {
  off: 0,
  classic: 0,
  lpf2: 0,
  lpf4: 0,
  hpf2: 2,
  hpf4: 2,
  bpf2: 1,
  bpf4: 1,
};

/**
 * The pad filter: one SVF for the 2-pole types, two in series for the
 * 4-pole ones. Classic is a resonant 4-pole low-pass with a saturated input.
 */
export class PadFilter {
  private a = new Svf();
  private b = new Svf();
  private type: FilterType = "off";
  private poles = 0;
  private drive = false;

  setType(type: FilterType): void {
    if (type === this.type) return;
    this.type = type;
    this.poles = type === "off" ? 0 : type.endsWith("4") || type === "classic" ? 4 : 2;
    this.drive = type === "classic";
    this.a.mode = this.b.mode = MODE[type];
    this.a.reset();
    this.b.reset();
  }

  /** `cutoff` and `reso` are 0..127. */
  set(cutoff: number, reso: number): void {
    if (this.poles === 0) return;
    const hz = cutoffHz(cutoff);
    const q = resoQ(reso);
    this.a.set(hz, q);
    // The second stage stays near-Butterworth so a 4-pole peak doesn't square.
    if (this.poles === 4) this.b.set(hz, this.drive ? Math.max(0.707, q * 0.5) : 0.707);
  }

  get active(): boolean {
    return this.poles > 0;
  }

  reset(): void {
    this.a.reset();
    this.b.reset();
  }

  left(x: number): number {
    if (this.drive) x = softClip(x * 1.4) / 1.4;
    const y = this.a.left(x);
    return this.poles === 4 ? this.b.left(y) : y;
  }

  right(x: number): number {
    if (this.drive) x = softClip(x * 1.4) / 1.4;
    const y = this.a.right(x);
    return this.poles === 4 ? this.b.right(y) : y;
  }
}

/** Equal-power pan for -50..50: returns the left gain; right is `panRight`. */
export function panLeft(pan: number): number {
  return Math.cos(((pan + 50) / 100) * (Math.PI / 2)) * Math.SQRT2;
}
export function panRight(pan: number): number {
  return Math.sin(((pan + 50) / 100) * (Math.PI / 2)) * Math.SQRT2;
}
