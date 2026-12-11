// The FADER menu (SHIFT+PAD 9) and INPUT CONFIG (SHIFT+SAMPLE): lists the
// encoder browses, with B1/B3 as the guide assigns them.
import { text, type Frame, type Rect } from "tui";
import { FADER_TARGETS, type FaderTarget } from "../../model.ts";
import { faderView } from "../edit.ts";
import { C, type State, clamp } from "../state.ts";
import { CONFIG_PARAMS, updateStream } from "./sample-record.ts";
import { goBackFrom } from "./sample-edits.ts";
import { editPad, sui } from "./sample-state.ts";
import { boxFor } from "./sample.ts";
import type { Screen } from "./types.ts";

const FADER_NAMES: Record<FaderTarget, string> = {
  padVolume: "Pad Volume",
  pan: "Pad Pan",
  tune: "Pad Tune",
  ampAttack: "Pad Amp Attack",
  ampDecay: "Pad Amp Decay/Release",
  cutoff: "Pad Filter Cutoff",
  kitVolume: "Kit Volume",
};

function drawList(frame: Frame, inside: Rect, rows: { text: string; value?: string; mark: boolean }[], cursor: number): void {
  const visible = Math.max(1, inside.rows - 1);
  const first = clamp(cursor - Math.floor(visible / 2), 0, Math.max(0, rows.length - visible));
  for (let i = 0; i < visible && first + i < rows.length; i++) {
    const r = rows[first + i];
    const at = first + i === cursor;
    const y = inside.y + 1 + i;
    text(frame, inside.x + 1, y, `${at ? "▸" : " "} ${r.mark ? "●" : " "} ${r.text}`, { fg: at ? C.accent : C.text, bold: at }, inside);
    if (r.value) text(frame, inside.x + inside.columns - r.value.length - 1, y, r.value, { fg: at ? C.text : C.muted, bold: at }, inside);
  }
}

function pickFader(state: State): void {
  const target = FADER_TARGETS[sui(state).faderRow];
  state.project.fader = target;
  state.status = `fader → ${FADER_NAMES[target]}`;
}

export const faderScreen: Screen = {
  id: "fader",
  title: "FADER",
  draw: (state, frame, rect) => {
    const inside = boxFor(state, frame, rect, "FADER");
    const f = faderView(state);
    text(frame, inside.x + 1, inside.y, `Fader ${state.project.faderOn ? "ON" : "OFF"} · ${f.label} ${f.display}`, { fg: state.project.faderOn ? C.play : C.rec, bold: true }, inside);
    drawList(
      frame,
      inside,
      FADER_TARGETS.map((t) => ({ text: FADER_NAMES[t], mark: t === state.project.fader })),
      sui(state).faderRow,
    );
  },
  buttons: (state) => [
    { label: "BACK", press: () => goBackFrom(state) },
    null,
    {
      label: state.project.faderOn ? "FADER ON" : "FADER OFF",
      active: state.project.faderOn,
      press: () => {
        state.project.faderOn = !state.project.faderOn;
        state.status = `fader ${state.project.faderOn ? "on" : "off"}`;
      },
    },
  ],
  encoder: {
    label: "browse",
    turn: (state, dir) => {
      const ui = sui(state);
      ui.faderRow = clamp(ui.faderRow + dir, 0, FADER_TARGETS.length - 1);
      state.status = FADER_NAMES[FADER_TARGETS[ui.faderRow]];
    },
  },
  push: { label: "select", press: (state) => pickFader(state) },
  list: (state) => ({ index: sui(state).faderRow, move: (dir) => (sui(state).faderRow = clamp(sui(state).faderRow + dir, 0, FADER_TARGETS.length - 1)) }),
  minusPlus: {
    label: "browse",
    press: (state, dir) => {
      const ui = sui(state);
      ui.faderRow = clamp(ui.faderRow + dir, 0, FADER_TARGETS.length - 1);
    },
  },
  enter: (state) => {
    sui(state).faderRow = Math.max(0, FADER_TARGETS.indexOf(state.project.fader));
    state.status = "FADER: encoder browses, push selects · B3 on/off · B1 back";
  },
};

function stepConfig(state: State, dir: number): void {
  const param = CONFIG_PARAMS[sui(state).configRow];
  const pad = editPad(state);
  param.step(state, pad, dir);
  state.status = `${param.label(state, pad)} ${param.display(state, pad)}`;
}

export const inputConfigScreen: Screen = {
  id: "inputconfig",
  title: "INPUT CONFIG",
  draw: (state, frame, rect) => {
    const inside = boxFor(state, frame, rect, "INPUT CONFIG");
    text(frame, inside.x + 1, inside.y, "Sampling input settings (also on SAMPLE RECORD, except Rec Input FX)", { fg: C.muted }, inside);
    const pad = editPad(state);
    drawList(
      frame,
      inside,
      CONFIG_PARAMS.map((p) => ({ text: p.label(state, pad), value: p.display(state, pad), mark: false })),
      sui(state).configRow,
    );
  },
  buttons: (state) => [null, null, { label: "BACK", press: () => goBackFrom(state) }],
  encoder: {
    label: "row",
    turn: (state, dir) => {
      const ui = sui(state);
      ui.configRow = clamp(ui.configRow + dir, 0, CONFIG_PARAMS.length - 1);
    },
  },
  push: { label: "change", press: (state, shift) => stepConfig(state, shift ? -1 : 1) },
  list: (state) => ({ index: sui(state).configRow, move: (dir) => (sui(state).configRow = clamp(sui(state).configRow + dir, 0, CONFIG_PARAMS.length - 1)) }),
  minusPlus: { label: "change", press: (state, dir) => stepConfig(state, dir) },
  enter: (state) => {
    updateStream(state);
    state.status = "INPUT CONFIG: encoder picks a row, -/+ (or push) changes it · B3 back";
  },
  leave: (state) => updateStream(state, true),
};
