// MIDI CONFIG (SHIFT+PAD 8): only what exists in a terminal, the three
// takeover settings and the two resets (each behind B3 YES / B1 NO). MIDI
// ports, channels, sync and CV have no counterpart here and are not shown.
import { text, type Frame, type Rect } from "tui";
import { TAKEOVERS, type Takeover } from "../../model.ts";
import { resetData } from "../../projects.ts";
import { saveState } from "../edit.ts";
import { resetPaths, restartWith } from "../session.ts";
import { C, type State, clampI, defaultProject } from "../state.ts";
import { fxBox } from "./fxparams.ts";
import type { ButtonDef, Screen } from "./types.ts";

type Row = { label: string; key?: "params" | "knobFx" | "fader"; reset?: "settings" | "data" };
const ROWS: Row[] = [
  { label: "Parameter Takeover", key: "params" },
  { label: "Knob FX Takeover", key: "knobFx" },
  { label: "Fader Takeover", key: "fader" },
  { label: "RESET SETTINGS", reset: "settings" },
  { label: "RESET DATA", reset: "data" },
];
const NAMES: Record<Takeover, string> = { pickup: "Pickup", scaled: "Scaled", instant: "Instant" };
const DEFAULTS = { params: "scaled", knobFx: "scaled", fader: "pickup" } as const;

function resetSettings(state: State): void {
  state.project.takeover = { ...DEFAULTS };
  state.fx.touch = {};
  state.inputIndex = null;
  state.inputName = "";
  state.introSeen = false;
  saveState(state);
  state.status = "settings reset: takeover, input device and intro back to defaults";
}

function wipe(state: State): void {
  let removed = 0;
  try {
    removed = resetData(resetPaths());
  } catch (err) {
    state.status = `RESET DATA stopped: ${(err as Error).message}`;
    return;
  }
  restartWith(state, defaultProject());
  saveState(state);
  state.status = `data reset: ${removed} file${removed === 1 ? "" : "s"} removed, a new project started`;
}

function setTakeover(state: State, row: Row, dir: number): void {
  if (!row.key) return;
  const t = state.project.takeover;
  const i = (TAKEOVERS.indexOf(t[row.key]) + dir + TAKEOVERS.length) % TAKEOVERS.length;
  t[row.key] = TAKEOVERS[i];
  state.status = `${row.label}: ${NAMES[t[row.key]]}`;
}

/** ENCODER push: select the row's value (the encoder then adjusts it), push again to confirm; a reset asks first. */
function push(state: State): void {
  const row = ROWS[state.fx.midiRow];
  if (row.reset) {
    state.fx.confirm = row.reset;
    state.status = row.reset === "data" ? "RESET DATA deletes the project, recordings and saved projects: B3 YES · B1 NO" : "RESET SETTINGS: B3 YES · B1 NO";
    return;
  }
  state.fx.midiEdit = !state.fx.midiEdit;
  state.status = state.fx.midiEdit ? `${row.label}: turn to change, push to confirm` : `${row.label}: ${NAMES[state.project.takeover[row.key!]]}`;
}

function answer(state: State, yes: boolean): void {
  const which = state.fx.confirm;
  state.fx.confirm = null;
  if (!yes || !which) {
    state.status = "cancelled";
    return;
  }
  if (which === "settings") resetSettings(state);
  else wipe(state);
}

function draw(state: State, frame: Frame, rect: Rect): void {
  const inside = fxBox(frame, rect, "MIDI CONFIG");
  const clip = (y: number): Rect => ({ x: inside.x + 1, y, columns: inside.columns - 2, rows: 1 });
  const confirm = state.fx.confirm;
  if (confirm) {
    const p = resetPaths();
    const lines =
      confirm === "data"
        ? [
            "RESET DATA? This cannot be undone. Deletes:",
            p.state ? p.state : "(no project file)",
            p.records ? `${p.records}/*.wav` : "(no record folder)",
            p.projects ? `${p.projects}/<project>/ (project files, *.wav, samples/*.wav)` : "(no projects folder)",
            "B1 NO        B3 YES",
          ]
        : ["RESET SETTINGS?", "Takeover, input device and intro go back to defaults.", "", "B1 NO        B3 YES"];
    lines.forEach((line, i) => {
      if (i < inside.rows) text(frame, inside.x + 1, inside.y + i, line, { fg: i === 0 ? C.rec : C.text, bold: i === 0 }, clip(inside.y + i));
    });
    return;
  }
  const t = state.project.takeover;
  ROWS.forEach((row, i) => {
    const y = inside.y + i;
    if (y >= inside.y + inside.rows) return;
    const here = i === state.fx.midiRow;
    const value = row.key ? NAMES[t[row.key]] : "";
    const shown = here && state.fx.midiEdit ? `[${value}]` : value;
    text(frame, inside.x + 1, y, `${here ? "▸" : " "} ${row.label.padEnd(20)}${shown}`, { fg: here ? C.selected : row.reset ? C.muted : C.text, bold: here }, clip(y));
  });
  const y = inside.y + ROWS.length;
  if (y < inside.y + inside.rows) {
    text(frame, inside.x + 1, y, "Takeover applies to mouse drags of K1-K3 and the fader.", { fg: C.faint }, clip(y));
  }
}

export const midiConfigScreen: Screen = {
  id: "midiconfig",
  title: "MIDI CONFIG",
  draw,
  buttons: (state): (ButtonDef | null)[] =>
    state.fx.confirm ? [{ label: "NO", press: () => answer(state, false) }, null, { label: "YES", press: () => answer(state, true) }] : [null, null, null],
  encoder: {
    label: "setting",
    turn: (state, dir) => {
      if (state.fx.confirm) return;
      if (state.fx.midiEdit) {
        setTakeover(state, ROWS[state.fx.midiRow], dir);
        return;
      }
      state.fx.midiRow = clampI(state.fx.midiRow + dir, ROWS.length - 1);
      state.status = ROWS[state.fx.midiRow].label;
    },
  },
  push: { label: "select", press: (state) => (state.fx.confirm ? undefined : push(state)) },
  list: (state) => (state.fx.confirm || state.fx.midiEdit ? null : { index: state.fx.midiRow, move: (dir) => (state.fx.midiRow = clampI(state.fx.midiRow + dir, ROWS.length - 1)) }),
  minusPlus: { label: "value", press: (state, dir) => !state.fx.confirm && setTakeover(state, ROWS[state.fx.midiRow], dir) },
  enter: (state) => {
    state.fx.confirm = null;
    state.fx.midiEdit = false;
    state.status = "MIDI CONFIG: turn to a setting · push, turn, push to change it (or -/+) · resets ask B3 YES / B1 NO";
  },
  leave: (state) => {
    state.fx.confirm = null;
    state.fx.midiEdit = false;
  },
};
