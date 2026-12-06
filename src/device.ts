// device.ts — draws term-mpc with the MPC Sample's *layout*: a top band with
// the MAIN VOLUME knob, the B1-B3 function buttons and a large SCREEN (we have
// a whole computer, so the screen is a real panel, not a 2-inch LCD), then the
// MODE buttons on the left, the K1-K3 knobs and the 4x4 pad grid in the middle
// (with the hardware's shift labels printed between the pad rows), the PAD PLAY
// buttons and the sampler/transport controls on the right, and the fader and
// utility buttons on the left.
//
// No speaker, and a dark, high-contrast theme — the hardware's cream body is
// bright and unreadable in a terminal. Colour is used for meaning: amber for
// the mode group, cyan for PAD PLAY, red for recording, green for playing.
import { drawBox, paint, text, type Frame, type Rect, type StyleInput } from "tui";

export type DeviceMode = "sample" | "chop" | "record" | "seq" | "song";

export interface PadCell {
  label: string;
  color: string;
  /** 0..1 hit flash. */
  flash: number;
  muted: boolean;
  used: boolean;
  slice: boolean;
}

export interface KnobView {
  label: string;
  display: string;
  /** 0..1. */
  value: number;
  active: boolean;
}

export interface Control {
  id: string;
  rect: Rect;
}

export interface DeviceModel {
  mode: DeviceMode;
  bank: number;
  pads: PadCell[];
  cursor: number;
  knobs: KnobView[];
  knobTitle: string;
  knobPage: number;
  knobPages: number;
  transport: {
    playing: boolean;
    recording: boolean;
    sampling: boolean;
    song: boolean;
    bpm: number;
    pos: string;
    seq: number;
  };
  fader: number;
  shift: boolean;
  muteMode: boolean;
  status: string;
  hint: string;
  audioError: string | null;
}

const C = {
  bg: "#0b0d11",
  band: "#101318",
  panel: "#151922",
  edge: "#262d38",
  line: "#333c49",
  text: "#dfe4ec",
  dim: "#8b93a0",
  faint: "#5a626f",
  face: "#1a1f28",
  faceLit: "#222833",
  amber: "#ffb454",
  cyan: "#5bc8e8",
  grey: "#9aa4b2",
  violet: "#c1a3ff",
  red: "#ff5c5c",
  green: "#7cfc9a",
  redLogo: "#e0554a",
  screen: "#05070b",
};

const PAD_LABELS = [
  ["TRIM", "TIMECR", "WARP", "PROJ"],
  ["FADER", "QUANT", "RESAMP", "SONG"],
  ["COMP", "HALFS", "DBLS", "MIDI"],
  ["FULL", "HSEQ", "DSEQ", "COUNT"],
];

export interface DeviceGeometry {
  lcd: Rect;
}

/** Fits the device to the terminal; null when there isn't room for the chassis. */
export function deviceGeometry(rect: Rect): DeviceGeometry | null {
  const w = rect.columns;
  const h = rect.rows;
  if (w < 88 || h < 30) return null;
  const topH = Math.max(9, Math.min(16, Math.round(h * 0.34)));
  const lcd: Rect = {
    x: rect.x + 17,
    y: rect.y + 4,
    columns: w - 19,
    rows: Math.max(4, topH - 5),
  };
  return { lcd };
}

function btn(
  frame: Frame,
  controls: Control[],
  id: string,
  rect: Rect,
  opts: { label: string; key?: string; color: string; active?: boolean; enabled?: boolean; led?: string },
): void {
  const enabled = opts.enabled !== false;
  const color = enabled ? opts.color : C.faint;
  const bg = !enabled ? "#12161d" : opts.active ? color : C.face;
  paint(frame, rect, { bg });
  // Accent line along the top edge — carries the group colour without a loud fill.
  text(frame, rect.x, rect.y, "▔".repeat(rect.columns), { fg: color, bold: true });
  if (opts.key) text(frame, rect.x + 1, rect.y, opts.key, { fg: opts.active ? "#0b0d11" : C.dim });
  if (opts.led) text(frame, rect.x + rect.columns - 2, rect.y, "●", { fg: opts.active ? opts.led : C.faint });
  const label = opts.label.slice(0, Math.max(1, rect.columns - 1));
  const lx = rect.x + Math.max(0, Math.floor((rect.columns - label.length) / 2));
  const ly = rect.rows >= 2 ? rect.y + 1 : rect.y;
  text(frame, lx, ly, label, { fg: opts.active ? "#0b0d11" : enabled ? C.text : C.faint, bold: true }, rect);
  controls.push({ id, rect });
}

function knob(frame: Frame, rect: Rect, view: KnobView): void {
  const color = view.active ? C.amber : C.line;
  const inner = drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style({ fg: color }),
  });
  paint(frame, inner, { bg: view.active ? C.faceLit : C.face });
  const w = Math.max(1, inner.columns);
  const pos = Math.min(w - 1, Math.max(0, Math.round(view.value * (w - 1))));
  for (let i = 0; i < w; i++) {
    text(frame, inner.x + i, inner.y, i === pos ? "◉" : "─", { fg: view.active ? C.amber : C.grey, bold: true });
  }
  const cap = rect.y + rect.rows;
  text(frame, rect.x, cap, view.label.slice(0, rect.columns), { fg: view.active ? C.amber : C.text, bold: view.active });
  text(frame, rect.x, cap + 1, view.display.slice(0, rect.columns), { fg: C.dim });
}

function padCell(frame: Frame, rect: Rect, cell: PadCell, selected: boolean): void {
  const hot = cell.flash > 0.5;
  const bg = cell.flash > 0.02 ? cell.color : C.face;
  const border = selected ? C.amber : cell.slice ? C.cyan : C.line;
  const inner = drawBox(frame.cells, rect, {
    border: selected ? "heavy" : "rounded",
    style: frame.styles.style({ fg: border }),
  });
  paint(frame, inner, { bg });
  const fg = hot ? "#0b0d11" : cell.muted ? C.faint : selected ? "#ffffff" : C.text;
  const mark = cell.muted ? "M" : cell.used ? "▪" : "";
  const room = Math.max(1, inner.columns - (mark ? 1 : 0));
  const label = cell.label.slice(0, room);
  text(frame, inner.x, inner.y, label, { fg, bold: true }, inner);
  if (mark && inner.columns > 2) {
    text(frame, inner.x + inner.columns - 1, inner.y, mark, { fg: cell.muted ? C.red : fg, bold: true });
  }
}

export function drawDevice(frame: Frame, rect: Rect, model: DeviceModel): { lcd: Rect; controls: Control[] } | null {
  const geo = deviceGeometry(rect);
  if (!geo) return null;
  const { lcd } = geo;
  const x = rect.x;
  const y = rect.y;
  const w = rect.columns;
  const h = rect.rows;
  const controls: Control[] = [];
  const style = (s: StyleInput) => frame.styles.style(s);
  const statusY = y + h - 1;
  const bodyY = lcd.y + lcd.rows + 2;

  paint(frame, rect, { bg: C.bg });

  // ---- Top band: AKAI, MAIN VOLUME, B1-B3, the big screen, MPC SAMPLE ----
  paint(frame, { x, y, columns: w, rows: bodyY - y - 1 }, { bg: C.band });
  text(frame, x + 2, y + 1, "AKAI", { fg: C.redLogo, bold: true });
  text(frame, x + 2, y + 2, "professional", { fg: C.faint });
  text(frame, x + w - 11, y + 1, "MPC SAMPLE", { fg: C.redLogo, bold: true });

  // The screen: a real panel, most of the top band.
  const lcdOuter: Rect = { x: lcd.x - 1, y: lcd.y - 1, columns: lcd.columns + 2, rows: lcd.rows + 2 };
  paint(frame, lcdOuter, { bg: C.panel });
  drawBox(frame.cells, lcdOuter, { border: "rounded", style: style({ fg: C.line }) });
  paint(frame, lcd, { bg: C.screen });

  // B1-B3 sit just above the screen bezel.
  for (let i = 0; i < 3; i++) {
    btn(frame, controls, `b${i + 1}`, { x: lcd.x + 2 + i * 7, y: lcd.y - 2, columns: 6, rows: 1 }, {
      label: `B${i + 1}`,
      color: i === model.knobPage ? C.amber : C.grey,
      active: i === model.knobPage,
    });
  }

  // MAIN VOLUME knob (left of the screen).
  knob(frame, { x: x + 3, y: y + 5, columns: 11, rows: 3 }, { label: "MAIN", display: "VOLUME", value: 0.72, active: false });
  controls.push({ id: "mainvolume", rect: { x: x + 3, y: y + 5, columns: 11, rows: 3 } });

  // ---- Body ----
  // MODE buttons (left)
  const leftA = x + 2;
  const leftB = x + 15;
  const modeRows = [bodyY, bodyY + 2, bodyY + 4];
  const modes: [string, string, string, string, boolean, boolean][] = [
    ["mode:sample", "SAMPLE", "F1", C.amber, model.mode === "sample", true],
    ["mode:seq", "SEQ", "F4", C.amber, model.mode === "seq", true],
    ["mode:padfx", "PAD FX", "", C.violet, false, false],
    ["mode:flexbeat", "FLEX", "", C.violet, false, false],
    ["mode:fxselect", "FX SEL", "", C.violet, false, false],
  ];
  modes.forEach(([id, label, key, color, active, enabled], i) => {
    btn(frame, controls, id, { x: i % 2 ? leftB : leftA, y: modeRows[Math.floor(i / 2)], columns: 12, rows: 2 }, {
      label,
      key,
      color,
      active,
      enabled,
    });
  });
  btn(frame, controls, "shift", { x: leftA, y: bodyY + 6, columns: 12, rows: 2 }, { label: "SHIFT", color: C.grey, active: model.shift });
  btn(frame, controls, "padbank", { x: leftB, y: bodyY + 6, columns: 12, rows: 2 }, { label: `BANK ${"ABCDEFGH"[model.bank] ?? "A"}`, color: C.grey });

  // K1-K3 knobs (centre, under the screen)
  const knobW = 9;
  const knobsW = knobW * 3 + 2;
  const knobsX = lcd.x + Math.max(0, Math.floor((lcd.columns - knobsW) / 2));
  for (let i = 0; i < 3; i++) {
    const kr: Rect = { x: knobsX + i * (knobW + 1), y: bodyY, columns: knobW, rows: 3 };
    knob(frame, kr, model.knobs[i] ?? { label: `K${i + 1}`, display: "", value: 0.5, active: false });
    controls.push({ id: `knob${i}`, rect: kr });
  }
  // (the knob page is shown inside the screen's knob panel)

  // PAD PLAY buttons (right)
  const rightA = x + w - 27;
  const rightB = x + w - 14;
  const padPlay: [string, string, string, boolean, boolean][] = [
    ["padplay:chop", "CHOP", "F2", model.mode === "chop", true],
    ["padplay:mute", "MUTE", "b", model.muteMode, true],
    ["padplay:noteon", "NOTE ON", "", false, false],
    ["padplay:reverse", "REVERSE", "", false, false],
    ["padplay:16levels", "16 LEVELS", "", false, false],
  ];
  padPlay.forEach(([id, label, key, active, enabled], i) => {
    btn(frame, controls, id, { x: i % 2 ? rightB : rightA, y: modeRows[Math.floor(i / 2)], columns: 12, rows: 2 }, {
      label,
      key,
      color: C.cyan,
      active,
      enabled,
    });
  });

  // ---- Pads 4x4 ----
  const gridY = bodyY + 6;
  const padH = Math.max(3, Math.min(4, Math.floor((statusY - 2 - gridY - 3) / 4)));
  const padW = Math.max(6, Math.min(9, Math.floor((w - 56 - 3) / 4)));
  const padGap = 1;
  const gridW = 4 * padW + 3 * padGap;
  const gridX = lcd.x + Math.max(0, Math.floor((lcd.columns - gridW) / 2));
  const rowY = (r: number) => gridY + r * (padH + padGap);
  if (padH >= 3) {
    const bands = [gridY - 1, rowY(0) + padH, rowY(1) + padH, rowY(2) + padH];
    bands.forEach((ly, band) => {
      if (ly >= statusY || band >= PAD_LABELS.length) return;
      PAD_LABELS[band].forEach((label, c) => {
        text(frame, gridX + c * (padW + padGap) + 1, ly, label, { fg: C.faint }, { x: gridX, y: ly, columns: gridW, rows: 1 });
      });
    });
  }
  for (let i = 0; i < 16; i++) {
    const pr: Rect = { x: gridX + (i % 4) * (padW + padGap), y: rowY(Math.floor(i / 4)), columns: padW, rows: padH };
    if (pr.y + pr.rows > statusY) break;
    padCell(frame, pr, model.pads[i] ?? { label: "", color: C.grey, flash: 0, muted: false, used: false, slice: false }, model.cursor === i);
    controls.push({ id: `pad:${i}`, rect: pr });
  }

  // ---- Right column: sampler + transport ----
  let ry = bodyY + 6;
  btn(frame, controls, "sampleselect", { x: rightA, y: ry, columns: 12, rows: 2 }, { label: "SAMPLE SEL", key: "o", color: C.grey });
  btn(frame, controls, "taptempo", { x: rightB, y: ry, columns: 12, rows: 2 }, { label: "TAP TEMPO", key: "t", color: C.grey });
  ry += 3;
  btn(frame, controls, "samplerecord", { x: rightA, y: ry, columns: 12, rows: 2 }, {
    label: "SAMPLE REC",
    key: "F3",
    color: C.red,
    active: model.mode === "record" || model.transport.sampling,
    led: C.red,
  });
  btn(frame, controls, "seqrecord", { x: rightB, y: ry, columns: 12, rows: 2 }, {
    label: "SEQ REC",
    key: "^R",
    color: C.red,
    active: model.transport.recording,
    led: C.red,
  });
  ry += 3;
  btn(frame, controls, "undo", { x: rightA, y: ry, columns: 12, rows: 2 }, { label: "− UNDO", color: C.grey });
  btn(frame, controls, "redo", { x: rightB, y: ry, columns: 12, rows: 2 }, { label: "+ REDO", color: C.grey });
  ry += 3;
  btn(frame, controls, "stop", { x: rightA, y: ry, columns: 5, rows: 2 }, { label: "■", key: "sp", color: C.grey });
  btn(frame, controls, "play", { x: rightA + 6, y: ry, columns: 6, rows: 2 }, {
    label: "▶",
    color: C.green,
    active: model.transport.playing,
  });

  // ---- Left column: fader + utility ----
  const faderRect: Rect = { x: x + 3, y: bodyY + 9, columns: 3, rows: Math.max(3, statusY - 3 - (bodyY + 9)) };
  paint(frame, faderRect, { bg: C.panel });
  text(frame, faderRect.x + 1, faderRect.y, "│".repeat(faderRect.rows), { fg: C.line });
  const handleY = faderRect.y + Math.round((1 - model.fader) * Math.max(0, faderRect.rows - 1));
  text(frame, faderRect.x, handleY, "▐█▌", { fg: "#0b0d11", bg: C.amber, bold: true });
  text(frame, x + 3, faderRect.y - 1, "LEVEL", { fg: C.dim });
  controls.push({ id: "fader", rect: faderRect });

  btn(frame, controls, "erase", { x: leftA, y: statusY - 3, columns: 12, rows: 2 }, { label: "ERASE", key: "⌫", color: C.grey });
  btn(frame, controls, "noterepeat", { x: leftB, y: statusY - 3, columns: 12, rows: 2 }, { label: "NOTE REP", color: C.faint, enabled: false });

  // ---- Status strip ----
  paint(frame, { x, y: statusY, columns: w, rows: 1 }, { bg: C.band });
  const clip: Rect = { x, y: statusY, columns: w, rows: 1 };
  const status = model.audioError ? `! AUDIO: ${model.audioError}` : `term-mpc — ${model.status}`;
  text(frame, x + 1, statusY, status, { fg: model.audioError ? C.red : C.text }, clip);
  const hintX = x + w - model.hint.length - 2;
  if (hintX > x + 40) text(frame, hintX, statusY, model.hint, { fg: C.faint }, clip);

  return { lcd, controls };
}
