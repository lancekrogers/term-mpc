// Lesson 4: a sound of your own onto a pad: SAMPLE REC, the source, the
// threshold, a take, trimming it, and saving it under a name.
import { basename, dirname } from "node:path";
import type { Project } from "../../model.ts";
import { RECORD_DIR } from "../ctx.ts";
import { globalPad, type State } from "../state.ts";
import type { Lesson } from "./types.ts";
import { SKIP_KEY, key, knob, shiftKey } from "./types.ts";
import { keyLabel } from "../bindings.ts";

const TAKE = /^(rec|recall)-/;
const pathOf = (p: Project, pad: number) => p.library.find((e) => e.id === p.pads[pad]?.sample)?.path ?? null;
const newTakes = (s: State, base: Project) =>
  s.project.pads.flatMap((_, i) => {
    const path = pathOf(s.project, i);
    return path && TAKE.test(basename(path)) && path !== pathOf(base, i) ? [i] : [];
  });

export const sampling: Lesson = {
  id: "sampling",
  title: "Sample a sound",
  learn: "SAMPLE REC, the input, threshold, trim, save",
  intro: [
    "Record a sound of your own onto a pad (a clap, your voice, a tap on the desk), cut the silence off it and save it as a WAV file under a name you choose.",
    "You need an input: the Mac's built-in microphone, a USB microphone, or an audio interface with a microphone or instrument plugged in. macOS asks for microphone permission the first time. No input at hand? The recording step can be skipped with `ctrl+n`, or done with the RESAMPLE source, which records term-mpc's own sound while you tap pads. To trim and save without a take, load any sound onto the pad with `;` first.",
  ],
  finish: ["Your own sound is on a pad and saved as a WAV under your name."],
  steps: () => [
    {
      id: "open",
      mode: "SAMPLE REC",
      title: "Open SAMPLE REC",
      say: "Sampling means recording a sound onto a pad. SAMPLE REC is the screen for it.",
      keys: [`${key("samplerecord", 1)} SAMPLE REC`],
      line: `${key("samplerecord", 1)} (or ${key("samplerecord")}) opens SAMPLE REC`,
      done: (s) => s.mode === "record",
    },
    {
      id: "source",
      mode: "SAMPLE REC",
      title: "Pick the input",
      say: "The source is where sound comes from: a microphone, an audio interface, system audio or RESAMPLE (this app).",
      keys: [`${knob("k1")} K1 picks the SOURCE`, `${key("inputpick")} lists inputs`, `${key("inputtest")} tests the input`],
      line: `${knob("k1")} K1 picks the SOURCE · ${key("inputpick")} lists inputs · ${key("inputtest")} tests it`,
      done: (s) => s.project.record.source !== "",
    },
    {
      id: "threshold",
      mode: "SAMPLE REC",
      title: "Set the threshold",
      say: "Recording waits until the sound is louder than the threshold, so the take starts right on your sound. Try −40 dB.",
      keys: [`${knob("k3")} K3 THRESHOLD`, "about −40 dB"],
      line: `${knob("k3")} K3 sets the THRESHOLD: about −40 dB (−96 starts at once)`,
      done: (s) => s.project.record.thresholdDb > -90,
    },
    {
      id: "take",
      mode: "SAMPLE REC",
      title: "Record a take",
      say: "Tap a pad to arm it, make your sound, tap it again to stop. The recording (a take) lands on that pad.",
      keys: ["z arms pad 1", "make a sound", "z again stops"],
      line: `z arms pad 1 · make your sound · z stops · no input? ${keyLabel(SKIP_KEY)} skips`,
      done: (s, ctx) => newTakes(s, ctx.base).length > 0 && s.mode !== "nameentry",
    },
    {
      id: "trim",
      mode: "SAMPLE",
      title: "Trim the take",
      say: "Trimming cuts silence or noise off the ends. In SAMPLE, on the take's pad, K1 moves the start and K2 the end.",
      keys: [`${key("sample", 1)} SAMPLE, z selects it`, `${knob("k1")} K1 START`, `${knob("k2")} K2 END`],
      line: `${key("sample", 1)} SAMPLE · z selects the take · ${knob("k1")} START · ${knob("k2")} END`,
      done: (s) => {
        const pad = s.project.pads[globalPad(s, s.cursor)];
        return s.mode === "sample" && !!pad.sample && (pad.start > 0 || pad.end < 1);
      },
    },
    {
      id: "save",
      mode: "SAMPLE",
      title: "Name and save it",
      say: "SAVE SAMPLE writes the trimmed sound to a WAV file with a name you type, ready to load in any project.",
      keys: [`${shiftKey("sampleselect")} SAVE SAMPLE (⇧SAMP SEL)`, "type a name", "⏎ saves"],
      line: `${shiftKey("sampleselect")} SAVE SAMPLE (SHIFT+SAMPLE SELECT) · type a name · ⏎`,
      done: (s, ctx) => {
        const before = ctx.at("trim") ?? ctx.at("take") ?? ctx.base;
        return s.project.pads.some((_, i) => {
          const path = pathOf(s.project, i);
          return !!path && path !== pathOf(before, i) && !TAKE.test(basename(path)) && (dirname(path) === RECORD_DIR || path.startsWith("./samples/"));
        });
      },
    },
  ],
};
