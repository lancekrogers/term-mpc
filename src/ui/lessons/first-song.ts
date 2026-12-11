// Lesson 1: the first-song guide, as it always was (guide.ts computes and draws it).
import { guideSteps, type GuideStep } from "../guide.ts";
import { currentName } from "../session.ts";
import type { Lesson } from "./types.ts";

const SAY: Record<GuideStep["id"], string> = {
  sounds: "A pad plays one sound. Load a kit (a set of drum sounds) so all 16 pads have something to play.",
  beat: "A sequence is a loop of a few bars. Arm SEQ REC, play, and tap pads: what you tap is recorded.",
  take: "Record a sound of your own onto a pad. No microphone? Resample: render the beat onto a pad.",
  second: "Songs are made of several sequences. Pick an empty one and record a different part in it.",
  song: "SONG plays sequences one after another. Add both, in order, to make a song.",
  export: "Export renders the whole song to a WAV file you can play anywhere.",
  save: "Save the project under a name, so it opens again next time.",
};

export const firstSong: Lesson = {
  id: "first-song",
  title: "First song",
  learn: "a kit, two patterns, a sample, SONG, a WAV",
  intro: [
    "The whole path of a song, once: sounds onto pads (SAMPLE), patterns from them (SEQ), patterns into a song (SONG), a WAV, and a saved project.",
    "The long version, with the two modes explained, is [your first song](../first-song.md).",
  ],
  finish: ["Your first song is done."],
  steps: (state) =>
    guideSteps(state).map((s) => ({
      id: s.id,
      mode: s.mode,
      title: s.title,
      say: SAY[s.id],
      keys: s.how,
      line: s.line,
      done: (_state, ctx) => s.done && (s.id !== "save" || currentName() !== ctx.home),
    })),
};
