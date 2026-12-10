import { createTestApp, split, type Rect } from "tui";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { RECORD_DIR, link } from "./ctx.ts";
import { syncEngine } from "./edit.ts";
import { onKey } from "./keys.ts";
import { curSequence, globalPad, makeState, padAt } from "./state.ts";
import { mirrorTransport } from "./transport.ts";
import { view } from "./view.ts";

export async function smoke(): Promise<void> {
  const state = makeState();
  await link.start({ mode: "inline", sink: "null", manual: true });
  syncEngine(state);
  if (process.env.TERM_MPC_INTRO === "1") state.intro = true;
  const cols = Number(process.env.TERM_MPC_COLS) || 100;
  const rows = Number(process.env.TERM_MPC_ROWS) || 40; // tall enough for the chassis (and its sliders)
  const app = createTestApp({
    view: (frame) => view(state, frame),
    keys: (key) => onKey(state, key),
    mouse: true,
    columns: cols,
    rows,
  });
  const host = link.host!;
  if (process.env.TERM_MPC_INTRO === "1") {
    if (process.env.TERM_MPC_DUMP_HELP) console.log(app.screen().join("\n") + "\n");
    app.press("x"); // dismiss the intro
  }
  if (process.env.TERM_MPC_BROWSE === "1") {
    app.press("o");
    app.settle();
    if (process.env.TERM_MPC_DUMP_HELP) console.log(app.screen().join("\n") + "\n");
    app.press("escape"); // close the browser
  }
  // Hardware numbering: z is pad 1, drawn bottom-left; 1 is pad 13, top-left.
  app.press("z");
  const zCursor = state.cursor;
  app.press("1"); // pad 13 (the kick in the default kit)
  const oneCursor = state.cursor;
  const padRect = (i: number): Rect | undefined =>
    state.deviceHits.find((h) => h.id === `pad:${i}`)?.rect ?? state.padHits.find((h) => h.pad === i);
  const p1 = padRect(0);
  const p13 = padRect(12);
  const numbering = zCursor === 0 && oneCursor === 12 && !!p1 && !!p13 && p1.y > p13.y && p1.x === p13.x;
  // Engine round trip: the hit is a sounding voice with signal once rendered.
  host.render(512);
  const engineStatus = host.status.voices > 0 && host.status.peakL > 0 && host.status.sink === "null";
  app.press("f2"); // CHOP
  app.press("l"); // regions
  const chopScreen = app.screen().join("\n");
  app.press("f1"); // back to SAMPLE
  app.press("f4"); // SEQ
  app.press("enter"); // toggle a step
  app.press("."); // step cursor
  app.press("-"); // seq 1 -> wraps to 8
  app.press("=");
  const stepEvent = state.project.sequences[0].events.some((e) => e.pad === 12 && e.tick === 0);
  // The engine's sequencer: arm, play, hit a pad one beat in, and the hit comes back as an event.
  app.press("ctrl+r"); // SEQ RECORD arms
  host.render(256);
  const armed = host.status.armed && !host.status.playing;
  app.press("space"); // PLAY starts recording
  host.render(22050); // one beat at 120 BPM
  mirrorTransport(state);
  const playhead = state.playing && state.step === 4 && host.status.recording;
  app.press("z"); // pad 1
  host.render(256);
  app.settle();
  const recorded = curSequence(state).events.some((e) => e.pad === 0 && Math.abs(e.tick - 960) <= 12 && e.vel === 100);
  const seqScreen = app.screen().join("\n");
  app.press("space"); // stop
  host.render(256);
  mirrorTransport(state);
  const transport = armed && playhead && recorded && !state.playing && !host.status.playing;
  if (!transport) console.log("transport:", { armed, playhead, recorded, step: state.step });
  app.press("f5"); // SONG
  app.press("right"); // pick SEQ 2, which now holds the recorded hit
  app.press("enter"); // add it
  app.press("enter"); // and again, after it
  const songScreen = app.screen().join("\n");
  app.press("ctrl+n"); // export the song as a new sequence
  const free = state.project.sequences.findIndex((s, i) => i > 1 && s.events.length > 0);
  const songSeq = state.project.song.join() === "1,1" && free >= 0 && state.project.sequences[free].bars === 2 * state.project.sequences[1].bars;
  app.press("ctrl+x"); // export the song as audio (offline render in a worker)
  for (let i = 0; i < 100 && !/exported|failed/.test(state.status); i++) await new Promise((r) => setTimeout(r, 50));
  const exported = /song exported to .*\.wav/.test(state.status) && readdirSync(RECORD_DIR).some((f) => f.startsWith("song-"));
  if (!songSeq || !exported) console.log("song export:", { songSeq, exported, status: state.status });
  app.press("f3"); // RECORD
  app.press("ctrl+t"); // input self-test (no-op in smoke)
  app.press("i"); // input picker — first row is SYSTEM AUDIO
  app.press("enter"); // choose SYSTEM → resolves to a loopback device
  app.press("enter"); // record into the selected pad (smoke-blocked)
  const recScreen = app.screen().join("\n");
  if (process.env.TERM_MPC_DUMP) {
    const which = process.env.TERM_MPC_DUMP.split(",");
    for (const [name, value] of [
      ["chop", chopScreen],
      ["seq", seqScreen],
      ["song", songScreen],
      ["record", recScreen],
    ] as const) {
      if (which.includes(name)) console.log(`===== ${name.toUpperCase()} =====\n${value}\n`);
    }
  }
  app.press("f1");
  // --- drag test: press inside K1's track and drag to the far end ---
  let dragFlag = false;
  const knobRect = state.deviceHits.find((h) => h.id === "knob0")?.rect;
  if (knobRect) {
    const cur = padAt(state, state.cursor);
    const before = cur.start;
    const cy = knobRect.y + 1;
    const x1 = knobRect.x + 1;
    const x2 = knobRect.x + knobRect.columns - 2;
    app.input(`\x1b[<0;${x1 + 1};${cy + 1} M`); // press
    app.input(`\x1b[<32;${x2 + 1};${cy + 1} M`); // drag to the end
    app.input(`\x1b[<0;${x2 + 1};${cy + 1} m`); // release
    app.settle();
    dragFlag = cur.start > before + 0.05;
    cur.start = 0; // leave the kit clean for the rest of the run
  }
  app.press("tab");
  app.press("]");
  app.press("p"); // knob page
  app.press("?");
  const help = app.screen().join("\n");
  if (process.env.TERM_MPC_DUMP_HELP) console.log(help + "\n");
  app.press("x");
  const loc = app.find("KICK") ?? app.find("SNARE");
  if (loc) app.click(loc.x + 2, loc.y);
  app.press("h"); // note on for the selected pad
  const noteOnFlag = padAt(state, state.cursor).noteOn;
  app.press("u"); // reverse
  const reverseFlag = padAt(state, state.cursor).reverse;
  const screen = app.screen();
  console.log(screen.join("\n"));
  const joined = screen.join("\n");
  app.press("6"); // 16 Levels: one source sample ramped across the pads
  const sixteenFlag = state.project.sixteenLevels.on;
  if (process.env.TERM_MPC_SIXTEEN === "1") console.log(app.screen().join("\n") + "\n");
  app.press("6");
  // PAD BANK: k steps A -> B; bank B starts empty; SHIFT+bank goes back.
  app.press("k");
  const bankB = state.bank === 1 && app.screen().join("\n").includes("BANK B");
  app.press("z");
  const bPad = globalPad(state, state.cursor);
  host.render(512);
  const emptyBank = bPad === 16 && padAt(state, 0).sample === null;
  for (let i = 0; i < 7; i++) app.press("k");
  const bankWrap = state.bank === 0;
  // Less-travelled edits: none may throw, and undo/redo round-trips the project.
  app.press("1");
  app.press("f4");
  for (let k = 0; k < 3; k++) app.press("tab"), app.press("["); // BPM, swing, length
  const edited = state.project.bpm === 119 && curSequence(state).bars === 1;
  app.press("enter"); // a step to clear
  app.press("delete"); // clear the sequence
  const cleared = curSequence(state).events.length === 0;
  app.press("ctrl+z");
  const undone = curSequence(state).events.length > 0;
  app.press("ctrl+y");
  app.press("f1");
  app.press("n"); // next library sound
  app.press("backspace"); // reset pad
  app.press("m");
  app.press("t");
  app.press("t");
  app.press("f3");
  app.press("l");
  app.press("f1");
  app.press("6");
  app.press("tab");
  app.press("]");
  app.press("6");
  // Metronome while playing, chop by threshold, song erase, a browsed file.
  app.press("f4");
  app.press("space");
  app.settle();
  app.press("space");
  app.press("f2");
  app.press("]"); // K1 TYPE: regions -> threshold
  app.press("tab");
  app.press("]"); // K2: threshold up
  const thresholdChop = state.chopType === "threshold";
  app.press("f5");
  app.press("enter");
  app.press("backspace");
  app.press("delete");
  const songCleared = state.project.song.length === 0;
  app.press("f1");
  app.press("o");
  app.press("down");
  app.press("enter");
  const browsed = padAt(state, state.cursor).sample !== null && state.project.library.length >= 4;
  // The LEVEL fader and MAIN volume follow a drag.
  let sliders = true;
  for (const id of ["fader", "mainvolume"]) {
    const r = state.deviceHits.find((h) => h.id === id)?.rect;
    if (!r) continue; // the compact layout has no sliders
    const before = id === "fader" ? padAt(state, state.cursor).volumeDb : state.project.mainVolume;
    app.input(`\x1b[<0;${r.x + 2};${r.y + r.rows} M`);
    app.input(`\x1b[<0;${r.x + 2};${r.y + r.rows} m`);
    app.settle();
    const now = id === "fader" ? padAt(state, state.cursor).volumeDb : state.project.mainVolume;
    sliders &&= now !== before;
  }
  state.project.mainVolume = 1;
  host.render(512);
  const extras =
    edited &&
    cleared &&
    undone &&
    state.project.metronome === "on" &&
    state.project.record.length === "seq" &&
    thresholdChop &&
    songCleared &&
    browsed &&
    sliders;
  if (!extras) console.log("extras:", { edited, cleared, undone, thresholdChop, songCleared, browsed, sliders });
  const found = {
    title: joined.includes("term-mpc"),
    modes: joined.includes("SAMPLE") && joined.includes("SEQ") && joined.includes("CHOP"),
    waveform: chopScreen.includes("slices"),
    seq: seqScreen.includes("steps") && stepEvent,
    transport,
    song: songScreen.includes("parts") && songSeq && exported,
    record: recScreen.includes("record"),
    system: recScreen.includes("system"),
    noteOn: noteOnFlag,
    reverse: reverseFlag,
    sixteen: sixteenFlag,
    drag: dragFlag,
    help: help.includes("HELP"),
    pads: joined.includes("KICK"),
    numbering,
    engine: engineStatus,
    banks: bankB && emptyBank && bankWrap,
    extras,
  };
  await link.close();
  console.log("SMOKE:", JSON.stringify(found));
  if (!Object.values(found).every(Boolean)) process.exitCode = 1;
}
