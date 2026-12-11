// PAD FX: each pad engages one effect on the whole mix while held (pressure
// = amount); B1 latches. FLEX BEAT (SHIFT+PAD FX): pads pick a time effect.
import { text, type Frame, type Rect } from "tui";
import { FLEX_BEAT, FLEX_PADS, MAX_ACTIVE, PAD_FX } from "../../engine/fx/index.ts";
import { link } from "../ctx.ts";
import { MOUSE } from "../modifiers.ts";
import { C, type State, clamp } from "../state.ts";
import { drawParams, effectKnobs, fxBox, paramKnob } from "./fxparams.ts";
import type { PadPress, Screen } from "./types.ts";

const GREEN = 10;
const YELLOW = 11;
const GREY = 8;
const CYAN = 14;

/** Pressure of a click: the height inside the pad (velocity 27 at the bottom, 127 at the top). */
function clickPressure(hit: PadPress): number {
  return hit.heldKey === MOUSE ? clamp((hit.vel - 27) / 100, 0, 1) : 1;
}

function engage(state: State, local: number, hit: PadPress): boolean {
  const fx = state.fx;
  fx.padSel = local;
  const echo = link.fxEcho.padFx;
  const name = PAD_FX[local].name;
  if (echo.latched.includes(local) && !fx.held.has(local)) {
    link.padFxUnlatch(local);
    state.status = `${name} released`;
    return true;
  }
  const pressure = clickPressure(hit);
  link.padFxDown(local, pressure);
  if (hit.heldKey) fx.held.set(local, hit.heldKey);
  else link.padFxUp(local);
  state.status = `${name} ${Math.round(pressure * 100)}%${state.project.padFx.latch ? " · latched" : hit.heldKey === MOUSE ? " · drag up/down for more/less" : ""}`;
  return true;
}

function release(state: State, local: number): void {
  if (!state.fx.held.delete(local)) return;
  link.padFxUp(local);
}

export function releasePadFx(state: State, by?: string): void {
  for (const [pad, key] of [...state.fx.held]) if (by === undefined || key === by) release(state, pad);
}

function toggleLatch(state: State): void {
  const on = !state.project.padFx.latch;
  link.padFxLatch(state.project, on);
  state.status = on ? "LATCH on: effects stay on when let go · tap a latched pad to release it" : "LATCH off: every latched effect released";
}

function padFxKnobs(state: State) {
  const sel = state.fx.padSel;
  const project = state.project;
  return effectKnobs(state, PAD_FX[sel], project.padFx.params[sel], false, (i, v) => link.padFxParam(project, sel, i, v));
}

function padFxFace(state: State, local: number) {
  const echo = link.fxEcho.padFx;
  const on = echo.engaged.includes(local);
  const color = !on ? undefined : echo.latched.includes(local) ? YELLOW : echo.active.includes(local) ? GREEN : GREY;
  return { label: PAD_FX[local].name.toUpperCase(), lit: true, hot: on, color: color ?? C.text };
}

function drawPadFx(state: State, frame: Frame, rect: Rect): void {
  // Keys held down: the effect stays on until the key is let go (or tui's held window ends).
  for (const [pad, by] of [...state.fx.held]) {
    if (by === MOUSE) continue;
    if (frame.held(by)) frame.animate();
    else release(state, pad);
  }
  const inside = fxBox(frame, rect, "PAD FX");
  const sel = state.fx.padSel;
  const spec = PAD_FX[sel];
  const echo = link.fxEcho.padFx;
  const clip = (y: number): Rect => ({ x: inside.x + 1, y, columns: inside.columns - 2, rows: 1 });
  let y = inside.y;
  text(frame, inside.x + 1, y, `PAD ${sel + 1}  ${spec.name.toUpperCase()}`, { fg: C.accent, bold: true }, clip(y));
  const latch = state.project.padFx.latch ? "LATCH ON" : "latch off";
  text(frame, inside.x + inside.columns - latch.length - 2, y, latch, { fg: state.project.padFx.latch ? YELLOW : C.muted, bold: true }, clip(y));
  y = drawParams(frame, inside, y + 1, spec, state.project.padFx.params[sel], state.knobSel);
  if (y >= inside.y + inside.rows) return;
  const names = echo.engaged.map((p) => {
    const tag = echo.latched.includes(p) ? "L" : echo.active.includes(p) ? "●" : "○";
    return `${tag} ${PAD_FX[p].name}`;
  });
  const line = names.length ? `ON ${echo.active.length}/${MAX_ACTIVE}: ${names.join("  ")}` : `no effect on · up to ${MAX_ACTIVE} at once, the oldest is bypassed`;
  text(frame, inside.x + 1, y, line, { fg: names.length ? GREEN : C.muted }, clip(y));
  if (y + 1 < inside.y + inside.rows) {
    const hint = echo.engaged.length > MAX_ACTIVE ? "○ = bypassed until a newer one is let go" : "hold a pad: key = full, mouse height/drag = pressure";
    text(frame, inside.x + 1, y + 1, hint, { fg: C.faint }, clip(y + 1));
  }
}

export const padFxScreen: Screen = {
  id: "padfx",
  title: "PAD FX",
  draw: drawPadFx,
  knobs: padFxKnobs,
  buttons: (state) => [{ label: "LATCH", press: () => toggleLatch(state), active: state.project.padFx.latch }, null, null],
  encoder: {
    label: "effect",
    turn: (state, dir) => {
      state.fx.padSel = (state.fx.padSel + dir + 16) % 16;
      state.status = `edit ${PAD_FX[state.fx.padSel].name} (pad ${state.fx.padSel + 1})`;
    },
  },
  pad: engage,
  padRole: () => "hold to apply that pad's effect",
  padLook: padFxFace,
  pressure: (state, local, value) => {
    if (state.fx.held.get(local) === MOUSE) link.padFxPressure(local, value);
  },
  mouseUp: (state) => releasePadFx(state, MOUSE),
  enter: (state) => {
    state.status = "PAD FX: hold pads for effects on the mix · B1 latch · K1-K3 edit the last one";
  },
  leave: (state) => releasePadFx(state),
};

// ---------------------------------------------------------------------------
// Flex Beat
// ---------------------------------------------------------------------------

function flexValues(state: State): number[] {
  const f = state.project.flexBeat;
  return [f.mode === "loop" ? 1 : 0, 0, f.mix];
}

function flexKnobs(state: State) {
  const project = state.project;
  const all = flexValues(state);
  const mode = FLEX_BEAT.params[0]!;
  const mix = FLEX_BEAT.params[2]!;
  return [
    paramKnob(state, mode, all, 0, (v) => link.flexSet(project, { mode: v >= 0.5 ? "loop" : "oneshot" })),
    null,
    paramKnob(state, mix, all, 2, (v) => link.flexSet(project, { mix: v })),
  ];
}

function toggleQuantize(state: State): void {
  const on = !state.project.flexBeat.quantize;
  link.flexSet(state.project, { quantize: on });
  state.status = on ? "QUANTIZE on: effects start on the nearest 16th" : "QUANTIZE off: effects start at once";
}

function drawFlex(state: State, frame: Frame, rect: Rect): void {
  const inside = fxBox(frame, rect, "FLEX BEAT");
  const pad = link.fxEcho.flexPad;
  const f = state.project.flexBeat;
  const clip = (y: number): Rect => ({ x: inside.x + 1, y, columns: inside.columns - 2, rows: 1 });
  let y = inside.y;
  text(frame, inside.x + 1, y, `PAD ${pad + 1}  ${FLEX_PADS[pad]?.toUpperCase() ?? ""}`, { fg: pad > 0 ? CYAN : C.accent, bold: true }, clip(y));
  const q = f.quantize ? "QUANTIZE ON" : "quantize off";
  text(frame, inside.x + inside.columns - q.length - 2, y, q, { fg: f.quantize ? YELLOW : C.muted, bold: true }, clip(y));
  y = drawParams(frame, inside, y + 1, FLEX_BEAT, flexValues(state), state.knobSel);
  if (y < inside.y + inside.rows) {
    const hint = state.playing ? "pads 2-16 warp the sequence · pad 1 Empty" : "press PLAY first: Flex Beat works on the playing sequence";
    text(frame, inside.x + 1, y, hint, { fg: C.faint }, clip(y));
  }
}

export const flexBeatScreen: Screen = {
  id: "flexbeat",
  title: "FLEX BEAT",
  draw: drawFlex,
  knobs: flexKnobs,
  buttons: (state) => [null, null, { label: "QUANTIZE", press: () => toggleQuantize(state), active: state.project.flexBeat.quantize }],
  padRole: () => "start that time effect (pad 1 stops)",
  pad: (state, local) => {
    link.flexPad(local);
    state.status = `FLEX BEAT ${FLEX_PADS[local]}${local > 0 && state.project.flexBeat.mode === "oneshot" ? " (one shot)" : ""}`;
    return true;
  },
  padLook: (_state, local) => ({ label: FLEX_PADS[local].toUpperCase(), lit: true, hot: link.fxEcho.flexPad === local, color: local === 0 ? GREY : CYAN }),
  enter: (state) => {
    link.flexPad(0); // entering starts on PAD 1, Empty
    state.status = "FLEX BEAT: pads 2-16 warp the playing sequence · K1 mode · K3 mix · B3 quantize";
  },
};
