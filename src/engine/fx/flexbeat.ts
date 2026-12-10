// Flex Beat: time effects on the whole mix. Each effect is a pair of curves
// over its length in beats: where to read the captured mix (in beats from
// the trigger, never ahead of now) and how loud. The playback rate is the
// slope of the read curve, so scratches and tape stops bend pitch for free.
import type { FxContext, FxSlot } from "../engine.ts";
import { Capture, framesPerBeat, JumpReader, SR } from "./blocks.ts";
import { choice, type EffectSpec, pct } from "./params.ts";

export interface FlexEffect {
  name: string;
  beats: number;
  /** Read position in beats relative to the trigger; must be <= b. */
  read(b: number): number;
  gain(b: number): number;
}

const frac = (x: number) => x - Math.floor(x);
const one = () => 1;
const SHUFFLE = [0, 0, 2, 1];
const BUILD = [1, 0.5, 0.25, 0.125];
const GATE16 = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1];
/** Half a beat forward and back again: the hand on the record. */
const baby = (b: number) => Math.floor(b) - 0.5 + 0.25 * (1 - Math.cos(2 * Math.PI * frac(b)));
/** Fast push forward, slow pull back. */
const chirp = (b: number) => {
  const u = frac(b);
  return Math.floor(b) - 0.5 + (u < 0.35 ? 0.5 * Math.sin(((u / 0.35) * Math.PI) / 2) : 0.5 * Math.cos((((u - 0.35) / 0.65) * Math.PI) / 2));
};
const fadeEnd = (len: number, tail: number) => (b: number) => Math.min(1, Math.max(0, (len - b) / tail));

/** Pads 2-16 (pad 1 is Empty). */
export const FLEX_EFFECTS: readonly FlexEffect[] = [
  { name: "Chop 8ths", beats: 4, read: (b) => Math.floor(b) + (frac(b) % 0.5), gain: one },
  { name: "Chop Shuffle", beats: 4, read: (b) => SHUFFLE[Math.floor(b) & 3] + frac(b), gain: one },
  { name: "Stutter 16th", beats: 1, read: (b) => b % 0.25, gain: one },
  { name: "Stutter Build", beats: 4, read: (b) => Math.floor(b) + (frac(b) % BUILD[Math.floor(b) & 3]), gain: one },
  { name: "Baby Scratch", beats: 2, read: baby, gain: one },
  { name: "Chirp Scratch", beats: 2, read: chirp, gain: (b) => (frac(b) < 0.35 ? 1 : 0) },
  { name: "Transform Scratch", beats: 2, read: baby, gain: (b) => (Math.floor(b * 8) % 2 === 0 ? 1 : 0) },
  { name: "Tape Stop", beats: 2, read: (b) => b - (b * b) / 4, gain: fadeEnd(2, 0.15) },
  { name: "Spin Back", beats: 1, read: (b) => -3 * b, gain: fadeEnd(1, 0.3) },
  { name: "Reverse Beats", beats: 4, read: (b) => Math.floor(b) - frac(b), gain: one },
  { name: "Reverse Bar", beats: 4, read: (b) => -b, gain: one },
  { name: "Half Time", beats: 4, read: (b) => 0.5 * Math.floor(Math.floor(b * 2) / 2) + (b - 0.5 * Math.floor(b * 2)), gain: one },
  { name: "Double Time", beats: 4, read: (b) => -4 + ((2 * b) % 4), gain: one },
  { name: "Gate 16ths", beats: 4, read: (b) => b, gain: (b) => (GATE16[Math.floor(b * 4) & 15] && frac(b * 4) < 0.75 ? 1 : 0) },
  { name: "Gate Triplets", beats: 4, read: (b) => b, gain: (b) => (frac(b * 3) < 0.55 ? 1 : 0) },
];

export const FLEX_PADS: readonly string[] = ["Empty", ...FLEX_EFFECTS.map((e) => e.name)];

/** K1 Mode, K3 Mix; B3 toggles Quantize. */
export const FLEX_BEAT: EffectSpec = { name: "Flex Beat", params: [choice("Mode", ["One Shot", "Loop"]), null, pct("Mix", 1)] };

/** Quantize grid in ticks (a 16th at 960 PPQ). */
const GRID = 240;
const RAMP = 1 / (0.005 * SR);

export class FlexBeat implements FxSlot {
  mode: "oneshot" | "loop" = "oneshot";
  quantize = true;
  mix = 1;
  /** 0 = Empty, 1..15 = FLEX_EFFECTS[pad - 1]. */
  pad = 0;
  onChange: ((pad: number) => void) | null = null;
  private cap = new Capture(1 << 20);
  private reader = new JumpReader();
  private pending = -1;
  /** Capture position of the effect's beat 0, or NaN before it starts. */
  private origin = Number.NaN;
  private startFrame = Number.NaN;
  private wet = 0;
  private g = 1;

  /** Selects a pad (0 Empty). */
  trigger(pad: number): boolean {
    if (!(Number.isInteger(pad) && pad >= 0 && pad <= FLEX_EFFECTS.length)) return false;
    this.pending = pad;
    return true;
  }

  setMix(v: number): void {
    this.mix = v > 0 ? (v < 1 ? v : 1) : 0;
  }

  reset(): void {
    this.cap.reset();
    this.reader.reset();
    this.pending = -1;
    this.origin = this.startFrame = Number.NaN;
    this.pad = 0;
    this.wet = 0;
  }

  private select(pad: number, ctx: FxContext): void {
    this.pad = pad;
    this.pending = -1;
    this.onChange?.(pad);
    if (pad === 0) return;
    let start = ctx.frame;
    if (this.quantize && ctx.playing) {
      const tpf = (ctx.bpm * 960) / (60 * SR);
      const since = ctx.tick % GRID;
      // Nearest division: a little late snaps back (the effect's beat 0 is in the past), otherwise wait.
      start = since <= GRID / 2 ? ctx.frame - since / tpf : ctx.frame + (GRID - since) / tpf;
    }
    this.startFrame = start;
    this.origin = this.cap.pos + (start - ctx.frame);
    this.g = FLEX_EFFECTS[pad - 1].gain(0);
    this.reader.reset();
  }

  process(l: Float32Array, r: Float32Array, frames: number, ctx: FxContext): void {
    if (this.pending >= 0) this.select(this.pending, ctx);
    const base = this.cap.pos;
    for (let i = 0; i < frames; i++) this.cap.write(l[i], r[i]);
    if (this.pad === 0 && this.wet === 0) return;
    if (this.mix === 0 && this.wet === 0) return;
    const fpb = framesPerBeat(ctx.bpm);
    const gc = 1 - Math.exp(-1 / (0.0015 * SR));
    for (let i = 0; i < frames; i++) {
      const now = base + i;
      let target = 0;
      let yl = 0;
      let yr = 0;
      const fx = this.pad > 0 ? FLEX_EFFECTS[this.pad - 1] : null;
      if (fx && now >= this.origin && ctx.frame + i >= this.startFrame) {
        let b = (now - this.origin) / fpb;
        if (b >= fx.beats) {
          if (this.mode === "loop") {
            this.origin += fx.beats * fpb;
            b -= fx.beats;
          } else {
            this.pad = 0;
            this.onChange?.(0);
          }
        }
        if (this.pad > 0) {
          const pos = Math.min(now, this.origin + fx.read(b) * fpb);
          this.reader.read(this.cap, pos);
          this.g += gc * (fx.gain(b) - this.g);
          yl = this.reader.l * this.g;
          yr = this.reader.r * this.g;
          target = this.mix;
        }
      }
      if (target === 0) {
        yl = l[i];
        yr = r[i];
      }
      this.wet = this.wet < target ? Math.min(target, this.wet + RAMP) : Math.max(target, this.wet - RAMP);
      l[i] += this.wet * (yl - l[i]);
      r[i] += this.wet * (yr - r[i]);
    }
    if (this.pad === 0 && this.wet === 0) this.reader.reset();
  }
}
