// Controls the headless smoke does not reach: each press goes through the
// binding table and the screen that owns it, as a key or a click would.
import "./testenv.ts";
import assert from "node:assert";
import { test } from "node:test";
import { createTestApp } from "tui";

const { pressControl, turnControl } = await import("./controls.ts");
const { padViews } = await import("./padview.ts");
const { makeState } = await import("./state.ts");
const { repeatDivisions } = await import("./transport.ts");
const { inputShown, view } = await import("./view.ts");
const { sui } = await import("./screens/sample-state.ts");

type S = ReturnType<typeof makeState>;
const on = (mode: S["mode"]): S => {
  const state = makeState();
  state.mode = mode;
  return state;
};

test("SHIFT+MUTE unmutes every pad", () => {
  const state = makeState();
  state.project.pads[0].mute = true;
  state.project.pads[40].mute = true;
  pressControl(state, "mute", { shift: true });
  assert.ok(state.project.pads.every((p) => !p.mute));
});

test("a new pad chops by Threshold", () => {
  assert.strictEqual(makeState().project.pads[0].chop.type, "threshold");
});

test("Sample Mode lights the Note On and Reverse icons for the selected pad", () => {
  const state = makeState();
  // The four icons are always drawn, dim until their state is on.
  const lit = (icon: string) => {
    const app = createTestApp({ view: (frame) => view(state, frame), columns: 100, rows: 40 });
    const at = app.find(`[${icon}]`);
    assert.ok(at, `${icon} drawn`);
    const cell = app.cell(at.x + 1, at.y);
    return cell.bold && !cell.dim;
  };
  assert.ok(!lit("♪") && !lit("◀"));
  pressControl(state, "chop", { shift: true });
  pressControl(state, "loop", { shift: true });
  assert.ok(lit("♪"), "Note On");
  assert.ok(lit("◀"), "Reverse");
});

test("Sequence pads with events are lit, empty ones grey", () => {
  const state = on("seq");
  state.project.sequences[2].events = [{ tick: 0, pad: 0, vel: 100, dur: 240 }];
  const { pads } = padViews(state);
  assert.notStrictEqual(pads[2].color, 8);
  assert.strictEqual(pads[5].color, 8);
});

test("Step Edit: -/+ step between the events on the current step", () => {
  const state = on("stepedit");
  state.project.sequences[state.curSeq].events = [
    { tick: 0, pad: 0, vel: 100, dur: 240 },
    { tick: 0, pad: 1, vel: 90, dur: 240 },
  ];
  state.seqUi.stepTick = 0;
  pressControl(state, "plus");
  const first = state.seqUi.sel;
  pressControl(state, "plus");
  assert.notStrictEqual(state.seqUi.sel, first);
  pressControl(state, "minus");
  assert.strictEqual(state.seqUi.sel, first);
});

test("Song: -/+ and the encoder browse the list; B1 in the export menu cancels", () => {
  const state = on("song");
  state.project.song = [0, 1, 2];
  state.songCursor = 0;
  pressControl(state, "plus");
  pressControl(state, "plus");
  assert.strictEqual(state.songCursor, 2);
  pressControl(state, "minus");
  assert.strictEqual(state.songCursor, 1);
  turnControl(state, "encoder", -1);
  assert.strictEqual(state.songCursor, 0);
  pressControl(state, "b1");
  assert.strictEqual(state.seqUi.exportStage, "menu");
  pressControl(state, "b1");
  assert.strictEqual(state.seqUi.exportStage, "none");
  assert.strictEqual(state.mode, "song");
});

test("Knob FX: B2 puts every pad through the effect, B3 bypasses it", () => {
  const state = on("knobfx");
  state.project.knobFx.on = true;
  pressControl(state, "b2");
  assert.ok(state.project.knobFx.pads.every(Boolean));
  pressControl(state, "b3");
  assert.strictEqual(state.project.knobFx.bypass, true);
  pressControl(state, "b3");
  assert.strictEqual(state.project.knobFx.bypass, false);
});

test("FX SELECT: -/+ browse the effect list", () => {
  const state = on("fxselect");
  const at = state.fx.listCursor;
  pressControl(state, "plus");
  assert.strictEqual(state.fx.listCursor, at + 1);
  pressControl(state, "minus");
  assert.strictEqual(state.fx.listCursor, at);
});

test("Compressor K2 sets Release; Flex Beat K3 sets Mix", () => {
  const comp = on("compressor");
  const release = comp.project.compressor.release;
  turnControl(comp, "k2", 5);
  assert.ok(comp.project.compressor.release > release);
  const flex = on("flexbeat");
  const mix = flex.project.flexBeat.mix;
  turnControl(flex, "k3", -5);
  assert.ok(flex.project.flexBeat.mix < mix);
});

test("NOTE REPEAT: B1-B3 pick the division, SHIFT gives triplets", () => {
  const state = makeState();
  pressControl(state, "noterepeat");
  assert.strictEqual(state.noteRepeat, true);
  const [b1, , b3] = repeatDivisions(state, false);
  pressControl(state, "b1");
  assert.strictEqual(state.nrDivision, b1);
  pressControl(state, "b3");
  assert.strictEqual(state.nrDivision, b3);
  pressControl(state, "b2", { shift: true });
  assert.strictEqual(state.nrDivision, `${repeatDivisions(state, false)[1]}T`);
  pressControl(state, "noterepeat");
  assert.strictEqual(state.noteRepeat, false);
});

test("TAP TEMPO sets the tempo from the taps; a quick second STOP stops all audio", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100_000 });
  const state = makeState();
  for (let i = 0; i < 4; i++) {
    pressControl(state, "taptempo");
    t.mock.timers.tick(400);
  }
  assert.strictEqual(state.project.bpm, 150);
  pressControl(state, "stop");
  assert.doesNotMatch(state.status, /all audio/);
  t.mock.timers.tick(200);
  pressControl(state, "stop");
  assert.match(state.status, /all audio off/);
  t.mock.timers.tick(1000);
  pressControl(state, "stop");
  assert.doesNotMatch(state.status, /all audio/);
});

test("MIDI Config: B1 NO keeps the settings", () => {
  const state = on("midiconfig");
  state.project.takeover.params = "instant";
  for (let i = 0; i < 3; i++) turnControl(state, "encoder", 1);
  pressControl(state, "encoder");
  assert.strictEqual(state.fx.confirm, "settings");
  pressControl(state, "b1");
  assert.strictEqual(state.fx.confirm, null);
  assert.strictEqual(state.project.takeover.params, "instant");
});

test("CHOP: SHIFT+K1 and SHIFT+K2 zoom on the slice Start and End", () => {
  const state = makeState();
  pressControl(state, "chop");
  assert.strictEqual(state.mode, "chop");
  turnControl(state, "k1", 3, { shift: true });
  assert.ok(sui(state).zoom > 0);
  assert.strictEqual(sui(state).zoomAt, "sliceStart");
  turnControl(state, "k2", 3, { shift: true });
  assert.strictEqual(sui(state).zoomAt, "sliceEnd");
});

test("the input meter replaces the output meters in Sample Record and Input Config only", () => {
  const state = makeState();
  assert.strictEqual(inputShown(state), false);
  pressControl(state, "samplerecord");
  assert.strictEqual(inputShown(state), true);
  state.mode = "inputconfig";
  assert.strictEqual(inputShown(state), true);
  state.mode = "seq";
  assert.strictEqual(inputShown(state), false);
});
