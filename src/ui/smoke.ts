// TERM_MPC_SMOKE=1: drives the interface headless through every screen and
// prints a map of checks; exits 1 when any is false.
import { createTestApp, type Rect } from "tui";
import { readdirSync } from "node:fs";
import { BINDINGS, BY_ID, keyLabel } from "./bindings.ts";
import { PANEL_IDS } from "./chassis.ts";
import { RECORD_DIR, link } from "./ctx.ts";
import { syncEngine } from "./edit.ts";
import { onKey } from "./keys.ts";
import { projectChecks } from "./smoke-projects.ts";
import { guideSteps, offerGuide } from "./guide.ts";
import { helpRows, legendLine } from "./legend.ts";
import { newProject } from "../model.ts";
import { armed } from "./modifiers.ts";
import { type State, curSequence, globalPad, makeState, padAt } from "./state.ts";
import { mirrorTransport, watchMeters } from "./transport.ts";
import { sampleSmoke } from "./smoke-sample.ts";
import { fxSmoke } from "./smoke-fx.ts";
import { view } from "./view.ts";
import { seqChecks } from "./smoke-seq.ts";

type TestApp = ReturnType<typeof createTestApp>;

function makeApp(state: State, cols: number, rows: number): TestApp {
  const app = createTestApp({
    view: (frame) => view(state, frame),
    keys: (key, frame) => onKey(state, key, frame),
    mouse: true,
    heldKeys: true,
    columns: cols,
    rows,
  });
  state.clock = () => app.frame.time;
  return app;
}

/** Lets tui's held-key window (500 ms without key release reports) run out. */
function letGo(app: TestApp): void {
  app.advance(600);
}

const centre = (r: Rect) => ({ x: r.x + Math.floor(r.columns / 2), y: r.y + Math.floor(r.rows / 2) });

export async function smoke(): Promise<void> {
  const state = makeState();
  await link.start({ mode: "inline", sink: "null", manual: true });
  syncEngine(state);
  if (process.env.TERM_MPC_INTRO === "1") state.intro = true;
  const cols = Number(process.env.TERM_MPC_COLS) || 100;
  const rows = Number(process.env.TERM_MPC_ROWS) || 40; // tall enough for the chassis
  const app = makeApp(state, cols, rows);
  const host = link.host!;
  watchMeters(state, () => {});
  const chassis = cols >= 88 && rows >= 36;
  if (process.env.TERM_MPC_INTRO === "1") {
    if (process.env.TERM_MPC_DUMP_HELP) console.log(app.screen().join("\n") + "\n");
    app.press("x"); // dismiss the intro
  }
  // Hardware numbering: z is pad 1, drawn bottom-left; 1 is pad 13, top-left.
  app.press("z");
  const zCursor = state.cursor;
  app.press("1"); // pad 13 (the kick in the default kit)
  const oneCursor = state.cursor;
  const padRect = (i: number): Rect | undefined => state.hits.find((h) => h.id === `pad${i + 1}`)?.rect;
  const p1 = padRect(0);
  const p13 = padRect(12);
  const numbering = zCursor === 0 && oneCursor === 12 && !!p1 && !!p13 && p1.y > p13.y && p1.x === p13.x;
  // Engine round trip: the hit is a sounding voice with signal once rendered; the meters follow.
  host.render(512);
  const engineStatus = host.status.voices > 0 && host.status.peakL > 0 && host.status.sink === "null";
  app.press("escape"); // redraw with the meters
  // The bottom green LED of the L meter lights.
  const lr = app.find("L R");
  const meters = state.meters.l > 0 && (!chassis || (!!lr && app.cell(lr.x, lr.y - 1).text === "■" && app.cell(lr.x, lr.y - 1).bold));
  letGo(app);
  app.press("5"); // CHOP
  app.press("u"); // K2: more regions
  const chopScreen = app.screen().join("\n");
  app.press("f1"); // back to SAMPLE
  letGo(app);
  app.press("f2"); // SEQ
  letGo(app);
  app.press("x"); // pad 2 picks SEQ 2: the take below goes here
  const stepEvent = state.curSeq === 1;
  // The engine's sequencer: arm, play, hit a pad one beat in, and the hit comes back as an event.
  app.press("f10"); // SEQ RECORD arms
  host.render(256);
  const armedRec = host.status.armed && !host.status.playing;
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
  const transport = armedRec && playhead && recorded && !state.playing && !host.status.playing;
  if (!transport) console.log("transport:", { armedRec, playhead, recorded, step: state.step });
  letGo(app);
  app.press("R"); // SHIFT+PAD 12: SONG
  app.press("x"); // pad 2 picks SEQ 2, which now holds the recorded hit
  app.press("enter"); // insert it
  app.press("9"); // B3 inserts it again, after it
  const songScreen = app.screen().join("\n");
  app.press("7"); // B1 EXPORT
  app.press("9"); // B3: a new sequence
  const free = state.project.sequences.findIndex((s, i) => i !== 1 && s.events.length > 0);
  const songSeq = state.project.song.join() === "1,1" && free >= 0 && state.project.sequences[free].bars === 2 * state.project.sequences[1].bars;
  app.press("7"); // B1 EXPORT
  app.press("8"); // B2: audio (offline render in a worker), named
  app.press("enter"); // Do It in the name entry (digits type there)
  for (let i = 0; i < 100 && !/exported|failed/.test(state.status); i++) await new Promise((r) => setTimeout(r, 50));
  const exported = /song exported to .*\.wav/.test(state.status) && readdirSync(RECORD_DIR).some((f) => f.startsWith("song"));
  if (!songSeq || !exported) console.log("song export:", { songSeq, exported, status: state.status });
  app.press("f9"); // SAMPLE RECORD
  app.press("ctrl+t"); // input self-test (no-op in smoke)
  app.press("ctrl+d"); // the device picker, first row SYSTEM AUDIO
  app.press("enter"); // choose SYSTEM → resolves to a loopback device, shown as the SOURCE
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
  letGo(app);
  // --- drag test: press inside K1's track and drag to the far end ---
  let dragFlag = false;
  const knobRect = state.hits.find((h) => h.id === "k1")?.rect;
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
  } else {
    // The compact console has no K1 slider: the keys turn it.
    const cur = padAt(state, state.cursor);
    for (let i = 0; i < 8; i++) app.press("y");
    dragFlag = cur.start > 0.05;
    cur.start = 0;
  }
  app.press("y"); // K1 up
  app.press("8"); // B2: FX page
  app.press("?");
  const help = app.screen().join("\n");
  if (process.env.TERM_MPC_DUMP_HELP) console.log(help + "\n");
  // Help pages are generated from the binding table: every row is on one of them.
  const helpText: string[] = [];
  for (let page = 0; page < 20; page++) {
    helpText.push(app.screen().join("\n"));
    app.press("right");
  }
  app.press("x"); // closes the help
  const helpAll = helpText.join("\n");
  const helpFromTable =
    helpRows().length >= BINDINGS.length && BINDINGS.every((b) => helpAll.includes(b.label.slice(0, 13)) && (b.keys.length === 0 || helpAll.includes(keyLabel(b.keys[0]))));
  app.press("7"); // B1: TRIM page again
  const loc = app.find("KICK") ?? app.find("SNARE");
  if (loc) app.click(loc.x + 2, loc.y);
  letGo(app);
  app.press("%"); // SHIFT+CHOP: NOTE ON for the selected pad
  const noteOnFlag = padAt(state, state.cursor).noteOn;
  app.press("G"); // SHIFT+LOOP: REVERSE
  const reverseFlag = padAt(state, state.cursor).reverse;
  const screen = app.screen();
  console.log(screen.join("\n"));
  const joined = screen.join("\n");
  app.press("6"); // 16 Levels: one source sample ramped across the pads
  const sixteenFlag = state.project.sixteenLevels.on;
  if (process.env.TERM_MPC_SIXTEEN === "1") console.log(app.screen().join("\n") + "\n");
  app.press("6");
  // PAD BANK: b steps A -> B; bank B starts empty; SHIFT+PAD BANK goes back.
  app.press("b");
  // The panel draws the bank as one large letter (B); the compact header names it.
  const big = app.screen();
  const letterB = big.some((l, i) => {
    const at = l.indexOf("┌─╮");
    return at >= 0 && big[i + 1]?.slice(at, at + 3) === "├─┤" && big[i + 2]?.slice(at, at + 3) === "└─╯";
  });
  const bankB = state.bank === 1 && (chassis ? letterB : big.join("\n").includes("BANK B"));
  letGo(app);
  app.press("z");
  const bPad = globalPad(state, state.cursor);
  host.render(512);
  const emptyBank = bPad === 16 && padAt(state, 0).sample === null;
  for (let i = 0; i < 7; i++) {
    app.advance(100); // faster presses of one held button count as key repeat
    app.press("b");
  }
  const bankWrap = state.bank === 0;
  letGo(app);
  // Less-travelled edits: none may throw, and undo/redo round-trips the project.
  app.press("1");
  app.press("f2");
  letGo(app);
  app.press("h"); // K1: length down
  app.press("j"); // K2: Q coarser
  app.press("i"); // K3: RT swing up
  const edited = curSequence(state).bars === 1 && state.project.q === "1/8T" && state.project.rtSwing === 51;
  app.press("backspace"); // ERASE + pad 2: in SEQ, erases sequence 2
  app.press("x");
  const cleared = curSequence(state).events.length === 0;
  app.press("ctrl+z");
  const undone = curSequence(state).events.length > 0;
  app.press("ctrl+y");
  app.press("f1");
  app.press("T"); // SHIFT+TAP TEMPO: METRO
  app.press("t");
  app.advance(100);
  app.press("t");
  letGo(app);
  app.press("f9");
  app.press("u"); // K2: REC LENGTH SEQ
  app.press("f1");
  letGo(app);
  app.press("6");
  app.press("y"); // K1: 16 Levels TYPE
  app.press("6");
  // Metronome while playing, chop by threshold, song erase, a browsed file.
  app.press("f2");
  letGo(app);
  app.press("space");
  app.settle();
  app.press("space");
  app.press("f1"); // CHOP is dark in Sequence Mode
  app.press("5"); // CHOP
  for (let i = 0; i < 4; i++) app.press("k"); // K3 chop type back to THRESHOLD
  app.press("I"); // SHIFT+K3: threshold up, re-chopped
  const thresholdChop = padAt(state, state.chopSource).chop.on && padAt(state, state.chopSource).chop.type === "threshold";
  app.press("R"); // SONG
  app.press("enter");
  for (let i = 0; i < 4; i++) app.press("8"); // B2 removes entries
  const songCleared = state.project.song.length === 0;
  app.press("f1");
  letGo(app);
  app.press(";"); // SAMPLE SELECT
  app.press("down");
  app.press("enter");
  const browsed = padAt(state, state.cursor).sample !== null && state.project.library.length >= 4;
  // The fader and MAIN VOLUME follow a click.
  let sliders = true;
  for (const id of ["fader", "mainvolume"]) {
    const r = state.hits.find((h) => h.id === id)?.rect;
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
    edited && cleared && undone && state.project.metronome === "on" && state.project.record.length === "seq" && thresholdChop && songCleared && browsed && sliders;
  if (!extras) console.log("extras:", { edited, cleared, undone, thresholdChop, songCleared, browsed, sliders, metro: state.project.metronome });

  const legend = legendCheck(state, app);
  const fresh = await controlChecks(cols, rows, chassis);
  const found = {
    title: joined.includes("term-mpc"),
    modes: joined.includes("SAMPLE") && joined.includes("SEQ") && joined.includes("CHOP"),
    waveform: chopScreen.includes("slices"),
    seq: /\d+ Bars/.test(seqScreen) && stepEvent,
    transport,
    song: songScreen.includes("parts") && songSeq && exported,
    record: recScreen.includes("SAMPLE RECORD"),
    system: recScreen.includes("SYSTEM AUDIO"),
    noteOn: noteOnFlag,
    reverse: reverseFlag,
    sixteen: sixteenFlag,
    drag: dragFlag,
    help: help.includes("HELP") && helpFromTable,
    pads: joined.includes("KICK"),
    numbering,
    engine: engineStatus,
    banks: bankB && emptyBank && bankWrap,
    extras,
    meters,
    legend,
    guide: guideCheck(cols, rows),
    ...fresh,
    ...(await seqChecks(cols, rows)),
    ...(await sampleSmoke(cols, rows)),
    ...(await projectChecks(cols, rows)),
    ...(await fxSmoke(cols, rows)),
  };
  await link.close();
  console.log("SMOKE:", JSON.stringify(found));
  if (!Object.values(found).every(Boolean)) process.exitCode = 1;
}

/** The first-song guide on an empty project: drawn whole at this size, its keys go to the panel, ^G opens the lesson menu, whose first item hides it. */
function guideCheck(cols: number, rows: number): boolean {
  const state = makeState();
  state.project = newProject("Untitled");
  offerGuide(state);
  const app = makeApp(state, cols, rows);
  const step = guideSteps(state)[0];
  const shown = app.screen().join("\n");
  const whole = cols >= 88 && rows >= 36 ? step.how.every((h) => shown.includes(h)) && shown.includes("^N skip") : shown.includes(step.line);
  app.press("$");
  const panel = state.mode === "project";
  app.press("ctrl+g");
  const menu = state.guide.menu.open && app.screen().join("\n").includes("LESSONS");
  app.press("enter");
  const hidden = menu && !state.guide.open && !state.guide.menu.open && !app.screen().join("\n").includes("FIRST SONG");
  if (!(whole && panel && hidden)) console.log("guide:", { whole, panel, hidden });
  return whole && panel && hidden;
}

/** The bottom line names K1-K3 and B1-B3 with the keys from the table. */
function legendCheck(state: State, app: TestApp): boolean {
  app.press("escape");
  app.press("f1");
  app.settle();
  const line = legendLine(state);
  const shown = app.screen().join("\n");
  const ok = line.includes("y/h START") && line.includes("7 TRIM") && line.includes("8 TUNE") && shown.includes(line.slice(0, 30));
  if (!ok) console.log("legend:", line);
  return ok;
}

/** Fresh state: every panel control is in the table, drawn, and dispatches on a click (or its key). */
async function controlChecks(cols: number, rows: number, chassis: boolean): Promise<Record<string, boolean>> {
  const state = makeState();
  syncEngine(state);
  const app = makeApp(state, cols, rows);
  app.settle();
  const drawn = new Set(state.hits.map((h) => h.id));
  const table = PANEL_IDS.every((id) => BY_ID.has(id) && (BY_ID.get(id)!.keys.length > 0 || !!BY_ID.get(id)!.turn)) && (!chassis || (PANEL_IDS.every((id) => drawn.has(id)) && [...drawn].every((id) => PANEL_IDS.includes(id))));
  if (!table) console.log("table:", { missing: PANEL_IDS.filter((id) => !drawn.has(id)), extra: [...drawn].filter((id) => !PANEL_IDS.includes(id)) });

  const silent: string[] = [];
  for (const id of PANEL_IDS) {
    app.press("escape");
    app.press("escape");
    letGo(app);
    state.lastControl = null;
    const rect = state.hits.find((h) => h.id === id)?.rect;
    const b = BY_ID.get(id)!;
    if (rect) {
      const at = centre(rect);
      app.click(at.x, at.y);
    } else if (b.keys[0]) {
      app.press(b.keys[0]);
    } else if (b.turn) {
      app.press(b.turn.up[0]);
    }
    if (lastId(state) !== id) silent.push(id);
    if (armed(state, "mute")) app.press("m");
    if (state.noteRepeat) app.press("n");
    if (state.project.sixteenLevels.on) app.press("6");
    if (state.browsing) app.press("escape");
    if (state.playing) app.press(".");
    if (state.seqRecord) app.press("f10");
  }
  if (silent.length) console.log("clicks without a dispatch:", silent);
  return { table, clicks: silent.length === 0, ...(await behaviourChecks(cols, rows)) };
}

/** Fresh state: sticky SHIFT, SHIFT+pad, placeholders, ERASE, PAD BANK and the mouse. */
async function behaviourChecks(cols: number, rows: number): Promise<Record<string, boolean>> {
  const state = makeState();
  syncEngine(state);
  const app = makeApp(state, cols, rows);
  app.settle();

  // Sticky SHIFT: tab then a pad key runs the pad's SHIFT function once.
  app.press("escape");
  app.press("f1");
  letGo(app);
  app.press("tab");
  const shiftArmed = armed(state, "shift");
  app.press("z"); // SHIFT+PAD 1: FULL LEVEL
  const full = state.project.fullLevel && state.lastControl?.action === "fullLevel" && !armed(state, "shift");
  app.press("z"); // a plain hit now
  const plainAfter = state.lastControl?.action === "pad" && state.project.fullLevel;
  app.press("Z"); // the shifted key is SHIFT+pad too: FULL LEVEL off
  const shiftPad = shiftArmed && full && plainAfter && !state.project.fullLevel;
  if (!shiftPad) console.log("shiftPad:", { shiftArmed, full, plainAfter });

  // Every SHIFT+pad function dispatches to its own action.
  const shiftActions = BINDINGS.filter((b) => b.group === "pad").every((b, i) => {
    app.press("escape");
    app.press("escape");
    letGo(app);
    app.press(b.shiftKeys![0]);
    const ok = state.lastControl?.id === b.id && state.lastControl.action === b.shiftAction;
    if (!ok) console.log("shift pad", i + 1, state.lastControl);
    if (state.browsing || state.picking) app.press("escape");
    return ok;
  });
  app.press("escape");
  app.press("escape");
  app.press("f1");
  letGo(app);
  // SHIFT+PAD 5 opens the COMPRESSOR page.
  app.press("A");
  const placeholders = state.mode === "compressor" && app.screen().join("\n").includes("Attack");
  app.press("escape");
  letGo(app);

  // ERASE then a pad (stopped, SAMPLE) erases its sample; PAD BANK held + pad 3 jumps to bank C.
  app.press("backspace");
  app.press("x");
  const erased = padAt(state, 1).sample === null && !armed(state, "erase");
  app.press("b"); // A -> B, and held for a moment
  app.press("c"); // pad 3 while PAD BANK is held: bank C
  const jumped = state.bank === 2;
  letGo(app);
  app.press("b"); // C -> D
  letGo(app);
  app.press("c"); // PAD BANK let go: pad 3 plays
  const modifiers = erased && jumped && state.bank === 3 && state.lastControl?.action === "pad";
  if (!modifiers) console.log("modifiers:", { erased, jumped, bank: state.bank, last: state.lastControl });
  // PAD BANK held down with the mouse (any terminal) for as long as it takes: pad 2 jumps to bank B.
  let mouseHold = true;
  const pb = state.hits.find((h) => h.id === "padbank")?.rect;
  if (pb) {
    const at = centre(pb);
    app.input(`\x1b[<0;${at.x + 1};${at.y + 1}M`);
    app.advance(2000);
    app.press("x");
    const held = state.bank === 1 && armed(state, "padBank");
    app.input(`\x1b[<0;${at.x + 1};${at.y + 1}m`);
    mouseHold = held && !armed(state, "padBank");
    if (!mouseHold) console.log("mouse hold:", { bank: state.bank });
  }

  // Mouse: click height is velocity, a vertical drag is pressure, the wheel turns K1.
  let mouse = true;
  app.press("b");
  app.press("z"); // back to bank A with the kit
  letGo(app);
  const pad1 = state.hits.find((h) => h.id === "pad1")?.rect;
  if (pad1) {
    app.input(`\x1b[<0;${pad1.x + 2};${pad1.y + 1}M`); // top row of the pad
    const velTop = state.lastVel;
    app.input(`\x1b[<32;${pad1.x + 2};${pad1.y + pad1.rows}M`); // drag to the bottom
    const low = state.pressure.value;
    app.input(`\x1b[<32;${pad1.x + 2};${pad1.y + 1}M`); // and back to the top
    const high = state.pressure.value;
    app.input(`\x1b[<0;${pad1.x + 2};${pad1.y + 1}m`);
    mouse = velTop === 127 && low === 0 && high === 1 && state.pressure.pad === 0;
    if (!mouse) console.log("mouse:", { velTop, low, high });
  }
  const k1 = state.hits.find((h) => h.id === "k1")?.rect;
  if (k1) {
    const before = padAt(state, state.cursor).start;
    app.wheel(k1.x + 2, k1.y + 1, "up");
    mouse &&= padAt(state, state.cursor).start > before;
  }
  const encoder = state.hits.find((h) => h.id === "encoder")?.rect;
  if (encoder) {
    const before = padAt(state, state.cursor).start;
    app.wheel(encoder.x + 2, encoder.y + 1, "up"); // the encoder adjusts the selected parameter (K1 START)
    mouse &&= padAt(state, state.cursor).start > before;
  }
  return { shiftPad, shiftActions, placeholders, modifiers: modifiers && mouseHold, mouse };
}

const lastId = (state: State): string | undefined => state.lastControl?.id;
