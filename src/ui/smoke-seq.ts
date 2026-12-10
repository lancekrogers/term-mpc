// Smoke checks for the Sequence, Step Edit, Time Correct and Song screens,
// driven headless against the inline engine the main smoke started.
import { createTestApp } from "tui";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { RECORD_DIR, link } from "./ctx.ts";
import { syncEngine } from "./edit.ts";
import { onKey } from "./keys.ts";
import { legendLine } from "./legend.ts";
import { nameEntryText } from "./nameentry.ts";
import { makeState } from "./state.ts";
import { mirrorTransport } from "./transport.ts";
import { view } from "./view.ts";

const BEAT = 22050; // frames per beat at 120 BPM

export async function seqChecks(cols: number, rows: number): Promise<Record<string, boolean>> {
  const state = makeState();
  syncEngine(state);
  const app = createTestApp({
    view: (frame) => view(state, frame),
    keys: (key, frame) => onKey(state, key, frame),
    mouse: true,
    heldKeys: true,
    columns: cols,
    rows,
  });
  state.clock = () => app.frame.time;
  const host = link.host!;
  const letGo = () => app.advance(600);
  const render = (frames: number) => {
    host.render(frames);
    mirrorTransport(state);
  };
  const screen = () => {
    app.resize(cols, rows); // draws everything again, engine edits included
    return app.screen().join("\n");
  };
  const dumps: [string, string][] = [];
  const seq = (i: number) => state.project.sequences[i];
  const log = (name: string, ok: boolean, detail: unknown) => {
    if (!ok) console.log(`${name}:`, detail);
    return ok;
  };

  app.press("."); // whatever the engine was doing stops
  render(256);

  // Sequence Mode: pad 3 picks SEQ 3; the pads show sequences.
  app.press("f2");
  letGo();
  app.press("c");
  render(256);
  const seqPads = log("seqPads", state.mode === "seq" && state.curSeq === 2 && host.status.sequence === 2 && /S16/.test(screen()), {
    mode: state.mode,
    cur: state.curSeq,
    engine: host.status.sequence,
  });

  // Sample/Seq: SEQ held + SAMPLE keeps the display while pads play samples; SEQ alone leaves.
  app.press("f2");
  app.press("f1");
  const inSampleSeq = state.mode === "seq" && state.seqUi.sampleSeq;
  letGo(); // a pad with SAMPLE still held would only select
  app.press("z");
  const played = state.curSeq === 2 && state.lastVel > 0 && /SAMPLE\/SEQ/.test(screen());
  letGo();
  app.press("f2");
  const sampleSeq = log("sampleSeq", inSampleSeq && played && !state.seqUi.sampleSeq && state.mode === "seq", { inSampleSeq, played });

  // B3 Rec Quantize, SEQ RECORD, PLAY: two pad hits land in the playing sequence.
  app.press("9");
  const quantize = state.project.recQuantize;
  app.press("f10");
  render(256);
  app.press("space");
  render(BEAT);
  app.press("z"); // pad 1 on beat 2
  render(BEAT);
  app.press("x"); // pad 2 on beat 3
  render(256);
  const take = seq(2).events.map((e) => [e.pad, e.tick]);
  const recordTwo = log(
    "recordTwo",
    quantize && host.status.recording && JSON.stringify(take) === JSON.stringify([[0, 960], [1, 1920]]),
    { take, quantize, recording: host.status.recording },
  );
  // B3's Rec Quant tab is drawn either way; on, it is highlighted.
  const recQuantLit = () => {
    const at = app.find("Rec Quant");
    return !!at && app.cell(at.x, at.y).bg !== app.cell(at.x - 3, at.y).bg;
  };
  const seqView = screen();
  dumps.push(["sequence", seqView]);
  // Pad lanes appear when the display has room beyond the hardware's rows (100x40, not 123x36 or 80x24).
  const lanes = cols >= 100 && rows >= 40 ? /A01/.test(seqView) && /A02/.test(seqView) : true;
  const overview = log("overview", lanes && /Seq A03/.test(seqView) && /● REC/.test(seqView) && recQuantLit() && /\d+ Bars/.test(seqView), seqView);
  app.press("space"); // stop
  render(256);

  // ENCODER: the playhead by a beat, SHIFT by Q (stopped, it stays where STOP left it).
  const len = 2 * 3840;
  const from = host.status.tick;
  app.press("right");
  render(256);
  const byBeat = host.status.tick;
  letGo();
  for (let i = 0; i < 100 && app.frame.animating; i++) app.advance(50); // pad flashes settle: nothing asks for frames now
  const quiet = !state.playing && !state.seqRecord && !app.frame.animating;
  app.press("shift+right");
  render(256);
  const at = host.status.tick;
  app.advance(50); // the next frame shows where the engine put it, with no forced redraw
  const pos = `${String(Math.floor(at / 3840) + 1).padStart(3, "0")} . ${String(Math.floor((at % 3840) / 960) + 1).padStart(2, "0")} . ${String(at % 960).padStart(3, "0")}`;
  const shown = app.screen().join("\n").includes(pos);
  const playhead = log("playhead", quiet && byBeat === (from + 960) % len && at === (from + 1200) % len && shown, { quiet, from, byBeat, at, shown });

  // K1/K2/K3 and their SHIFT pages.
  app.press("Y"); // SHIFT+K1: 2 -> 3 bars
  const anyLen = seq(2).bars === 3;
  app.press("h"); // K1: down a step to 2
  app.press("I"); // SHIFT+K3: metronome volume
  app.press("U"); // SHIFT+K2: time signature 4/4 -> 5/4
  const sig = state.project.timeSig.join("/");
  app.press("J"); // back to 4/4
  const knobs = log("knobs", anyLen && seq(2).bars === 2 && state.project.metroVolume === 0.55 && sig === "5/4" && state.project.timeSig.join("/") === "4/4", {
    anyLen,
    bars: seq(2).bars,
    metro: state.project.metroVolume,
    sig,
  });

  // B1 BPM window with decimals, B2 SEQ/GBL, TAP TEMPO + encoder.
  app.press("7");
  app.press("right");
  app.press("enter");
  app.press("right");
  const window = state.seqUi.bpmWindow && /BPM/.test(screen()) && /GBL · decimal/.test(screen());
  app.press("7");
  const fine = state.project.bpm === 121.1;
  app.press("8");
  const seqMode = state.project.bpmMode === "seq";
  app.press("8");
  app.press("t");
  app.press("right");
  letGo();
  const bpm = log("bpm", window && fine && seqMode && state.project.bpmMode === "gbl" && state.project.bpm === 122, { window, fine, seqMode, bpm: state.project.bpm });

  // SHIFT+COPY copies SEQ 3 to the tapped sequence pad 4.
  app.press("shift+backspace");
  app.press("v");
  app.press("backspace");
  const copied = seq(3).events.length === 2 && state.copy === null;
  // While playing, a picked sequence is queued for the end of the current one.
  app.press("space");
  render(256);
  app.press("v");
  render(256);
  const queued = state.curSeq === 2 && host.status.queued === 3 && /next Seq A04/.test(screen());
  // The queued pad (pad 4) blinks: filled on one 250 ms phase, not on the next; the playing pad stays filled.
  const fill = (id: string) => {
    const r = state.hits.find((h) => h.id === id)?.rect;
    return r ? String(app.cell(r.x + 1, r.y + 1).bg) : "";
  };
  const phases: [string, string][] = [];
  for (let i = 0; i < 2; i++) {
    app.advance(250);
    phases.push([fill("pad4"), fill("pad3")]);
  }
  const blinks = phases[0][0] !== phases[1][0] && phases[0][1] === phases[1][1] && phases[0][1] !== fill("pad5");
  if (!blinks) console.log("blink:", phases, fill("pad5"));
  render(2 * 4 * BEAT);
  const switched = state.curSeq === 3 && host.status.queued === -1;
  app.press(".");
  render(256);
  app.press("c");
  const copy = log("copy", copied && queued && switched && state.curSeq === 2, { copied, queued, switched });
  const queuedBlink = log("queuedBlink", queued && blinks, phases);

  // Step Edit (SHIFT+SEQ): step to beat 2, velocity, fader nudge, pad select, erase, ERASE+pad confirm.
  app.press("tab");
  app.press("f2");
  const opened = state.mode === "stepedit";
  for (let i = 0; i < 4; i++) app.press("right");
  const onStep = /A01/.test(screen());
  app.press("i"); // K3 velocity +5
  app.press("o"); // fader: 10 ticks later
  const nudged = seq(2).events.find((e) => e.pad === 0);
  for (let i = 0; i < 4; i++) app.press("right");
  app.press("x"); // pad 2 selects its event
  const picked = state.seqUi.sel >= 0 && seq(2).events[state.seqUi.sel]?.pad === 1;
  dumps.push(["stepedit", screen()]);
  app.press("9"); // B3 erases it
  const erased = seq(2).events.length === 1;
  app.press("backspace");
  app.press("z"); // ERASE + pad 1: asks first
  const asked = state.seqUi.confirm !== null && legendLine(state).includes("CANCEL") && /CONFIRM/.test(screen());
  dumps.push(["stepedit-confirm", screen()]);
  app.press("7"); // B1 cancels
  const kept = seq(2).events.length === 1;
  app.press("backspace");
  app.press("z");
  app.press("9"); // B3 Do It
  const gone = seq(2).events.length === 0;
  app.press("ctrl+z");
  app.press("ctrl+z");
  const stepEdit = log(
    "stepEdit",
    opened && onStep && nudged?.vel === 105 && nudged.tick === 970 && picked && erased && asked && kept && gone && seq(2).events.length === 2,
    { opened, onStep, nudged, picked, erased, asked, kept, gone, after: seq(2).events.length },
  );

  // Time Correct (SHIFT+PAD 14): pad 1 at Q 1/16 snaps 970 back to 960; undoable; B1 cancels.
  app.press("@");
  const tcOpen = state.mode === "timecorrect";
  app.press("z");
  dumps.push(["timecorrect", screen()]);
  app.press("9");
  const corrected = state.mode === "seq" && seq(2).events.find((e) => e.pad === 0)?.tick === 960;
  app.press("ctrl+z");
  const undone = seq(2).events.find((e) => e.pad === 0)?.tick === 970;
  app.press("ctrl+y");
  app.press("@");
  app.press("8"); // B2 all
  const all = state.seqUi.tcAll;
  app.press("7");
  const timeCorrect = log("timeCorrect", tcOpen && corrected && undone && all && state.mode === "seq" && seq(2).events[0].tick === 960, {
    tcOpen,
    corrected,
    undone,
    all,
  });

  // ERASE + fader: recorded volume automation goes after a B3 confirm.
  app.press("f10");
  app.press("space");
  render(BEAT);
  app.press("o"); // fader: pad volume, recorded as automation
  render(256);
  app.press("space");
  render(256);
  const recorded = seq(2).automation.some((a) => a.param === "volume");
  app.press("backspace");
  app.press("l");
  const confirm = state.seqUi.confirm !== null;
  app.press("9");
  const erasedAuto = !seq(2).automation.some((a) => a.param === "volume");
  app.press("backspace");
  app.press("k"); // ERASE + K3 here: RT swing is no pad parameter, and stays put
  const untouched = state.project.rtSwing === 50 && state.seqUi.confirm === null && /no automation/.test(state.status);
  const autoErase = log("autoErase", recorded && confirm && erasedAuto && untouched, { recorded, confirm, erasedAuto, untouched, swing: state.project.rtSwing });

  // Song: pads pick, B3 inserts, B2 removes, SHIFT+PLAY from the highlight, export to a sequence and to audio.
  app.press("R");
  app.press("c"); // SEQ 3
  app.press("9");
  app.press("9");
  app.press("9");
  app.press("left");
  app.press("8"); // three entries, one removed
  const listed = state.project.song.join() === "2,2" && /2 parts/.test(screen());
  app.press("P"); // SHIFT+PLAY: from the highlighted entry
  render(256);
  const fromHere = state.playChain && host.status.songPos === state.songCursor;
  app.press(".");
  render(256);
  dumps.push(["song", screen()]);
  app.press("7");
  app.press("9"); // export: a new sequence
  const made = state.project.sequences.findIndex((s, i) => i !== 2 && i !== 3 && s.events.length === 4 && s.bars === 4);
  app.press("7");
  app.press("8"); // export: audio, then the shared name entry
  const songAsked = state.mode === "nameentry" && nameEntryText(state) === "song" && /EXPORT SONG/.test(screen());
  app.type("ab"); // typing replaces the untouched "song"
  const named = songAsked && nameEntryText(state) === "ab";
  dumps.push(["song-name", screen()]);
  const target = join(RECORD_DIR, "ab.wav");
  const before = existsSync(target) ? readdirSync(RECORD_DIR).filter((f) => /^ab(-\d+)?\.wav$/.test(f)).length : 0;
  app.press("enter"); // Do It: back on the Song screen, rendering
  const progress = state.mode === "song" && /RENDER/.test(screen());
  for (let i = 0; i < 100 && state.seqUi.progress !== null; i++) await new Promise((r) => setTimeout(r, 50));
  const after = readdirSync(RECORD_DIR).filter((f) => /^ab(-\d+)?\.wav$/.test(f)).length;
  const song = log("song", listed && fromHere && made >= 0 && named && progress && after === before + 1 && /exported/.test(state.status), {
    listed,
    song: state.project.song,
    fromHere,
    made,
    named,
    progress,
    before,
    after,
    status: state.status,
  });

  const which = (process.env.TERM_MPC_DUMP ?? "").split(",");
  for (const [name, text] of dumps) if (which.includes(name) || which.includes("seqscreens")) console.log(`===== ${name.toUpperCase()} =====\n${text}\n`);
  return { seqPads, sampleSeq, recordTwo, overview, playhead, knobs, bpm, copy, queuedBlink, stepEdit, timeCorrect, autoErase, songScreens: song };
}
