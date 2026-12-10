// Knob FX parameter tables. Slots follow KNOBS: K1, K2, K3, SHIFT+K1..K3.
import { choice, type EffectSpec, exp, lin, paramNorm, type ParamSpec, pct } from "../params.ts";

export const DELAY_SYNC = ["1/32", "1/16T", "1/32D", "1/16", "1/8T", "1/16D", "1/8", "1/4T", "1/8D", "1/4", "2/4T", "1/4D", "2/4", "5/8", "3/4", "7/8", "4/4", "5/4", "6/4", "8/4"] as const;
export const DIFF_SYNC = ["1/64", "1/32", "1/16T", "1/32D", "1/16", "1/8T", "1/16D", "1/8", "1/4T", "1/8D", "1/4", "1/2T", "1/4D", "2/4", "4/4T", "3/4", "4/4"] as const;
export const TAPE_TIMES = ["1", "1/2", "1/2.", "1/4", "1/4.", "1/8", "1/8.", "1/16", "1/16."] as const;
export const PUMP_SPEEDS = ["Bar", "1/2", "1/2T", "1/4", "1/4T", "1/8", "1/8T", "1/16", "1/16T", "1/32", "1/32T"] as const;
export const CABS = ["D.I.", "Brit", '1x8"', '1x12"', '2x10"', "2x12", '4x10"', '4x12"', '1x15" Bass', '4x10" Bass', "Radio"] as const;
export const CLIP_SHAPES = ["Tanh", "Sine", "Parabolic"] as const;
export const PHASER_MODELS = ["Vibe", "Stone", "Ninety", "Tron"] as const;
export const VINTAGE_TYPES = ["MPC3000", "MPC60", "SP1200", "SP1200Ring"] as const;
const OFF_ON = ["Off", "On"] as const;

const at = (spec: ParamSpec, value: number): ParamSpec => ({ ...spec, default: paramNorm(spec, value) });
const n100 = (label: string, def: number) => lin(label, 0, 100, "", 0, def / 100);
const syncIndex = (list: readonly string[], name: string) => list.indexOf(name) / (list.length - 1);

function reverb(name: string, seconds: number): EffectSpec {
  return {
    name,
    params: [
      lin("Pre-Delay", 0, 250, "ms", 0, 0.04),
      at(exp("Time", 0.4, 71.5, "s", 1, 0, { maxInf: true }), seconds),
      pct("Mix", 0.3),
      pct("ER/Tail Mix", 0.6),
      pct("Density", 0.6),
      at(exp("Low Cut", 1, 1000, "Hz", 0, 0), 40),
    ],
  };
}

export const KNOB_FX: readonly EffectSpec[] = [
  {
    name: "Delay",
    params: [
      { ...exp("Time", 1, 2000, "ms", 0, syncIndex(DELAY_SYNC, "1/8")), sync: { param: 3, choices: DELAY_SYNC } },
      pct("Feedback", 0.35),
      pct("Mix", 0.3),
      choice("Sync", OFF_ON, 1),
      at(exp("Damping", 1000, 20000, "Hz", 2, 0), 8000),
      pct("Width", 1),
    ],
  },
  {
    name: "Diff Delay",
    params: [
      { ...exp("Time", 1, 1000, "ms", 0, syncIndex(DIFF_SYNC, "1/8")), sync: { param: 3, choices: DIFF_SYNC } },
      pct("Feedback", 0.4),
      pct("Mix", 0.3),
      choice("Sync", OFF_ON, 1),
      pct("Diffusion", 0.5),
      pct("High Damp", 0.3),
    ],
  },
  {
    name: "Tape Delay",
    params: [choice("Time", TAPE_TIMES, 5), n100("Feedback", 40), n100("Mix", 30), n100("Wow/Flut", 20), n100("Ramp", 30), n100("Spread", 30)],
  },
  { name: "Sample Delay", params: [lin("Left", 0, 250, "ms", 1, 0), lin("Right", 0, 250, "ms", 1, 0.04), null, null, null, null] },
  reverb("Reverb Small", 0.9),
  reverb("Reverb Medium", 2),
  reverb("Reverb Large", 4.5),
  {
    name: "Spring Reverb",
    params: [lin("Pre-Delay", 0, 250, "ms", 0, 0), lin("Time", 1, 10, "s", 1, 1 / 9), pct("Mix", 0.3), pct("Width", 0.7), pct("Diffusion", 0.5), at(exp("Low Cut", 20, 1000, "Hz", 1, 0), 150)],
  },
  { name: "HP Filter", params: [at(exp("Frequency", 10, 19999, "Hz", 0, 0), 200), n100("Resonance", 0), null, null, null, null] },
  { name: "LP Filter", params: [at(exp("Frequency", 22, 19999, "Hz", 0, 0), 3000), n100("Resonance", 0), null, null, null, null] },
  { name: "BP Filter", params: [at(exp("Frequency", 55, 20000, "Hz", 1, 0), 1000), at(lin("Resonance", 0.7, 20, "", 1, 0), 1.5), null, null, null, null] },
  {
    name: "Bus Compressor",
    params: [n100("Attack", 30), n100("Release", 40), at(lin("Threshold", -50, 0, "dB", 0, 0), -18), at(lin("Ratio", 1, 20, "", 0, 0), 4), at(lin("Output", -6, 24, "dB", 0, 0), 0), n100("Mix", 100)],
  },
  {
    name: "Limiter",
    params: [at(lin("Gain", -12, 36, "dB", 1, 0), 0), at(lin("Ceiling", -24, 0, "dB", 1, 0), -0.3), at(exp("Release", 10, 10000, "ms", 1, 0), 100), null, null, null],
  },
  {
    name: "Pumper",
    params: [choice("Speed", PUMP_SPEEDS, 3), pct("Shape", 0.5), pct("Depth", 0.7), pct("Attack", 0.1), pct("Hold", 0.1), pct("Release", 0.5)],
  },
  { name: "Transient", params: [lin("Attack", -100, 100, "%", 0, 0.5), pct("Shape", 0.5), lin("Sustain", -100, 100, "%", 0, 0.5), null, null, null] },
  {
    name: "Noise Gate",
    params: [
      at(lin("Threshold", -120, 0, "dB", 1, 0), -50),
      at(lin("Depth", 0, -120, "dB", 0, 0), -120),
      null,
      at(exp("Attack", 0.01, 1000, "ms", 2, 0), 1),
      at(lin("Hold", 0, 1000, "ms", 0, 0), 50),
      at(exp("Release", 1, 3000, "ms", 2, 0), 100),
    ],
  },
  {
    name: "Amp Sim",
    params: [choice("Cab Model", CABS, 1), at(lin("Drive", 0, 11, "", 1, 0), 4), pct("Soft Clip", 0.5), lin("Bass", -12, 12, "dB", 1, 0.5), lin("Mid", -12, 12, "dB", 1, 0.5), lin("Treble", -12, 12, "dB", 1, 0.5)],
  },
  { name: "Tube Drive", params: [pct("Drive", 0.3), at(lin("Headroom", -30, 0, "dB", 1, 0), -6), pct("Saturation", 0.3), null, null, null] },
  {
    name: "Soft Clipper",
    params: [
      at(exp("Drive", 1, 10000, "%", 1, 0), 100),
      choice("Shape", CLIP_SHAPES),
      pct("Mix", 1),
      choice("True Peak", OFF_ON),
      at(exp("Rel Time", 0.1, 100, "ms", 1, 0), 10),
      lin("Post Lvl", -80, 0, "dB", 1, 1, { minInf: true }),
    ],
  },
  {
    name: "Ensemble",
    params: [at(exp("Rate", 0.1, 10, "Hz", 1, 0), 0.8), at(lin("Depth", 0, 24, "ms", 2, 0), 4), pct("Mix", 0.5), at(lin("Delay", 0, 24, "ms", 2, 0), 8), pct("Shimmer", 0.3), pct("Width", 0.8)],
  },
  {
    name: "Multi-Chorus",
    params: [at(exp("Rate", 0.1, 10, "Hz", 1, 0), 0.6), at(lin("Depth", 0, 24, "ms", 2, 0), 3), pct("Mix", 0.5), choice("Voices", ["3", "4", "6"], 1), at(lin("Delay", 0, 24, "ms", 2, 0), 10), null],
  },
  { name: "Phaser", params: [at(exp("Rate", 0.1, 10, "Hz", 2, 0), 0.5), pct("Depth", 0.7), pct("Mix", 0.5), choice("Model", PHASER_MODELS), pct("Feedback", 0.3), null] },
  { name: "Flanger", params: [at(exp("Rate", 0.02, 10, "Hz", 2, 0), 0.25), pct("Depth", 0.6), pct("Mix", 0.5), pct("Feedback", 0.5), null, null] },
  { name: "Auto-Wah", params: [n100("Sens", 60), n100("Resonance", 50), pct("Mix", 1), n100("Center", 30), n100("Attack", 20), n100("Release", 40)] },
  { name: "Auto-Pan", params: [n100("Rate", 30), null, pct("Mix", 1), null, null, null] },
  { name: "Vintage Emulator", params: [choice("Type", VINTAGE_TYPES, 1), null, null, null, null, null] },
  { name: "Vinyl Emulator", params: [n100("Tone", 60), pct("Crackle", 0.3), lin("Pitch", 10, 100, "%", 0, 0.2), null, null, null] },
  { name: "Tape Emulator", params: [lin("Wow", 10, 100, "%", 0, 0.2), lin("Noise", 10, 100, "%", 0, 0.1), lin("Pitch", 20, 100, "%", 0, 0.1), null, null, null] },
];

export const KNOB_FX_NAMES: readonly string[] = KNOB_FX.map((s) => s.name);

/** Index of the parameter that is a dry/wet Mix, or -1. Mix 0 bypasses the effect exactly. */
export function mixIndex(spec: EffectSpec): number {
  return spec.params.findIndex((p) => p?.label === "Mix");
}
