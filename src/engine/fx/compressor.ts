// The master compressor: a "pumping" bus compressor with one Amount control
// (threshold and ratio together), automatic make-up gain and a tape Color.
import type { FxContext, FxSlot } from "../engine.ts";
import { Biquad, coef, DelayLine, flush, Lfo, safeClip, SR, tanhish } from "./blocks.ts";
import { type EffectSpec, exp, lin, paramValue, type ParamSpec, unit01 } from "./params.ts";

const ATTACK = exp("Attack", 0.1, 150, "ms", 3, 0.3);
const RELEASE = exp("Release", 3, 300, "ms", 1, 0.3);
const AMOUNT = lin("Amount", 0, 100, "%", 2, 0);
const IN_BOOST = lin("In Boost", 0, 12, "dB", 1, 0);

/** K1 Attack, K2 Release, K3 Amount, SHIFT+K3 In Boost; B1 Color, B3 Bypass. */
export const COMPRESSOR: EffectSpec = { name: "Compressor", params: [ATTACK, RELEASE, AMOUNT, null, null, IN_BOOST] };

export interface CompressorSettings {
  bypass: boolean;
  color: boolean;
  attack: number;
  release: number;
  amount: number;
  inBoost: number;
}

const FIELDS: [keyof CompressorSettings, ParamSpec][] = [
  ["attack", ATTACK],
  ["release", RELEASE],
  ["amount", AMOUNT],
  ["inBoost", IN_BOOST],
];
const KNEE_DB = 6;

export class Compressor implements FxSlot {
  readonly settings: CompressorSettings = { bypass: true, color: false, attack: 0.3, release: 0.3, amount: 0, inBoost: 0 };
  private thr = 0;
  private ratio = 1;
  private boost = 1;
  private att = 1;
  private rel = 1;
  private makeupMax = 0;
  private gr = 0;
  /** Slowly released input peak level (dB): make-up follows how hard the input drives the curve. */
  private held = -120;
  private heldRelease = 20 / (1.5 * SR);
  private bassL = new Biquad();
  private bassR = new Biquad();
  private dl = new DelayLine(256);
  private dr = new DelayLine(256);
  private wow = new Lfo();

  constructor() {
    this.bassL.set("lp", 110, 0.707);
    this.bassR.set("lp", 110, 0.707);
    this.update();
  }

  /** Applies a partial update of normalised settings; ignores malformed fields. */
  set(patch: Partial<Record<keyof CompressorSettings, unknown>>): void {
    if (typeof patch.bypass === "boolean") this.settings.bypass = patch.bypass;
    if (typeof patch.color === "boolean") this.settings.color = patch.color;
    for (const [key] of FIELDS) {
      const v = unit01(patch[key]);
      if (v !== null) (this.settings as unknown as Record<string, number>)[key] = v;
    }
    this.update();
  }

  private update(): void {
    const s = this.settings;
    const amount = paramValue(AMOUNT, s.amount) / 100;
    this.thr = -36 * amount;
    this.ratio = 1 + 9 * amount;
    this.boost = Math.pow(10, paramValue(IN_BOOST, s.inBoost) / 20);
    this.att = coef(paramValue(ATTACK, s.attack) / 1000);
    this.rel = coef(paramValue(RELEASE, s.release) / 1000);
    this.makeupMax = -this.thr * (1 - 1 / this.ratio) * 0.75;
  }

  private get idle(): boolean {
    const s = this.settings;
    return s.bypass || (s.amount === 0 && s.inBoost === 0 && !s.color && this.gr === 0);
  }

  /** Gain reduction in dB for a detector level in dB (soft knee). */
  private curve(db: number): number {
    const over = db - this.thr;
    if (over <= -KNEE_DB / 2) return 0;
    const slope = 1 - 1 / this.ratio;
    if (over >= KNEE_DB / 2) return over * slope;
    const k = over + KNEE_DB / 2;
    return (slope * k * k) / (2 * KNEE_DB);
  }

  process(l: Float32Array, r: Float32Array, frames: number, _ctx: FxContext): void {
    if (this.idle) return;
    const color = this.settings.color;
    const boost = this.boost;
    for (let i = 0; i < frames; i++) {
      let xl = l[i] * boost;
      let xr = r[i] * boost;
      if (color) {
        const d = SR * (0.002 + 0.00015 * this.wow.sine(0.7));
        this.dl.write(xl);
        this.dr.write(xr);
        xl = this.dl.read(d);
        xr = this.dr.read(d);
        xl = 0.7 * xl + 0.25 * tanhish(1.2 * xl) + 0.5 * this.bassL.left(xl);
        xr = 0.7 * xr + 0.25 * tanhish(1.2 * xr) + 0.5 * this.bassR.right(xr);
      }
      const peak = Math.max(xl < 0 ? -xl : xl, xr < 0 ? -xr : xr);
      const db = peak > 1e-6 ? 20 * Math.log10(peak) : -120;
      const target = this.curve(db);
      this.gr = flush(this.gr + (target > this.gr ? this.att : this.rel) * (target - this.gr));
      this.held = db > this.held ? db : Math.max(-120, this.held - this.heldRelease);
      const makeup = Math.min(this.makeupMax, 0.75 * this.curve(this.held));
      const g = Math.pow(10, (makeup - this.gr) / 20);
      l[i] = safeClip(xl * g);
      r[i] = safeClip(xr * g);
    }
  }

  reset(): void {
    this.gr = 0;
    this.held = -120;
    this.bassL.reset();
    this.bassR.reset();
    this.dl.reset();
    this.dr.reset();
    this.wow.reset();
  }
}
