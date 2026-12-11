// Lesson 3: a drum loop chopped into slices across the pads, one slice
// trimmed, and the slices played into a new sequence.
import { basename } from "node:path";
import type { Pad, Project } from "../../model.ts";
import type { State } from "../state.ts";
import type { Lesson } from "./types.ts";
import { key, knob } from "./types.ts";

export const LOOP_FILE = "loop.wav";

/** The pads holding the lesson's loop. */
function loopPads(p: Project): number[] {
  return p.pads.flatMap((pad, i) => {
    const path = p.library.find((e) => e.id === pad.sample)?.path;
    return path && basename(path) === LOOP_FILE ? [i] : [];
  });
}
const loopPad = (state: State): Pad | null => {
  const pads = loopPads(state.project);
  const i = pads.includes(state.chopSource) ? state.chopSource : pads[0];
  return i === undefined ? null : state.project.pads[i];
};
const sliced = (pad: Pad | null) => !!pad && pad.chop.on && pad.chop.points.length >= 4;
const sliceNotes = (p: Project) => Math.max(0, ...p.sequences.map((s) => s.events.filter((e) => e.slice !== undefined && loopPads(p).includes(e.pad)).length));

export const chop: Lesson = {
  id: "chop",
  title: "Chop a loop",
  learn: "slices across the pads, trimming, a new beat",
  intro: [
    "Load a one-bar drum loop, cut it into eight slices so each pad plays one drum hit, trim a slice, then play the slices in a new order into a sequence.",
    "The lesson opens a new, empty project. The loop is `loop.wav`, one of the built-in samples.",
  ],
  finish: ["You chopped a loop and built a new beat from its slices."],
  steps: () => [
    {
      id: "load",
      mode: "SAMPLE",
      title: "Load the loop",
      say: "A loop is a short recording made to repeat, here one bar of drums. Load loop.wav onto pad 1.",
      keys: [`z picks pad 1, ${key("sampleselect")} opens`, "↓ to loop.wav, ⏎ loads", "esc back to SAMPLE"],
      line: `z · ${key("sampleselect")} SAMPLE SELECT · ↓ to loop.wav · ⏎ loads it · esc`,
      done: (s) => loopPads(s.project).length > 0,
    },
    {
      id: "open",
      mode: "CHOP",
      title: "Open CHOP",
      say: "Chopping cuts a sample into slices. In CHOP mode each pad plays one slice of the selected pad's sample.",
      keys: [`z selects the loop's pad`, `${key("chop")} CHOP`],
      line: `in SAMPLE: z selects the loop's pad · ${key("chop")} opens CHOP`,
      done: (s) => s.mode === "chop" && !!loopPad(s)?.chop.on,
    },
    {
      id: "regions",
      mode: "CHOP",
      title: "Cut it in 8 slices",
      say: "K3 picks how to cut. REGIONS 8 cuts the bar into 8 equal slices, one per eighth note: one drum hit each.",
      keys: [`${knob("k3")} turns K3, CHOP TYPE`, "to REGIONS 8"],
      line: `${knob("k3")} turns K3 (CHOP TYPE) to REGIONS 8: one hit per slice`,
      done: (s) => sliced(loopPad(s)) && loopPad(s)!.chop.type.startsWith("regions"),
    },
    {
      id: "play",
      mode: "CHOP",
      title: "Play the slices",
      say: "Tap pads 1 to 8 (z x c v a s d f): each plays its slice. Tapping a pad also picks that slice for editing.",
      keys: ["tap z x c v a s d f", "c picks slice 3"],
      line: "tap z x c v a s d f: one slice each · c picks slice 3",
      done: (s, ctx) => ctx.marked("regions") && s.mode === "chop" && s.cursor > 0,
    },
    {
      id: "trim",
      mode: "CHOP",
      title: "Trim a slice",
      say: "Trimming moves where a slice starts or ends, to cut off a click or a ringing tail. K1 moves the start, K2 the end.",
      keys: [`${knob("k1")} K1 slice start`, `${knob("k2")} K2 slice end`],
      line: `${knob("k1")} K1 moves the slice's start · ${knob("k2")} K2 its end`,
      done: (s, ctx) => ctx.marked("regions") && loopPad(s)?.chop.type === "manual" && sliced(loopPad(s)),
    },
    {
      id: "record",
      mode: "CHOP",
      title: "Record a new beat",
      say: "Still in CHOP, arm SEQ REC, play, and tap slices in a new order. The sequence keeps which slice you hit.",
      keys: [`${key("seqrecord", 1)} arms, space plays`, "tap slices in any order", `${key("stop")} stops`],
      line: `${key("seqrecord", 1)} arm · space · tap slices in a new order · ${key("stop")} stop`,
      done: (s) => !s.playing && sliceNotes(s.project) >= 4,
    },
    {
      id: "hear",
      mode: "SEQ",
      title: "Hear the new beat",
      say: "In SEQ mode, play the sequence: the same loop, played back in your new order.",
      keys: [`${key("seq", 1)} SEQ, space plays`, `${key("stop")} stops`],
      line: `${key("seq", 1)} SEQ · space plays your beat · ${key("stop")} stops`,
      done: (s) => s.playing && s.mode === "seq" && s.project.sequences[s.curSeq].events.some((e) => e.slice !== undefined),
    },
  ],
};
