import assert from "node:assert";
import { test } from "node:test";
import type { Takeover } from "../model.ts";
import type { State } from "./state.ts";
import { takeover, takeoverArrow, takeoverMode } from "./takeover.ts";
import { newFxUi } from "./fxstate.ts";

function host(params: Takeover, fader: Takeover = "pickup", knobFx: Takeover = "scaled", fxOn = false): State {
  return { project: { takeover: { params, fader, knobFx }, knobFx: { on: fxOn } }, fx: newFxUi() } as unknown as State;
}

/** A parameter the control drives, optionally snapping to `steps` positions. */
function param(start: number, steps = 0) {
  const p = { v: start };
  const apply = (v: number) => (p.v = steps ? Math.round(v * (steps - 1)) / (steps - 1) : v);
  return { p, apply };
}

/** Drags control `id` from `from` to `to` in small moves. */
function drag(state: State, id: string, from: number, to: number, p: { v: number }, apply: (v: number) => number, moves = 40): number[] {
  const seen: number[] = [];
  for (let i = 0; i <= moves; i++) {
    takeover(state, id, p.v, from + ((to - from) * i) / moves, apply);
    seen.push(p.v);
  }
  return seen;
}

test("takeover modes: fader, parameters, and Knob FX while it is on", () => {
  assert.strictEqual(takeoverMode(host("scaled", "instant"), "fader"), "instant");
  assert.strictEqual(takeoverMode(host("scaled", "instant"), "k2"), "scaled");
  assert.strictEqual(takeoverMode(host("scaled", "instant", "pickup", true), "k2"), "pickup");
});

test("a control never touched holds its parameter: the first drag moves it at once", () => {
  for (const mode of ["pickup", "scaled", "instant"] as const) {
    const state = host(mode);
    const { p, apply } = param(0.8);
    takeover(state, "k1", p.v, 0.2, apply);
    assert.strictEqual(p.v, 0.2, mode);
  }
});

test("Scaled: after keys moved the value, the drag closes the gap and meets it at the end of travel", () => {
  const state = host("scaled");
  const { p, apply } = param(0.5);
  takeover(state, "k1", p.v, 0.5, apply);
  p.v = 0.8; // keys moved it
  assert.strictEqual(takeoverArrow(state, "k1", p.v), "▶");
  const up = drag(state, "k1", 0.5, 1, p, apply);
  assert.ok(up.every((v, i) => i === 0 || v >= up[i - 1] - 0.02), "never moves backwards beyond the pickup tolerance");
  assert.ok(up[20] > 0.85 && up[20] < 0.95, `halfway: ${up[20]}`);
  assert.ok(Math.abs(p.v - 1) < 1e-9);
  assert.strictEqual(takeoverArrow(state, "k1", p.v), "", "caught up");
  p.v = 0.2;
  const down = drag(state, "k1", 1, 0, p, apply);
  assert.ok(down.every((v, i) => i === 0 || v <= down[i - 1] + 0.02));
  assert.ok(Math.abs(p.v) < 1e-9);
});

test("Scaled on a stepped parameter still moves with small drags", () => {
  const state = host("scaled");
  const { p, apply } = param(0, 8); // eight positions, like a bar-length or choice knob
  takeover(state, "k3", p.v, 0.1, apply);
  p.v = 4 / 7; // keys moved it
  const seen = drag(state, "k3", 0.1, 0.6, p, apply, 50);
  assert.ok(p.v > 4 / 7, `moved before the end of travel: ${seen.slice(-5)}`);
  const back = drag(state, "k3", 0.6, 0.2, p, apply, 50);
  assert.ok(back.at(-1)! < 4 / 7, "and back down");
});

test("Pickup: the fader waits until it crosses the value, then follows", () => {
  const state = host("scaled", "pickup");
  const { p, apply } = param(0.5);
  takeover(state, "fader", p.v, 0.1, apply);
  p.v = 0.6;
  assert.strictEqual(takeoverArrow(state, "fader", p.v), "▲");
  assert.strictEqual(takeover(state, "fader", p.v, 0.3, apply), false);
  assert.strictEqual(p.v, 0.6);
  assert.strictEqual(takeover(state, "fader", p.v, 0.7, apply), true);
  assert.strictEqual(p.v, 0.7);
  assert.strictEqual(takeoverArrow(state, "fader", p.v), "");
});

test("Instant: the value jumps to the control", () => {
  const state = host("instant");
  const { p, apply } = param(0.5);
  takeover(state, "k2", p.v, 0.5, apply);
  p.v = 0.9;
  assert.strictEqual(takeoverArrow(state, "k2", p.v), "", "instant never shows an arrow");
  takeover(state, "k2", p.v, 0.3, apply);
  assert.strictEqual(p.v, 0.3);
});
