// The Pad FX parameter table: no DSP imports, so the project model can seed
// its defaults from it.
import { choice, defaultParams, type EffectSpec, exp, lin, pct } from "./params.ts";

export const SPEEDS = ["2 bars", "1 bar", "1/2", "1/4", "1/4t", "1/8", "1/8t", "1/16", "1/16t", "1/32", "1/64"] as const;
export const REPEAT_DIVS = ["1/4", "1/4t", "1/8", "1/8t", "1/16", "1/16t", "1/32", "1/64"] as const;
export const DELAY_DIVS = ["1/1", "1/2", "1/4d", "1/4", "1/4t", "1/8d", "1/8", "1/8t", "1/16d", "1/16", "1/16t", "1/32d", "1/32", "1/32t", "1/64d", "1/64", "1/64t"] as const;
export const COLOR_MODES = ["Cassette", "Flutter", "Tube Amp", "Vinyl", "Saturation", "Radio"] as const;

const filter = (name: string): EffectSpec => ({
  name,
  params: [pct("Resonance", 0.4), choice("Speed", SPEEDS, 1), pct("Range", 0.3)],
});

/** Pad 1..16 in order. Three parameter slots each (K1-K3). */
export const PAD_FX: readonly EffectSpec[] = [
  { name: "Half Speed", params: [choice("Speed", ["x1.5", "x2", "x4"], 1), pct("Mix", 1), null] },
  { name: "Chorus", params: [lin("Rate", 0.4, 3.2, "Hz", 2, 0.25), pct("Depth", 0.5), pct("Feedback", 0.2)] },
  { name: "Flanger", params: [exp("Rate", 0.02, 10, "Hz", 2, 0.5), pct("Depth", 0.6), pct("Feedback", 0.5)] },
  { name: "Phaser", params: [pct("Feedback", 0.5), choice("Speed", SPEEDS, 3), pct("Range", 0.7)] },
  { name: "Comb Filter", params: [choice("Speed", SPEEDS, 3), null, null] },
  filter("LP Filter"),
  filter("HP Filter"),
  filter("BP Filter"),
  { name: "Ring Mod", params: [lin("Max Freq", 40, 400, "Hz", 2, 0.5), null, null] },
  { name: "LoFi", params: [lin("Bitcrush", 24, 2, "", 2, 0.75), pct("Decimator", 0.4), null] },
  { name: "Color", params: [choice("Mode", COLOR_MODES), null, null] },
  { name: "Granulator", params: [exp("Density", 1, 300, "/s", 1, 0.6), pct("Feedback", 0.2), exp("Grain Len", 10, 200, "ms", 1, 0.5)] },
  { name: "Beat Repeat", params: [choice("Division", REPEAT_DIVS, 4), choice("Reverse", ["Off", "On"]), pct("Resonance", 0)] },
  { name: "Rev Stepper", params: [choice("Delay Time", REPEAT_DIVS, 2), lin("Repeats", 2, 8, "", 0, 1 / 3), null] },
  { name: "Delay", params: [choice("Time", DELAY_DIVS, 6), pct("Feedback", 0.4), choice("Range", ["Normal", "X-Feedback", "Ping-Pong"])] },
  { name: "Reverb", params: [lin("Pre-Delay", 0, 250, "ms", 0, 0.08), pct("Decay", 0.5), pct("Diffusion", 0.7)] },
];

export function padFxDefaults(): number[][] {
  return PAD_FX.map((s) => defaultParams(s, 3));
}
