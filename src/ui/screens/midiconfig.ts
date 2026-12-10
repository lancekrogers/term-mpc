// MIDI CONFIG (SHIFT+PAD 8): only what exists in a terminal, the three
// takeover settings and the two resets (each behind B3 YES / B1 NO). MIDI
// ports, channels, sync and CV have no counterpart here and are not shown.
import { existsSync, lstatSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { text, type Frame, type Rect } from "tui";
import { History, TAKEOVERS, type Takeover } from "../../model.ts";
import { PROJECT_ROOT, RECORD_DIR, SAMPLE_DIR, STATE_PATH, link } from "../ctx.ts";
import { saveState } from "../edit.ts";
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

/** Where user data lives: only these are touched by RESET DATA. */
export function dataPaths(): { state: string; records: string; projects: string | null } {
  return { state: STATE_PATH, records: RECORD_DIR, projects: process.env.TERM_MPC_PROJECTS_DIR || null };
}

/** A directory RESET DATA may clear files from (never "/", home, the app or its samples). */
function safeDir(dir: string | null): string | null {
  if (!dir || !dir.trim()) return null;
  const d = resolve(dir);
  const refused = ["/", homedir(), resolve(PROJECT_ROOT), resolve(SAMPLE_DIR)];
  if (refused.includes(d) || !existsSync(d) || !lstatSync(d).isDirectory()) return null;
  return d;
}

function removeFiles(dir: string, keep: (name: string) => boolean): number {
  let n = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (keep(name) || !lstatSync(path).isFile()) continue;
    unlinkSync(path);
    n++;
  }
  return n;
}

const appFile = (name: string) => /\.(wav|json)$/i.test(name);

/**
 * Deletes what the app wrote: the state file, recordings (*.wav) in the record
 * folder, and project folders (project.json and their *.wav) in the projects
 * folder. Nothing else, and nothing below one folder level. Returns files removed.
 */
export function resetData(paths = dataPaths()): number {
  let removed = 0;
  if (paths.state.endsWith(".json") && existsSync(paths.state) && lstatSync(paths.state).isFile()) {
    unlinkSync(paths.state);
    removed++;
  }
  const records = safeDir(paths.records);
  if (records) removed += removeFiles(records, (name) => !/\.wav$/i.test(name));
  const projects = safeDir(paths.projects);
  if (projects) {
    for (const name of readdirSync(projects)) {
      const dir = join(projects, name);
      if (!lstatSync(dir).isDirectory() || !existsSync(join(dir, "project.json"))) continue;
      removed += removeFiles(dir, (file) => !appFile(file));
      if (readdirSync(dir).length === 0) rmdirSync(dir);
    }
  }
  return removed;
}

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
    removed = resetData();
  } catch (err) {
    state.status = `RESET DATA stopped: ${(err as Error).message}`;
    return;
  }
  state.project = defaultProject();
  state.history = new History();
  state.curSeq = 0;
  state.cursor = 0;
  state.bank = 0;
  link.reset();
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

function push(state: State): void {
  const row = ROWS[state.fx.midiRow];
  if (row.reset) {
    state.fx.confirm = row.reset;
    state.status = row.reset === "data" ? "RESET DATA deletes the project, recordings and saved projects: B3 YES · B1 NO" : "RESET SETTINGS: B3 YES · B1 NO";
    return;
  }
  setTakeover(state, row, 1);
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
    const p = dataPaths();
    const lines =
      confirm === "data"
        ? [
            "RESET DATA? This cannot be undone. Deletes:",
            `${p.state}`,
            `${p.records}/*.wav`,
            p.projects ? `${p.projects}/<project>/ (project files and *.wav)` : "(no projects folder set)",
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
    text(frame, inside.x + 1, y, `${here ? "▸" : " "} ${row.label.padEnd(20)}${value}`, { fg: here ? C.selected : row.reset ? C.muted : C.text, bold: here }, clip(y));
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
      state.fx.midiRow = clampI(state.fx.midiRow + dir, ROWS.length - 1);
      state.status = ROWS[state.fx.midiRow].label;
    },
  },
  push: { label: "select", press: (state) => (state.fx.confirm ? undefined : push(state)) },
  minusPlus: { label: "value", press: (state, dir) => !state.fx.confirm && setTakeover(state, ROWS[state.fx.midiRow], dir) },
  enter: (state) => {
    state.fx.confirm = null;
    state.status = "MIDI CONFIG: encoder picks · push or -/+ changes · resets ask B3 YES / B1 NO";
  },
  leave: (state) => {
    state.fx.confirm = null;
  },
};
