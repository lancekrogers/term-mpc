// What the pads show and what ERASE/MUTE + pad do on screens whose pads are not samples.
import "./testenv.ts";
import assert from "node:assert";
import { test } from "node:test";

const { pressControl } = await import("./controls.ts");
const { padViews } = await import("./padview.ts");
const { makeState } = await import("./state.ts");

test("MUTE mode lights every pad: muted red, unmuted yellow, on any screen", () => {
  for (const mode of ["sample", "seq", "padfx"] as const) {
    const state = makeState();
    state.mode = mode;
    state.project.pads[1].mute = true;
    pressControl(state, "mute");
    const { pads } = padViews(state);
    assert.strictEqual(pads[1].color, 9, mode);
    assert.strictEqual(pads[0].color, 11, mode);
    assert.ok(pads[0].flash === 1 && pads[1].flash === 1, mode);
    pressControl(state, "pad1");
    assert.strictEqual(state.project.pads[0].mute, true, `${mode}: a pad mutes`);
    pressControl(state, "mute");
    assert.notStrictEqual(padViews(state).pads[0].color, 11, `${mode}: mute mode off`);
  }
});

test("ERASE + pad leaves the sample alone where the pad shows an effect, a sequence pick or a song pick", () => {
  for (const mode of ["padfx", "flexbeat", "song", "timecorrect"] as const) {
    const state = makeState();
    state.mode = mode;
    const sample = state.project.pads[0].sample;
    pressControl(state, "erase");
    pressControl(state, "pad1");
    assert.strictEqual(state.project.pads[0].sample, sample, mode);
    assert.match(state.status, /does nothing/, mode);
  }
  const state = makeState();
  pressControl(state, "erase");
  pressControl(state, "pad1");
  assert.strictEqual(state.project.pads[0].sample, null, "Sample Mode: the sample goes");
});

test("the chassis and the compact console read the same pad view: sequences, effects, picks", () => {
  const state = makeState();
  state.mode = "seq";
  state.project.sequences[0].events = [{ tick: 0, pad: 0, vel: 100, dur: 240 }];
  let { pads, cursor } = padViews(state);
  assert.strictEqual(pads[0].name, "S1");
  assert.ok(pads[0].used && !pads[1].used);
  assert.strictEqual(cursor, 0);
  state.mode = "padfx";
  ({ pads } = padViews(state));
  assert.ok(pads.every((p) => !p.muted && !p.loop && p.level === 1), "effect pads drop the sample tags");
  state.mode = "knobfx";
  state.project.pads[0].mute = true;
  ({ pads } = padViews(state));
  assert.ok(pads[0].muted, "the Knob FX mask keeps the sample tags");
});

test("PAD BANK steps banks, SHIFT+PAD BANK goes back, held PAD BANK + pad 1-8 jumps", () => {
  const state = makeState();
  pressControl(state, "padbank");
  assert.strictEqual(state.bank, 1);
  pressControl(state, "padbank", { shift: true });
  pressControl(state, "padbank", { shift: true });
  assert.strictEqual(state.bank, 7, "back past A wraps to H");
  pressControl(state, "padbank", { by: "mouse" });
  pressControl(state, "pad6");
  assert.strictEqual(state.bank, 5, "held + pad 6 jumps to F");
});

test("SAMPLE held + pad selects it without playing", () => {
  const state = makeState();
  state.lastVel = 0;
  pressControl(state, "sample", { by: "mouse" });
  pressControl(state, "pad3");
  assert.strictEqual(state.cursor, 2);
  assert.strictEqual(state.lastVel, 0, "nothing was triggered");
  assert.strictEqual(state.flash[2].value, 0);
});
