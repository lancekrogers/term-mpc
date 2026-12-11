// Lesson 6: a song from parts: a copied and changed sequence, pad mutes and
// mute groups, the parts chained in SONG, a WAV, and a part resampled to a pad.
import { basename } from "node:path";
import type { NoteEvent, Project } from "../../model.ts";
import { kitSamples } from "../session.ts";
import type { Lesson } from "./types.ts";
import { key, knob, shiftKey } from "./types.ts";

/** Two bars: kick on 1 and 3, snare on 2 and 4, hi-hats on the eighths. */
export function startingBeat(): NoteEvent[] {
  const n = (tick: number, pad: number, vel = 100): NoteEvent => ({ tick, pad, vel, dur: 120 });
  const out: NoteEvent[] = [];
  for (let bar = 0; bar < 2; bar++) {
    const t = bar * 3840;
    out.push(n(t, 0, 115), n(t + 1920, 0, 110), n(t + 960, 1), n(t + 2880, 1));
    for (let e = 0; e < 8; e++) out.push(n(t + e * 480, 2, e % 2 ? 70 : 90));
  }
  return out.sort((a, b) => a.tick - b.tick || a.pad - b.pad);
}

const parts = (p: Project) => new Set(p.sequences.filter((s) => s.events.length > 0).map((s) => JSON.stringify(s.events))).size;
const resampled = (p: Project, base: Project) =>
  p.pads.some((pad, i) => {
    const path = p.library.find((e) => e.id === pad.sample)?.path;
    return !!path && /^resample-/.test(basename(path)) && pad.sample !== base.pads[i]?.sample;
  });

export const song: Lesson = {
  id: "song",
  title: "Build a song",
  learn: "parts, mutes, mute groups, SONG, a WAV, resample",
  intro: [
    "Turn one beat into a song: a second part made from a copy, mutes for a breakdown, the parts chained in SONG, a WAV of the whole song, and a part resampled onto a pad.",
    "The lesson opens a new project with the Basic Kit and a two-bar beat already in SEQ 1: kick on `z`, snare on `x`, hi-hats on `c`.",
  ],
  finish: ["You built, played, exported and resampled a song."],
  setup(state) {
    state.project = kitSamples(state, "Basic Kit") ?? state.project;
    state.project.sequences[0].events = startingBeat();
  },
  steps: () => [
    {
      id: "copy",
      mode: "SEQ",
      title: "Copy SEQ 1 to SEQ 2",
      say: "A song is made of parts, each a sequence. Start part two as a copy of part one: SHIFT+ERASE is COPY.",
      keys: [`${key("seq", 1)} SEQ, ${shiftKey("erase")} COPY`, "x picks SEQ 2", `${key("erase")} ERASE copies`],
      line: `${key("seq", 1)} SEQ · ${shiftKey("erase")} COPY · x picks SEQ 2 · ${key("erase")} copies`,
      done: (s) => s.project.sequences.some((q, i) => i > 0 && q.events.length > 0 && JSON.stringify(q.events) === JSON.stringify(s.project.sequences[0].events)),
    },
    {
      id: "vary",
      mode: "SEQ",
      title: "Change SEQ 2",
      say: "Make part two different: pick SEQ 2 and overdub claps on top. Now there are two parts that differ.",
      keys: [`x picks SEQ 2, ${key("seqrecord", 1)}`, "space, tap v (clap)", `${key("stop")} stops`],
      line: `x picks SEQ 2 · ${key("seqrecord", 1)} · space · tap v claps · ${key("stop")} stop`,
      done: (s) => !s.playing && parts(s.project) >= 2,
    },
    {
      id: "mute",
      mode: "SAMPLE",
      title: "Mute the hi-hats",
      say: "MUTE silences a pad without deleting its notes, for a breakdown. In mute mode pads mute; MUTE again leaves it.",
      keys: [`${key("mute")} MUTE mode, c mutes`, `${key("mute")} again leaves it`, `${shiftKey("mute")} UNMUTE ALL`],
      line: `${key("mute")} MUTE · c mutes the hi-hats · ${key("mute")} leaves · ${shiftKey("mute")} UNMUTE ALL`,
      done: (s) => s.project.pads.some((p) => p.mute),
    },
    {
      id: "group",
      mode: "SAMPLE",
      title: "Make a mute group",
      say: "Pads in one mute group cut each other off, like open and closed hi-hats. Put pads c and w in group 1.",
      keys: [`c, ${key("b2")} until PLAY`, `${knob("k2")} K2 MUTE GROUP 1`, "then w, and K2 again"],
      line: `c · ${key("b2")} until PLAY · ${knob("k2")} K2 MUTE GROUP 1 · w, K2 again`,
      done: (s) => {
        const groups = s.project.pads.map((p) => p.muteGroup).filter((g) => g > 0);
        return groups.some((g, i) => groups.indexOf(g) !== i);
      },
    },
    {
      id: "chain",
      mode: "SONG",
      title: "Chain the parts",
      say: "SONG plays sequences in a list, one after another. Make it part 1, part 2, part 1: a pad picks, B3 inserts.",
      keys: [`${shiftKey("pad12")} SONG (⇧PAD 12)`, `z ${key("b3")}, x ${key("b3")}, z ${key("b3")}`],
      line: `${shiftKey("pad12")} SONG · z ${key("b3")} · x ${key("b3")} · z ${key("b3")}: parts 1, 2, 1`,
      done: (s) => s.project.song.length >= 3 && new Set(s.project.song).size >= 2,
    },
    {
      id: "play",
      mode: "SONG",
      title: "Play the song",
      say: "PLAY in SONG plays the whole list from the top. Listen for the parts changing.",
      keys: [`${key("play")} plays the song`, `${key("stop")} stops`],
      line: `in SONG: ${key("play")} plays the song from the top · ${key("stop")} stops`,
      done: (s) => s.playChain,
    },
    {
      id: "export",
      mode: "SONG",
      title: "Export a WAV",
      say: "Export renders the song to a WAV file, a normal audio file any player or other app can open.",
      keys: [`${key("b1")} EXPORT, ${key("b2")} AUDIO`, "type a name, ⏎"],
      line: `in SONG: ${key("b1")} EXPORT · ${key("b2")} AUDIO · type a name · ⏎ writes it`,
      done: (s) => s.guide.exported !== null,
    },
    {
      id: "resample",
      mode: "RESAMPLE",
      title: "Resample a part",
      say: "Resampling records the app's own sound onto a pad. RESAMPLE renders a sequence: a whole part on one pad.",
      keys: [`${shiftKey("pad11")} RESAMPLE (⇧PAD 11)`, "4 puts it on pad 16"],
      line: `${shiftKey("pad11")} RESAMPLE (SHIFT+PAD 11) · 4 renders the sequence onto pad 16`,
      done: (s, ctx) => resampled(s.project, ctx.base),
    },
  ],
};
