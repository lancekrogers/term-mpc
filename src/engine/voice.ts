// One playing sample voice: position, envelopes, filter and gain. Voices are
// preallocated and reused; nothing here allocates while rendering.
import type { FilterType, Pad } from "../model.ts";
import { envSeconds, hermite, PadFilter, panLeft, panRight, smoothCoef, SR } from "./dsp.ts";
import { dbToGain } from "./dsp.ts";

/** Click-free cut for steals, mute groups and mono retriggers. */
export const FADE_FRAMES = Math.round(0.003 * SR);
const MIN_RELEASE = FADE_FRAMES;
const FILTER_STEP = 16;
const GAIN_COEF = smoothCoef(0.005);
const CUTOFF_COEF = 1 - Math.pow(1 - smoothCoef(0.005), FILTER_STEP);

export interface VoiceStart {
  pad: number;
  /** The pad whose parameters play (differs from `pad` in 16 Levels). */
  params: Pad;
  l: Float32Array;
  r: Float32Array;
  /** Segment in frames of `l`/`r`; `loopStart` inside it. */
  segStart: number;
  segEnd: number;
  loopStart: number;
  loop: boolean;
  reverse: boolean;
  /** Playback rate (1 = original). */
  rate: number;
  velGain: number;
  delay: number;
  /** 16 Levels overrides; -1 / null when unused. */
  cutoff: number;
  filterType: FilterType | null;
}

export class Voice {
  active = false;
  pad = -1;
  age = 0;
  params: Pad | null = null;
  toKnobBus = false;

  private l: Float32Array = new Float32Array(1);
  private r: Float32Array = new Float32Array(1);
  private pos = 0;
  private inc = 1;
  private dir = 1;
  private segStart = 0;
  private segEnd = 0;
  private loopStart = 0;
  private loop = false;
  private delay = 0;
  private t = 0;

  private velGain = 1;
  private gL = 0;
  private gR = 0;
  private tgtL = 0;
  private tgtR = 0;

  private attackF = 0;
  private decayF = 0;
  private decayFromEnd = true;
  private noteOn = false;
  private releasing = false;
  private relT = 0;
  private relF = 0;
  private relLevel = 1;
  private level = 1;

  private fading = false;
  private fadeT = 0;

  private filter = new PadFilter();
  private cutoffOverride = -1;
  private typeOverride: FilterType | null = null;
  private cutoffCur = 127;
  private fAttF = 0;
  private fDecF = 0;
  private fDecFromEnd = true;
  private fRelF = 0;
  private fRelLevel = 1;
  private fLevel = 0;

  get sounding(): boolean {
    return this.active && !this.fading;
  }
  get released(): boolean {
    return this.releasing;
  }

  start(s: VoiceStart, age: number): void {
    const p = s.params;
    this.active = true;
    this.pad = s.pad;
    this.age = age;
    this.params = p;
    this.l = s.l;
    this.r = s.r;
    this.segStart = s.segStart;
    this.segEnd = Math.max(s.segStart + 1, s.segEnd);
    this.loopStart = Math.min(Math.max(s.loopStart, this.segStart), this.segEnd - 1);
    this.loop = s.loop && this.segEnd - this.loopStart >= 2;
    this.dir = s.reverse ? -1 : 1;
    this.pos = s.reverse ? this.segEnd - 1 : this.segStart;
    this.inc = s.rate;
    this.delay = Math.max(0, Math.round(s.delay));
    this.t = 0;
    this.velGain = s.velGain;
    this.attackF = envSeconds(p.ampAttack) * SR;
    this.decayF = envSeconds(p.ampDecay) * SR;
    this.decayFromEnd = p.ampDecayFrom === "end";
    this.noteOn = p.noteOn;
    this.releasing = false;
    this.relT = 0;
    this.fading = false;
    this.fadeT = 0;
    this.cutoffOverride = s.cutoff;
    this.typeOverride = s.filterType;
    this.fAttF = envSeconds(p.fenvAttack) * SR;
    this.fDecF = envSeconds(p.fenvDecay) * SR;
    this.fDecFromEnd = p.fenvDecayFrom === "end";
    this.fLevel = 0;
    this.filter.setType(this.typeOverride ?? p.filterType);
    this.filter.reset();
    this.refresh(1);
    this.gL = this.tgtL;
    this.gR = this.tgtR;
    this.cutoffCur = this.cutoffTarget();
    this.filter.set(this.cutoffCur, p.reso);
  }

  /** Re-reads the pad's live parameters (volume, pan, filter) once per block. */
  refresh(kitGain: number): void {
    const p = this.params;
    if (!p) return;
    const g = dbToGain(p.volumeDb) * kitGain * this.velGain * (p.mute ? 0 : 1);
    this.tgtL = g * panLeft(p.pan);
    this.tgtR = g * panRight(p.pan);
    this.filter.setType(this.typeOverride ?? p.filterType);
  }

  /** Note On: the pad was let go. */
  release(): void {
    if (!this.active || this.releasing || this.fading) return;
    const p = this.params;
    this.releasing = true;
    this.relT = 0;
    this.relLevel = this.level;
    this.relF = Math.max(MIN_RELEASE, envSeconds(p ? p.ampDecay : 0) * SR);
    this.fRelLevel = this.fLevel;
    this.fRelF = Math.max(MIN_RELEASE, envSeconds(p ? p.fenvDecay : 0) * SR);
  }

  /** A short fade to silence: stealing, choking, stopping. */
  fadeOut(): void {
    if (!this.active || this.fading) return;
    if (this.delay > 0) {
      this.active = false;
      return;
    }
    this.fading = true;
    this.fadeT = 0;
  }

  kill(): void {
    this.active = false;
    this.params = null;
  }

  private cutoffTarget(): number {
    const p = this.params as Pad;
    const base = this.cutoffOverride >= 0 ? this.cutoffOverride : p.cutoff;
    return Math.min(127, base + p.fenvDepth * this.fLevel);
  }

  /** Output frames left before the segment end in the playing direction. */
  private remaining(): number {
    return (this.dir > 0 ? this.segEnd - this.pos : this.pos - this.segStart) / this.inc;
  }

  private ampLevel(): number {
    const t = this.t;
    const atk = this.attackF > 0 && t < this.attackF ? t / this.attackF : 1;
    let dec = 1;
    if (!this.noteOn) {
      if (!this.decayFromEnd) {
        const into = t - this.attackF;
        if (into > 0) dec = this.decayF > 0 ? Math.max(0, 1 - into / this.decayF) : 0;
      } else if (!this.loop && this.decayF > 0) {
        const rem = this.remaining();
        if (rem < this.decayF) dec = Math.max(0, rem / this.decayF);
      }
    }
    return atk * dec * dec;
  }

  private filterLevel(): number {
    if (this.releasing) return this.fRelLevel * Math.max(0, 1 - this.relT / this.fRelF);
    const t = this.t;
    if (this.fAttF > 0 && t < this.fAttF) return t / this.fAttF;
    if (this.noteOn) return 1;
    if (!this.fDecFromEnd) {
      const into = t - this.fAttF;
      return this.fDecF > 0 ? Math.max(0, 1 - into / this.fDecF) : 0;
    }
    if (this.loop || this.fDecF <= 0) return 1;
    const rem = this.remaining();
    return rem < this.fDecF ? Math.max(0, rem / this.fDecF) : 1;
  }

  /** Mixes frames [from, to) into the given bus. */
  render(outL: Float32Array, outR: Float32Array, from: number, to: number): void {
    if (!this.active) return;
    const p = this.params as Pad;
    const filtered = this.filter.active;
    const reso = p.reso;
    for (let i = from; i < to; i++) {
      if (this.delay > 0) {
        this.delay--;
        continue;
      }
      if (filtered && (this.t & (FILTER_STEP - 1)) === 0) {
        if (p.fenvDepth > 0) this.fLevel = this.filterLevel();
        this.cutoffCur += (this.cutoffTarget() - this.cutoffCur) * CUTOFF_COEF;
        this.filter.set(this.cutoffCur, reso);
      }
      let env: number;
      if (this.releasing) {
        env = this.relLevel * (1 - this.relT / this.relF);
        if (++this.relT >= this.relF) {
          this.kill();
          return;
        }
      } else {
        env = this.ampLevel();
        this.level = env;
        if (env <= 0 && !this.noteOn && !this.decayFromEnd && this.t > this.attackF) {
          this.kill();
          return;
        }
      }
      if (this.fading) {
        env *= 1 - this.fadeT / FADE_FRAMES;
        if (++this.fadeT >= FADE_FRAMES) {
          this.kill();
          return;
        }
      }
      this.gL += (this.tgtL - this.gL) * GAIN_COEF;
      this.gR += (this.tgtR - this.gR) * GAIN_COEF;
      let sl = hermite(this.l, this.pos);
      let sr = hermite(this.r, this.pos);
      if (filtered) {
        sl = this.filter.left(sl);
        sr = this.filter.right(sr);
      }
      outL[i] += sl * env * this.gL;
      outR[i] += sr * env * this.gR;
      this.t++;
      this.pos += this.inc * this.dir;
      if (this.dir > 0) {
        if (this.pos >= this.segEnd) {
          if (!this.loop) {
            this.kill();
            return;
          }
          this.pos = this.loopStart + ((this.pos - this.segEnd) % (this.segEnd - this.loopStart));
        }
      } else {
        const low = this.loop ? this.loopStart : this.segStart;
        if (this.pos < low) {
          if (!this.loop) {
            this.kill();
            return;
          }
          this.pos = this.segEnd - 1 - ((low - this.pos) % (this.segEnd - this.loopStart));
        }
      }
    }
  }
}
