// KNOB FX: one effect played on K1-K3 (and SHIFT+K1-K3) for the pads that
// feed it. The KNOB FX button engages it and shows this page; while it is on,
// K1-K3 control only the effect on every screen. FX SELECT (SHIFT+KNOB FX)
// lists the effects and sets which pads feed it.
import { text, type Frame, type Rect } from "tui";
import { KNOB_FX, KNOB_FX_NAMES } from "../../engine/fx/index.ts";
import { link } from "../ctx.ts";
import { BANK_NAMES, C, PADS, type ScreenId, type State, clampI, colorOf, globalPad, sampleOf } from "../state.ts";
import { drawParams, effectKnobs, fxBox } from "./fxparams.ts";
import type { ButtonDef, KnobDef, Screen } from "./types.ts";

function spec(state: State) {
  return KNOB_FX.find((s) => s.name === state.project.knobFx.type) ?? KNOB_FX[0];
}

function knobsOf(state: State, shift: boolean): (KnobDef | null)[] {
  const project = state.project;
  return effectKnobs(state, spec(state), project.knobFx.params, shift, (i, v) => link.knobFxParam(project, i, v));
}

/** While Knob FX is on, K1-K3 belong to it on every screen; undefined when it is off. */
export function knobFxKnob(state: State, index: number, shift: boolean): KnobDef | null | undefined {
  if (!state.project.knobFx.on) return undefined;
  return knobsOf(state, shift)[index] ?? null;
}

/** The KNOB FX button: engages the effect and shows it, or turns it off. */
export function toggleKnobFx(state: State, open: (state: State, id: ScreenId) => void): void {
  const on = !state.project.knobFx.on;
  link.knobFxOn(state.project, on);
  if (on) {
    if (state.mode !== "knobfx") state.fx.back = state.mode === "fxselect" ? state.fx.back : state.mode;
    open(state, "knobfx");
    state.status = `KNOB FX on: ${state.project.knobFx.type} · K1-K3 play it on every screen`;
    return;
  }
  if (state.mode === "knobfx" || state.mode === "fxselect") open(state, (state.fx.back as ScreenId | null) ?? "sample");
  state.status = "KNOB FX off";
}

function selectAll(state: State): void {
  const pads = state.project.knobFx.pads;
  const all = !pads.every(Boolean);
  link.knobFxAll(state.project, all);
  state.status = all ? "Knob FX on all pads" : "Knob FX on no pads";
}

function toggleBypass(state: State): void {
  const bypass = !state.project.knobFx.bypass;
  link.knobFxBypass(state.project, bypass);
  state.status = bypass ? "Knob FX bypassed" : "Knob FX engaged";
}

function togglePad(state: State, local: number): boolean {
  const pad = globalPad(state, local);
  const on = !state.project.knobFx.pads[pad];
  link.knobFxPad(state.project, pad, on);
  state.status = `pad ${BANK_NAMES[state.bank]}${local + 1} ${on ? "feeds" : "skips"} Knob FX`;
  return true;
}

const buttons = (state: State): (ButtonDef | null)[] => [
  null,
  { label: "ALL PADS", press: () => selectAll(state), active: state.project.knobFx.pads.every(Boolean) },
  { label: "BYPASS", press: () => toggleBypass(state), active: state.project.knobFx.bypass },
];

function maskFace(state: State, local: number) {
  const name = (sampleOf(state, local)?.name.replace(/\.[a-z0-9]+$/i, "") ?? "—").toUpperCase();
  return { label: name, lit: true, hot: state.project.knobFx.pads[globalPad(state, local)], color: colorOf(sampleOf(state, local)), tags: true };
}

function stateText(state: State): string {
  const k = state.project.knobFx;
  return !k.on ? "OFF" : k.bypass ? "BYPASSED" : "ON";
}

function padsLine(state: State): string {
  const k = state.project.knobFx.pads;
  let bank = "";
  for (let i = 0; i < PADS; i++) bank += k[globalPad(state, i)] ? "■" : "·";
  const total = k.filter(Boolean).length;
  return `pads ${BANK_NAMES[state.bank]} ${bank}  (${total} of 128)`;
}

function drawKnobFx(state: State, frame: Frame, rect: Rect): void {
  const inside = fxBox(frame, rect, "KNOB FX");
  const k = state.project.knobFx;
  const clip = (y: number): Rect => ({ x: inside.x + 1, y, columns: inside.columns - 2, rows: 1 });
  let y = inside.y;
  text(frame, inside.x + 1, y, k.type.toUpperCase(), { fg: C.accent, bold: true }, clip(y));
  const st = stateText(state);
  text(frame, inside.x + inside.columns - st.length - 2, y, st, { fg: st === "ON" ? 10 : C.muted, bold: true }, clip(y));
  y = drawParams(frame, inside, y + 1, spec(state), k.params, state.knobSel);
  if (y < inside.y + inside.rows) text(frame, inside.x + 1, y, padsLine(state), { fg: C.muted }, clip(y));
  if (y + 1 < inside.y + inside.rows) text(frame, inside.x + 1, y + 1, "pads play · SHIFT+KNOB FX: effect list and pads", { fg: C.faint }, clip(y + 1));
}

export const knobFxScreen: Screen = {
  id: "knobfx",
  title: "KNOB FX",
  draw: drawKnobFx,
  knobs: (state) => knobsOf(state, false),
  shiftKnobs: (state) => knobsOf(state, true),
  buttons,
  padLook: maskFace,
  enter: (state) => {
    state.status = `KNOB FX ${state.project.knobFx.type} ${stateText(state)}`;
  },
};

// ---------------------------------------------------------------------------
// FX Select
// ---------------------------------------------------------------------------

function moveList(state: State, dir: number): void {
  state.fx.listCursor = clampI(state.fx.listCursor + dir, KNOB_FX_NAMES.length - 1);
  state.status = `${KNOB_FX_NAMES[state.fx.listCursor]} · push the encoder to load`;
}

function loadHighlighted(state: State): void {
  const name = KNOB_FX_NAMES[state.fx.listCursor];
  link.knobFxLoad(state.project, name);
  state.status = `loaded ${name}${state.project.knobFx.on ? "" : " · KNOB FX turns it on"}`;
}

function drawSelect(state: State, frame: Frame, rect: Rect): void {
  const inside = fxBox(frame, rect, "FX SELECT");
  const clip = (y: number): Rect => ({ x: inside.x + 1, y, columns: inside.columns - 2, rows: 1 });
  const k = state.project.knobFx;
  const head = `${k.type.toUpperCase()} ${stateText(state)}`;
  text(frame, inside.x + 1, inside.y, head, { fg: C.accent, bold: true }, clip(inside.y));
  const listRows = Math.max(1, inside.rows - 2);
  const n = KNOB_FX_NAMES.length;
  const cols = inside.columns >= 60 && listRows < n ? Math.min(3, Math.ceil(n / listRows)) : 1;
  const perCol = Math.ceil(n / cols);
  const shown = Math.min(listRows, perCol);
  const cur = state.fx.listCursor;
  const top = clampI((cur % perCol) - Math.floor(shown / 2), Math.max(0, perCol - shown));
  const colW = Math.floor((inside.columns - 2) / cols);
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < shown; r++) {
      const i = c * perCol + top + r;
      if (i >= n) break;
      const name = KNOB_FX_NAMES[i];
      const x = inside.x + 1 + c * colW;
      const y = inside.y + 1 + r;
      const here = i === cur;
      const label = `${here ? "▸" : " "}${name === k.type ? "●" : " "} ${name}`;
      text(frame, x, y, label, { fg: here ? C.selected : name === k.type ? C.accent : C.text, bold: here }, { x, y, columns: colW, rows: 1 });
    }
  }
  const foot = inside.y + inside.rows - 1;
  if (foot > inside.y + shown) text(frame, inside.x + 1, foot, padsLine(state), { fg: C.muted }, clip(foot));
}

export const fxSelectScreen: Screen = {
  id: "fxselect",
  title: "FX SELECT",
  draw: drawSelect,
  buttons,
  encoder: { label: "effect", turn: (state, dir) => moveList(state, dir) },
  push: { label: "load", press: loadHighlighted },
  minusPlus: { label: "effect", press: (state, dir) => moveList(state, dir) },
  pad: (state, local) => togglePad(state, local),
  padRole: () => "send that pad through the effect, or not",
  list: (state) => ({ index: state.fx.listCursor, move: (dir) => moveList(state, dir) }),
  padLook: maskFace,
  enter: (state) => {
    state.fx.listCursor = Math.max(0, KNOB_FX_NAMES.indexOf(state.project.knobFx.type));
    state.status = "FX SELECT: encoder or -/+ browse, push loads · pads pick which pads feed it · B2 all · B3 bypass";
  },
};
