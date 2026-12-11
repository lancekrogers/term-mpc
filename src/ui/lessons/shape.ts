// Lesson 5: shaping a sound: tune, envelope, filter, Pad FX, Knob FX, the
// fader and 16 Levels.
import type { Pad, Project } from "../../model.ts";
import { kitSamples } from "../session.ts";
import type { State } from "../state.ts";
import type { Lesson } from "./types.ts";
import { key, knob, shiftKey } from "./types.ts";

/** Some pad's `fields` differ from the lesson's start. */
const changed = (s: State, base: Project, fields: (keyof Pad)[]) => s.project.pads.some((pad, i) => fields.some((f) => pad[f] !== base.pads[i]?.[f]));

export const shape: Lesson = {
  id: "shape",
  title: "Shape a sound",
  learn: "tune, envelope, filter, effects, fader, 16 Levels",
  intro: [
    "Take the snare on pad 2 and change how it sounds: its pitch, how it fades, how bright it is, effects on top, its volume, and 16 Levels, which spreads one sound across all 16 pads.",
    "The lesson opens a new project with the Basic Kit on bank A. Tap `x` after each change to hear it.",
  ],
  finish: ["You tuned, shaped, filtered and effected a sound, set its level and played it across 16 pads."],
  setup(state) {
    state.project = kitSamples(state, "Basic Kit") ?? state.project;
    state.cursor = 1;
  },
  steps: () => [
    {
      id: "tune",
      mode: "SAMPLE",
      title: "Tune the snare",
      say: "Tuning moves a sound up or down in pitch. A semitone is one piano key. On the TUNE page K1 sets semitones.",
      keys: [`x selects pad 2, ${key("b2")} TUNE`, `${knob("k1")} K1 SEMI, tap x`],
      line: `x selects the snare · ${key("b2")} TUNE · ${knob("k1")} K1 SEMI · tap x to hear`,
      done: (s, ctx) => changed(s, ctx.base, ["semi", "fine"]),
    },
    {
      id: "envelope",
      mode: "SAMPLE",
      title: "Soften its attack",
      say: "An envelope shapes a sound over time: attack is how it fades in, decay how it fades out. Raise the attack.",
      keys: [`${key("b1")} until AMP ENV`, `${knob("k1")} K1 ATTACK up`],
      line: `${key("b1")} until AMP ENV shows · ${knob("k1")} K1 ATTACK up · tap x`,
      done: (s, ctx) => changed(s, ctx.base, ["ampAttack", "ampDecay"]),
    },
    {
      id: "filter",
      mode: "SAMPLE",
      title: "Filter it",
      say: "A low-pass filter (LPF) takes the highs away, so the sound gets darker. K3 picks the type, K1 the cutoff point.",
      keys: [`${key("b3")} FILTER`, `${knob("k3")} K3 TYPE to LPF 2`, `${knob("k1")} K1 CUTOFF down`],
      line: `${key("b3")} FILTER · ${knob("k3")} K3 TYPE to LPF 2 · ${knob("k1")} K1 CUTOFF down · x`,
      done: (s, ctx) => s.project.pads.some((pad, i) => pad.filterType !== "off" && pad.cutoff < (ctx.base.pads[i]?.cutoff ?? 127)),
    },
    {
      id: "padfx",
      mode: "PAD FX",
      title: "Play a Pad FX",
      say: "Pad FX are effects you play: in PAD FX each pad is an effect on everything, on while you hold it.",
      keys: [`${key("padfx", 1)} PAD FX`, "hold c: FLANGER", `${key("sample", 1)} back to SAMPLE`],
      line: `${key("padfx", 1)} PAD FX · hold c (FLANGER) while it plays · ${key("sample", 1)} SAMPLE`,
      done: (s) => s.mode === "padfx" && s.fx.held.size > 0,
    },
    {
      id: "fxselect",
      mode: "FX SELECT",
      title: "Pick a Knob FX",
      say: "Knob FX is one effect you turn with the knobs. FX SELECT picks it and the pads it works on.",
      keys: [`${shiftKey("knobfx")} FX SELECT`, "→ to LP Filter, ⏎ loads", "tap x: the snare feeds it"],
      line: `${shiftKey("knobfx")} FX SELECT · → to LP Filter · ⏎ loads · tap x to feed it`,
      done: (s, ctx) => s.project.knobFx.type !== ctx.base.knobFx.type && s.project.knobFx.pads.some(Boolean),
    },
    {
      id: "knobfx",
      mode: "KNOB FX",
      title: "Turn the Knob FX",
      say: "KNOB FX turns it on, and K1-K3 play it on every screen. Sweep K1 while tapping x, then turn it off again.",
      keys: [`${key("knobfx", 1)} KNOB FX on`, `${knob("k1")} K1 sweeps`, `${key("knobfx", 1)} again turns it off`],
      line: `${key("knobfx", 1)} KNOB FX · ${knob("k1")} K1 sweeps while you tap x · ${key("knobfx", 1)} off`,
      done: (s, ctx) => ctx.marked("fxselect") && s.project.knobFx.params.some((v, i) => v !== ctx.at("fxselect")?.knobFx.params[i]),
    },
    {
      id: "fader",
      mode: "SAMPLE",
      title: "Set its level",
      say: "The fader sets the selected pad's volume, so the snare sits right with the kick. SHIFT+PAD 9 picks what it moves.",
      keys: [`x, then ${knob("fader")} FADER`, `${shiftKey("pad9")} picks what it moves`],
      line: `x · ${knob("fader")} moves the FADER: pad volume · ${shiftKey("pad9")} picks what it moves`,
      done: (s, ctx) => changed(s, ctx.base, ["volumeDb", "pan"]),
    },
    {
      id: "sixteen",
      mode: "SAMPLE",
      title: "16 Levels in tune",
      say: "16 Levels puts the selected sound on all 16 pads, each at a different level. TYPE TUNE gives 16 pitches: a melody.",
      keys: [`${key("16levels")} 16 LEVELS`, `${shiftKey("16levels")} TYPE until TUNE`, "play the pads"],
      line: `${key("16levels")} 16 LEVELS · ${shiftKey("16levels")} TYPE until TUNE · play the pads · ${key("16levels")} off`,
      done: (s) => s.project.sixteenLevels.on && s.project.sixteenLevels.type === "tune",
    },
  ],
};
