// Lesson 2: finger drumming into a sequence, and fixing what you played.
import { ticksPerBar, type Project } from "../../model.ts";
import { kitSamples } from "../session.ts";
import type { Ctx, Lesson } from "./types.ts";
import { key, knob, notes, shiftKey } from "./types.ts";

/** The sequence that gained the most notes since the lesson started. */
function takeSeq(p: Project, base: Project): number {
  let best = -1;
  let gain = 0;
  p.sequences.forEach((s, i) => {
    const g = s.events.length - notes(base, i);
    if (g > gain) [best, gain] = [i, g];
  });
  return best;
}

const padsIn = (p: Project | null, seq: number) => new Set(p?.sequences[seq]?.events.map((e) => e.pad) ?? []);
const grid = (p: Project) => ticksPerBar(p.timeSig) / 16;
const onGrid = (p: Project, seq: number) => (p.sequences[seq]?.events ?? []).every((e) => e.tick % grid(p) === 0);
const seqOfTake = (ctx: Ctx) => {
  const rec = ctx.at("record");
  return rec ? takeSeq(rec, ctx.base) : -1;
};

export const drums: Lesson = {
  id: "drums",
  title: "Finger drumming",
  learn: "metronome, count-in, overdub, quantize, swing",
  intro: [
    "Record a beat by tapping pads in time, then fix it: take back a pass, wipe one drum, snap the timing to the grid and add swing.",
    "The lesson opens a new project with the Basic Kit on bank A: kick on `z`, snare on `x`, hi-hat on `c`, clap on `v`.",
  ],
  finish: ["You recorded, overdubbed, undid, erased, quantized and swung a beat."],
  setup(state) {
    state.project = kitSamples(state, "Basic Kit") ?? state.project;
  },
  steps(state) {
    const rec = key("seqrecord", 1);
    return [
      {
        id: "seq",
        mode: "SEQ",
        title: "Open SEQ mode",
        say: "SEQ mode records patterns. A sequence is a loop of a few bars; in SEQ each pad picks one. You start on SEQ 1.",
        keys: [`${key("seq", 1)} opens SEQ`],
        line: `${key("seq", 1)} opens SEQ mode (SEQ 1 is picked)`,
        done: (s) => s.mode === "seq" || s.mode === "stepedit",
      },
      {
        id: "metro",
        mode: "SEQ",
        title: "Turn on the metronome",
        say: "The metronome clicks on every beat so you can play in time. SHIFT+TAP TEMPO switches it on.",
        keys: [`${shiftKey("taptempo")} METRO (⇧TAP TEMPO)`, "the header shows MET"],
        line: `${shiftKey("taptempo")} METRO (SHIFT+TAP TEMPO): the header shows MET`,
        done: (s) => s.project.metronome !== "off",
      },
      {
        id: "countin",
        mode: "SEQ",
        title: "Turn on count-in",
        say: "Count-in plays one bar of clicks before recording starts, so you have time to get ready.",
        keys: [`${shiftKey("pad4")} COUNT-IN (⇧PAD 4)`],
        line: `${shiftKey("pad4")} COUNT-IN (SHIFT+PAD 4): one bar of clicks first`,
        done: (s) => s.project.countIn,
      },
      {
        id: "record",
        mode: "SEQ",
        title: "Record a beat",
        say: "SEQ REC arms recording: ready, not yet rolling. Press space, let the four clicks pass, tap kick and snare. It loops.",
        keys: [`${rec} arms, space starts`, "tap z kick, x snare", `${key("stop")} stops`],
        line: `${rec} arm · space · after 4 clicks tap z kick, x snare · ${key("stop")} stop`,
        done: (s, ctx) => {
          const i = takeSeq(s.project, ctx.base);
          return i >= 0 && notes(s.project, i) - notes(ctx.base, i) >= 4 && !s.playing;
        },
      },
      {
        id: "overdub",
        mode: "SEQ",
        title: "Overdub hi-hats",
        say: "Overdub means recording on top: the notes you have stay and new ones are added. Record again, tapping hi-hats.",
        keys: [`${rec} · space`, "tap c (hi-hat) on beats", `${key("stop")} stops`],
        line: `${rec} arm · space · tap c hi-hats · ${key("stop")} stop: kick and snare stay`,
        done: (s, ctx) => {
          const i = seqOfTake(ctx);
          const rec = ctx.at("record");
          return i >= 0 && !s.playing && notes(s.project, i) >= notes(rec, i) + 2 && [...padsIn(rec, i)].every((p) => padsIn(s.project, i).has(p));
        },
      },
      {
        id: "undo",
        mode: "SEQ",
        title: "Undo the overdub",
        say: "Undo takes back your last change, here the whole hi-hat pass. Redo puts it back if you change your mind.",
        keys: [`${shiftKey("minus", 1)} UNDO (⇧−)`, `${shiftKey("plus", 1)} REDO (⇧+)`],
        line: `${shiftKey("minus", 1)} UNDO (SHIFT+−) takes the pass back · ${shiftKey("plus", 1)} REDO`,
        done: (s, ctx) => {
          const i = seqOfTake(ctx);
          return i >= 0 && ctx.marked("overdub") && s.history.canRedo && notes(s.project, i) < notes(ctx.at("overdub"), i);
        },
      },
      {
        id: "erase",
        mode: "SEQ",
        title: "Erase one drum",
        say: "With SEQ REC armed the pads play drums, and ERASE then a pad wipes that pad's notes. Wipe the snare.",
        keys: [`${rec} arms`, `${key("erase")} ERASE, then x`, `${rec} again disarms`],
        line: `${rec} arm · ${key("erase")} ERASE then x wipes the snare's notes · ${rec} disarm`,
        done: (s, ctx) => {
          const i = seqOfTake(ctx);
          const before = ctx.at("undo") ?? ctx.at("overdub") ?? ctx.at("record");
          if (i < 0 || !before || s.history.canRedo || notes(s.project, i) === 0) return false;
          const now = padsIn(s.project, i);
          return [...padsIn(before, i)].some((p) => !now.has(p));
        },
      },
      {
        id: "quantize",
        mode: "SEQ",
        title: "Time correct",
        say: "Time correct (quantize) moves every note to the nearest 16th note, a quarter of a beat, so a loose take sounds tight.",
        keys: [`${shiftKey("pad14")} TIME CORRECT (⇧PAD 14)`, `${key("b2")} all pads, ${key("b3")} DO IT`],
        line: `${shiftKey("pad14")} TIME CORRECT (SHIFT+PAD 14) · ${key("b2")} all pads · ${key("b3")} DO IT`,
        done: (s, ctx) => {
          const i = seqOfTake(ctx);
          if (i < 0 || notes(s.project, i) === 0 || !onGrid(s.project, i)) return false;
          return ["record", "overdub", "undo", "erase"].some((id) => {
            const p = ctx.at(id);
            return p !== null && !onGrid(p, i);
          });
        },
      },
      {
        id: "swing",
        mode: "SEQ",
        title: "Add swing",
        say: "Swing delays every second 16th note a little, for a bouncy feel. In SEQ, K3 (RT SWING) sets it: try about 58%.",
        keys: [`${key("seq", 1)} SEQ, then ${knob("k3")} K3`, "space to hear it"],
        line: `in SEQ: ${knob("k3")} turns K3, RT SWING, to ~58% · space plays it`,
        done: (s) => s.project.rtSwing > 50 || s.project.swing > 50,
      },
    ];
  },
};
