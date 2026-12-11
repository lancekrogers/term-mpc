// Time Correct (SHIFT+PAD 14): pick pads (or B2 all), set Q, Shift and
// Swing, B3 Do It quantizes their events in the current sequence (undoable).
import { text } from "tui";
import { DIVISIONS, timeCorrect } from "../../model.ts";
import { link } from "../ctx.ts";
import { pushUndo } from "../edit.ts";
import { BANK_NAMES, C, COLS, ROWS, type State, clamp, colorOf, curSequence, globalPad, padAt } from "../state.ts";
import { boxFor } from "./sample.ts";
import { drawOverlays, padLabel, qKnob } from "./seqtools.ts";
import { setScreen } from "./index.ts";
import type { KnobDef, Screen } from "./types.ts";

/** Shift reaches a 1/16 either way. */
const SHIFT_MAX = 240;

function picked(state: State, pad: number): boolean {
  return state.seqUi.tcAll || state.seqUi.tcPads.includes(pad);
}

function togglePad(state: State, local: number): void {
  const ui = state.seqUi;
  const pad = globalPad(state, local);
  if (ui.tcAll) {
    ui.tcAll = false;
    ui.tcPads = [];
  }
  const at = ui.tcPads.indexOf(pad);
  if (at >= 0) ui.tcPads.splice(at, 1);
  else ui.tcPads.push(pad);
  state.status = `time correct: ${ui.tcPads.length} pad${ui.tcPads.length === 1 ? "" : "s"} · B3 Do It`;
}

function toggleAll(state: State): void {
  const ui = state.seqUi;
  ui.tcAll = !ui.tcAll;
  if (!ui.tcAll) ui.tcPads = [];
  state.status = ui.tcAll ? "time correct: all pads · B3 Do It" : "time correct: no pads";
}

function shiftKnob(state: State, step: number): KnobDef {
  const ui = state.seqUi;
  return {
    label: step === 1 ? "SHIFT ±1" : "SHIFT",
    display: `${ui.tcShift > 0 ? "+" : ""}${ui.tcShift}`,
    meter: (ui.tcShift + SHIFT_MAX) / (2 * SHIFT_MAX),
    apply: (d) => {
      ui.tcShift = clamp(ui.tcShift + d * step, -SHIFT_MAX, SHIFT_MAX);
      state.status = `shift ${ui.tcShift} ticks`;
    },
    set: (v) => (ui.tcShift = Math.round(clamp(v, 0, 1) * 2 * SHIFT_MAX - SHIFT_MAX)),
  };
}

function swingKnob(state: State): KnobDef {
  const p = state.project;
  return {
    label: "SWING",
    display: `${p.swing}%`,
    meter: (p.swing - 50) / 25,
    apply: (d) => {
      p.swing = clamp(p.swing + d, 50, 75);
      state.status = `swing ${p.swing}% (also Note Repeat)`;
    },
    set: (v) => (p.swing = Math.round(50 + clamp(v, 0, 1) * 25)),
  };
}

/** B3: the chosen pads' events snap to Q, swing and shift. */
export function doTimeCorrect(state: State): void {
  const ui = state.seqUi;
  if (!ui.tcAll && ui.tcPads.length === 0) {
    state.status = "pick pads to correct (or B2 all)";
    return;
  }
  const p = state.project;
  pushUndo(state);
  p.sequences[state.curSeq] = timeCorrect(curSequence(state), ui.tcAll ? null : ui.tcPads, p.q, ui.tcShift, p.swing, p.timeSig);
  const which = ui.tcAll ? "all pads" : `${ui.tcPads.length} pad${ui.tcPads.length === 1 ? "" : "s"}`;
  setScreen(state, "seq");
  state.status = `time corrected SEQ ${state.curSeq + 1}: ${which} to ${p.q} (SHIFT+UNDO undoes)`;
}

export const timeCorrectScreen: Screen = {
  id: "timecorrect",
  title: "TIME CORRECT",
  draw: (state, frame, rect) => {
    const inside = boxFor(state, frame, rect, `TIME CORRECT · SEQ ${state.curSeq + 1}`);
    if (inside.rows < 2 || inside.columns < 20) return;
    const p = state.project;
    const ui = state.seqUi;
    const count = ui.tcAll ? "ALL pads" : `${ui.tcPads.length} pad${ui.tcPads.length === 1 ? "" : "s"}`;
    text(frame, inside.x, inside.y, `Q ${p.q}  SHIFT ${ui.tcShift > 0 ? "+" : ""}${ui.tcShift}  SWING ${p.swing}%  · ${count}`, { fg: C.text, bold: true }, inside);
    const gridRows = Math.min(ROWS, inside.rows - 1);
    const cellW = Math.max(4, Math.floor(inside.columns / COLS));
    const seq = curSequence(state);
    for (let r = 0; r < gridRows; r++) {
      for (let c = 0; c < COLS; c++) {
        const local = (ROWS - 1 - r) * COLS + c; // pad 1 bottom-left
        const pad = globalPad(state, local);
        const sample = link.sample(p, padAt(state, local).sample);
        const used = seq.events.some((e) => e.pad === pad);
        const on = picked(state, pad);
        const name = (sample?.name.replace(/\.[a-z0-9]+$/i, "") ?? "").toUpperCase();
        const cell = `${padLabel(pad)} ${name}`.slice(0, cellW - 1).padEnd(cellW - 1);
        text(
          frame,
          inside.x + c * cellW,
          inside.y + 1 + r,
          cell,
          on ? { fg: "#000000", bg: colorOf(sample), bold: true } : { fg: used ? C.text : C.faint },
          inside,
        );
      }
    }
    if (gridRows < ROWS) text(frame, inside.x + inside.columns - 10, inside.y, `BANK ${BANK_NAMES[state.bank]}`, { fg: C.faint }, inside);
    drawOverlays(state, frame, inside);
  },
  knobs: (state) => [qKnob(state), shiftKnob(state, 5), swingKnob(state)],
  shiftKnobs: (state) => [null, shiftKnob(state, 1), null],
  buttons: (state) => [
    { label: "CANCEL", press: () => (setScreen(state, "seq"), (state.status = "time correct cancelled")) },
    { label: "ALL", press: () => toggleAll(state), active: state.seqUi.tcAll },
    { label: "DO IT", press: () => doTimeCorrect(state) },
  ],
  encoder: {
    label: "Q",
    turn: (state, dir) => {
      const p = state.project;
      p.q = DIVISIONS[clamp(DIVISIONS.indexOf(p.q) + dir, 0, DIVISIONS.length - 1)];
      state.status = `Q ${p.q}`;
    },
  },
  padRole: () => "pick the pads to correct",
  pad: (state, local) => {
    togglePad(state, local);
    return true;
  },
  padLook: (state, local) => {
    const pad = globalPad(state, local);
    const sample = link.sample(state.project, padAt(state, local).sample);
    return {
      label: (sample?.name.replace(/\.[a-z0-9]+$/i, "") ?? "—").toUpperCase(),
      lit: curSequence(state).events.some((e) => e.pad === pad),
      hot: false,
      selected: false,
      marked: picked(state, pad),
    };
  },
  enter: (state) => {
    state.status = "TIME CORRECT: pads pick (B2 all) · K1 Q · K2 shift · K3 swing · B3 Do It";
  },
};
