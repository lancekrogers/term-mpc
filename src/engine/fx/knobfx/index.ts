// Knob FX: one loaded effect on the Knob FX bus (the pads in the mask, and
// the monitored input when Rec Input Effects is on).
import type { FxContext, FxSlot } from "../../engine.ts";
import { defaultParams, resolve, type Unit, unit01 } from "../params.ts";
import { BusCompressor, Limiter, NoiseGate, Pumper, Transient } from "./dynamics.ts";
import { Tape, Vintage, Vinyl } from "./emulators.ts";
import { AutoPan, AutoWah, Ensemble, Flanger, MultiChorus, Phaser } from "./mod.ts";
import { Echo, Room, SampleDelay, SpringReverb, TapeDelay } from "./space.ts";
import { KNOB_FX, KNOB_FX_NAMES, mixIndex } from "./specs.ts";
import { AmpSim, Filter, SoftClipper, TubeDrive } from "./tone.ts";

export { KNOB_FX, KNOB_FX_NAMES } from "./specs.ts";

export const KNOB_PARAMS = 6;

function makeUnit(name: string): Unit {
  switch (name) {
    case "Delay": return new Echo(false);
    case "Diff Delay": return new Echo(true);
    case "Tape Delay": return new TapeDelay();
    case "Sample Delay": return new SampleDelay();
    case "Reverb Small": return new Room(0.35);
    case "Reverb Medium": return new Room(0.7);
    case "Reverb Large": return new Room(1.3);
    case "Spring Reverb": return new SpringReverb();
    case "HP Filter": return new Filter("hp");
    case "LP Filter": return new Filter("lp");
    case "BP Filter": return new Filter("bp");
    case "Bus Compressor": return new BusCompressor();
    case "Limiter": return new Limiter();
    case "Pumper": return new Pumper();
    case "Transient": return new Transient();
    case "Noise Gate": return new NoiseGate();
    case "Amp Sim": return new AmpSim();
    case "Tube Drive": return new TubeDrive();
    case "Soft Clipper": return new SoftClipper();
    case "Ensemble": return new Ensemble();
    case "Multi-Chorus": return new MultiChorus();
    case "Phaser": return new Phaser();
    case "Flanger": return new Flanger();
    case "Auto-Wah": return new AutoWah();
    case "Auto-Pan": return new AutoPan();
    case "Vintage Emulator": return new Vintage();
    case "Vinyl Emulator": return new Vinyl();
    default: return new Tape();
  }
}

/** Default normalised parameters (6) for an effect name, or null if unknown. */
export function knobFxDefaults(name: string): number[] | null {
  const spec = KNOB_FX.find((s) => s.name === name);
  return spec ? defaultParams(spec, KNOB_PARAMS) : null;
}

export class KnobFx implements FxSlot {
  on = false;
  bypass = false;
  type = "Delay";
  params: number[] = knobFxDefaults("Delay")!;
  private specIndex = 0;
  private unit: Unit | null = null;
  private values: number[] = new Array(KNOB_PARAMS).fill(0);
  private mix = -1;
  private dryL = new Float32Array(0);
  private dryR = new Float32Array(0);

  get active(): boolean {
    return this.on && !this.bypass;
  }

  /** Engage (KNOB FX button) and bypass (B3). Re-engaging starts from silence, not a stale tail. */
  setState(on: boolean, bypass: boolean): void {
    const was = this.active;
    this.on = on;
    this.bypass = bypass;
    if (this.active && !was) this.unit?.reset();
  }

  /** Loads an effect by name with its default parameters. */
  load(name: string, params?: readonly unknown[]): boolean {
    const index = KNOB_FX_NAMES.indexOf(name);
    if (index < 0) return false;
    this.type = name;
    this.specIndex = index;
    const defaults = defaultParams(KNOB_FX[index], KNOB_PARAMS);
    this.params = defaults.map((d, i) => unit01(params?.[i]) ?? d);
    // Built on first use: some effects hold seconds of delay line.
    this.unit = null;
    this.mix = mixIndex(KNOB_FX[index]);
    return true;
  }

  setParam(index: number, value: number): boolean {
    const v = unit01(value);
    if (!(Number.isInteger(index) && index >= 0 && index < KNOB_PARAMS) || v === null) return false;
    this.params[index] = v;
    this.apply();
    return true;
  }

  private apply(): void {
    this.unit?.set(resolve(KNOB_FX[this.specIndex], this.params, this.values));
  }

  reset(): void {
    this.unit?.reset();
  }

  process(l: Float32Array, r: Float32Array, frames: number, ctx: FxContext): void {
    if (!this.active) return;
    if (!this.unit) {
      this.unit = makeUnit(this.type);
      this.apply();
    }
    const unit = this.unit;
    const mix = this.mix >= 0 ? this.values[this.mix] / 100 : 1;
    if (mix <= 0) return;
    if (mix >= 1) {
      unit.process(l, r, frames, ctx);
      return;
    }
    if (this.dryL.length < frames) {
      this.dryL = new Float32Array(frames);
      this.dryR = new Float32Array(frames);
    }
    this.dryL.set(l.subarray(0, frames));
    this.dryR.set(r.subarray(0, frames));
    unit.process(l, r, frames, ctx);
    const dl = this.dryL;
    const dr = this.dryR;
    for (let i = 0; i < frames; i++) {
      l[i] = dl[i] + mix * (l[i] - dl[i]);
      r[i] = dr[i] + mix * (r[i] - dr[i]);
    }
  }
}
