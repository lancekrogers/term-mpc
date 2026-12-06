// device.ts — draws term-mpc as an Akai MPC Sample.
//
// The whole terminal is the device: a black top band (AKAI, MAIN VOLUME,
// B1-B3, the LCD, the speaker grille and the MPC SAMPLE logo), a cream body
// with the MODE buttons, the K1-K3 knobs, the PAD PLAY buttons, the 4x4 pad
// grid (with the shift-function labels printed between the pads, like the
// hardware), the fader, the encoder, the -/+ buttons, the record buttons and
// the STOP/PLAY transport. Every control is drawn as a button and returned as
// a hit rect so the app can wire clicks to the same actions as the keys.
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
}

export interface Control {
  id: string;
  rect: Rect;
}

export interface DeviceModel {
  mode: DeviceMode;
  bank: number;
  banks: number;
  pads: PadCell[];
  cursor: number;
  knobs: KnobView[];
  knobTitle: string;
  knobPage: number;
  knobPages: number;
  knobSel: number;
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

const HW = {
  caseTop: "#1c1c1e",
  topText: "#e6e6e6",
  topDim: "#8a8a8a",
  body: "#d7d2c6",
  bodyEdge: "#8f8a7c",
  groove: "#bdb7a8",
  lcd: "#080a0e",
  lcdEdge: "#6a6a6a",
  red: "#d8352a",
  orange: "#e08a2b",
  blue: "#4aa8c8",
  grey: "#7d7d7d",
  darkGrey: "#3a3a3a",
  black: "#1a1a1a",
  white: "#f2f0ea",
  ink: "#22221e",
  inkSoft: "#615c50",
  led: "#ff5c5c",
  green: "#6ee07a",
  gold: "#c9a227",
};

/** Hardware pad shift-function labels, printed between the pad rows. */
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
  if (w < 88 || h < 32) return null;
  const rows = h >= 38 ? 8 : 6;
  const lcd: Rect = { x: rect.x + 31, y: rect.y + 3, columns: Math.min(40, w - 34), rows: rows - 2 };
  return { lcd };
}

function btn(
  frame: Frame,
  controls: Control[],
  id: string,
  rect: Rect,
  opts: {
    label: string;
    sub?: string;
    key?: string;
    bg: string;
    fg: string;
    active?: boolean;
    enabled?: boolean;
    led?: string;
  },
): Control {
  const enabled = opts.enabled !== false;
  paint(frame, rect, { bg: enabled ? opts.bg : HW.groove });
  const fg = enabled ? opts.fg : HW.inkSoft;
  const label = opts.label.slice(0, Math.max(1, rect.columns - 1));
  const labelRow = rect.rows >= 2 ? rect.y + 1 : rect.y;
  if (rect.rows >= 2) {
    text(frame, rect.x, rect.y, "▔".repeat(rect.columns), { fg: enabled ? HW.white : HW.groove });
    if (opts.key) text(frame, rect.x + 1, rect.y, opts.key, { fg: enabled ? HW.inkSoft : HW.groove });
  }
  const lx = rect.x + Math.max(0, Math.floor((rect.columns - label.length) / 2));
  text(frame, lx, labelRow, label, { fg, bold: true }, rect);
  if (opts.led) text(frame, rect.x + rect.columns - 2, rect.y, "●", { fg: opts.active ? opts.led : HW.darkGrey });
  const control = { id, rect };
  controls.push(control);
  return control;
}

function knob(frame: Frame, rect: Rect, view: KnobView, active: boolean): void {
  const inner = drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style({ fg: active ? HW.ink : HW.bodyEdge }),
  });
  const w = Math.max(1, inner.columns);
  const pos = Math.min(w - 1, Math.max(0, Math.round(view.value * (w - 1))));
  for (let i = 0; i < w; i++) {
    text(frame, inner.x + i, inner.y, i === pos ? "◉" : "─", { fg: active ? HW.ink : HW.inkSoft, bold: true });
  }
  const cap = rect.y + rect.rows;
  text(frame, rect.x, cap, view.label.slice(0, rect.columns), { fg: HW.ink, bold: active });
  text(frame, rect.x, cap + 1, view.display.slice(0, rect.columns), { fg: HW.inkSoft });
}

function padCell(frame: Frame, rect: Rect, cell: PadCell, selected: boolean): void {
  const hot = cell.flash > 0.5;
  const bg = cell.flash > 0.02 ? cell.color : HW.white;
  const border = selected ? HW.gold : cell.slice ? HW.blue : HW.bodyEdge;
  const inner = drawBox(frame.cells, rect, {
    border: selected ? "heavy" : "rounded",
    style: frame.styles.style({ fg: border }),
  });
  paint(frame, inner, { bg });
  const fg = hot ? "#000000" : cell.muted ? HW.groove : HW.ink;
  const mark = cell.muted ? "M" : cell.used ? "▪" : "";
  const room = Math.max(1, inner.columns - (mark ? 1 : 0));
  text(frame, inner.x, inner.y, cell.label.slice(0, room), { fg, bold: true }, inner);
  if (mark && inner.columns > 2) text(frame, inner.x + inner.columns - 1, inner.y, mark, { fg: cell.muted ? HW.led : fg, bold: true });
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
  const topH = h >= 38 ? 12 : 10;

  // ---- Chassis ----
  paint(frame, rect, { bg: HW.body });
  paint(frame, { x, y, columns: w, rows: topH }, { bg: HW.caseTop });
  text(frame, x, y + topH, "▔".repeat(w), { fg: HW.bodyEdge });

  // ---- Black top band ----
  text(frame, x + 2, y + 1, "AKAI", { fg: HW.red, bold: true });
  text(frame, x + 2, y + 2, "professional", { fg: HW.topDim });
  const spkW = 14;
  const spk: Rect = { x: x + w - spkW - 2, y: y + 3, columns: spkW, rows: topH - 5 };
  text(frame, x + w - 11, y + 1, "MPC SAMPLE", { fg: HW.red, bold: true });
  for (let r = 0; r < spk.rows; r++) {
    for (let c = 0; c < spk.columns; c++) {
      text(frame, spk.x + c, spk.y + r, (r + c) % 2 ? "░" : "▒", { fg: "#4a4a4a" });
    }
  }

  // MAIN VOLUME knob
  knob(frame, { x: x + 2, y: y + 4, columns: 9, rows: 3 }, { label: "MAIN", display: "VOLUME", value: 0.7 }, false);

  // B1-B3 function buttons (just above the LCD)
  for (let i = 0; i < 3; i++) {
    btn(frame, controls, `b${i + 1}`, { x: lcd.x + 4 + i * 7, y: lcd.y - 2, columns: 6, rows: 1 }, {
      label: `B${i + 1}`,
      bg: HW.darkGrey,
      fg: HW.topText,
      active: i === model.knobPage,
    });
  }

  // LCD bezel + screen
  const lcdOuter: Rect = { x: lcd.x - 1, y: lcd.y - 1, columns: lcd.columns + 2, rows: lcd.rows + 2 };
  paint(frame, lcdOuter, { bg: "#3a3a3a" });
  drawBox(frame.cells, lcdOuter, { border: "single", style: style({ fg: "#20242a" }) });
  paint(frame, lcd, { bg: HW.lcd });

  // ---- Body controls ----
  const bodyY = y + topH + 1;
  const leftCols = [x + 2, x + 16];
  const bandRows = [bodyY + 1, bodyY + 3, bodyY + 5];
  const modeDefs: [string, string, string, boolean][] = [
    ["mode:sample", "SAMPLE", "F1", model.mode === "sample"],
    ["mode:seq", "SEQ", "F4", model.mode === "seq"],
    ["mode:padfx", "PAD FX", "", false],
    ["mode:flexbeat", "FLEX BEAT", "", false],
    ["mode:fxselect", "FX SELECT", "", false],
  ];
  modeDefs.forEach(([id, label, key, active], i) => {
    const activeish = id === "mode:sample" || id === "mode:seq";
    btn(frame, controls, id, { x: leftCols[i % 2], y: bandRows[Math.floor(i / 2)], columns: 12, rows: 2 }, {
      label,
      key,
      bg: activeish ? HW.grey : HW.orange,
      fg: HW.white,
      active,
      enabled: activeish,
    });
  });
  btn(frame, controls, "shift", { x: leftCols[0], y: bodyY + 7, columns: 12, rows: 2 }, {
    label: "SHIFT",
    bg: HW.black,
    fg: HW.white,
    active: model.shift,
  });
  btn(frame, controls, "padbank", { x: leftCols[1], y: bodyY + 7, columns: 12, rows: 2 }, {
    label: `PAD BANK ${"ABCDEFGH"[model.bank] ?? "A"}`,
    bg: HW.black,
    fg: HW.white,
  });

  // K1-K3 knobs (center, above the pads)
  const knobW = 9;
  const knobGap = 1;
  const knobsW = knobW * 3 + knobGap * 2;
  const knobsX = lcd.x + Math.max(0, Math.floor((lcd.columns - knobsW) / 2));
  for (let i = 0; i < 3; i++) {
    const kr: Rect = { x: knobsX + i * (knobW + knobGap), y: bodyY + 1, columns: knobW, rows: 3 };
    knob(frame, kr, model.knobs[i] ?? { label: `K${i + 1}`, display: "—", value: 0.5 }, model.knobSel === i);
    controls.push({ id: `knob${i}`, rect: kr });
  }
  text(
    frame,
    knobsX,
    bodyY + 6,
    `${model.knobTitle}${model.knobPages > 1 ? `  ${model.knobPage + 1}/${model.knobPages}` : ""}`,
    { fg: HW.ink, bold: true },
  );

  // PAD PLAY buttons (right)
  let playX = x + w - 27;
  const playCols = [playX, playX + 13];
  const playDefs: [string, string, string, boolean, boolean][] = [
    ["padplay:chop", "CHOP", "F2", model.mode === "chop", true],
    ["padplay:mute", "MUTE", "b", model.muteMode, true],
    ["padplay:noteon", "NOTE ON", "", false, false],
    ["padplay:reverse", "REVERSE", "", false, false],
    ["padplay:16levels", "16 LEVELS", "", false, false],
  ];
  playDefs.forEach(([id, label, key, active, enabled], i) => {
    btn(frame, controls, id, { x: playCols[i % 2], y: bandRows[Math.floor(i / 2)], columns: 12, rows: 2 }, {
      label,
      key,
      bg: HW.blue,
      fg: "#08222c",
      active,
      enabled,
    });
  });

  // Fader (left, vertical)
  const faderRect: Rect = { x: x + 3, y: bodyY + 10, columns: 3, rows: Math.max(3, y + h - 6 - (bodyY + 10)) };
  paint(frame, faderRect, { bg: HW.groove });
  text(frame, faderRect.x, faderRect.y, "│".repeat(faderRect.rows), { fg: HW.bodyEdge });
  text(frame, faderRect.x, faderRect.y - 1, "VOL", { fg: HW.inkSoft });
  const handleY = faderRect.y + Math.round((1 - model.fader) * Math.max(0, faderRect.rows - 1));
  text(frame, faderRect.x, handleY, "▐█▌", { fg: HW.ink, bg: HW.white, bold: true });
  controls.push({ id: "fader", rect: faderRect });

  // ---- Pads 4x4 ----
  const padW = 8;
  const padH = h >= 38 ? 3 : 2;
  const padGap = 1;
  const gridW = 4 * padW + 3 * padGap;
  const gridX = lcd.x + Math.max(0, Math.floor((lcd.columns - gridW) / 2));
  const gridY = bodyY + 8;
  const rowY = (r: number) => gridY + r * (padH + padGap);
  if (padH >= 3) {
    // Shift-function labels printed between the pad rows, like the hardware.
    const bands = [gridY - 1, rowY(0) + padH, rowY(1) + padH, rowY(2) + padH];
    bands.forEach((ly, band) => {
      if (ly >= y + h - 1) return;
      PAD_LABELS[band].forEach((label, c) => {
        text(frame, gridX + c * (padW + padGap) + 1, ly, label, { fg: HW.inkSoft }, { x: gridX, y: ly, columns: gridW, rows: 1 });
      });
    });
  }
  for (let i = 0; i < 16; i++) {
    const pr: Rect = { x: gridX + (i % 4) * (padW + padGap), y: rowY(Math.floor(i / 4)), columns: padW, rows: padH };
    if (pr.y + pr.rows > y + h - 1) break;
    padCell(frame, pr, model.pads[i] ?? { label: "", color: "#888", flash: 0, muted: false, used: false, slice: false }, model.cursor === i);
    controls.push({ id: `pad:${i}`, rect: pr });
  }

  // ---- Right lower: sampler + transport ----
  const rx = playCols[0];
  const rr = playCols[1];
  let ry = bodyY + 8;
  btn(frame, controls, "sampleselect", { x: rx, y: ry, columns: 12, rows: 2 }, { label: "SAMPLE SEL", bg: HW.darkGrey, fg: HW.white, key: "o", sub: "load a .wav" });
  btn(frame, controls, "taptempo", { x: rr, y: ry, columns: 12, rows: 2 }, { label: "TAP TEMPO", bg: HW.darkGrey, fg: HW.white, key: "t" });
  ry += 3;
  const encRect: Rect = { x: rx, y: ry, columns: 12, rows: 3 };
  knob(frame, encRect, { label: "ENCODER", display: "", value: 0.5 }, false);
  text(frame, rr, ry + 1, "◉", { fg: HW.inkSoft });
  text(frame, rr, ry + 2, "MAIN ENC", { fg: HW.inkSoft });
  controls.push({ id: "encoder", rect: encRect });
  ry += 4;
  btn(frame, controls, "undo", { x: rx, y: ry, columns: 6, rows: 2 }, { label: "−", bg: HW.grey, fg: HW.white, sub: "UNDO" });
  btn(frame, controls, "redo", { x: rr, y: ry, columns: 6, rows: 2 }, { label: "+", bg: HW.grey, fg: HW.white, sub: "REDO" });
  ry += 3;
  btn(frame, controls, "samplerecord", { x: rx, y: ry, columns: 12, rows: 2 }, {
    label: "SAMPLE REC",
    bg: HW.grey,
    fg: HW.white,
    key: "F3",
    active: model.mode === "record" || model.transport.sampling,
    led: HW.led,
  });
  btn(frame, controls, "seqrecord", { x: rr, y: ry, columns: 12, rows: 2 }, {
    label: "SEQ REC",
    bg: HW.grey,
    fg: HW.white,
    key: "^R",
    active: model.transport.recording,
    led: HW.led,
  });
  ry += 3;
  btn(frame, controls, "stop", { x: rx, y: ry, columns: 6, rows: 2 }, { label: "■", sub: "STOP", bg: HW.darkGrey, fg: model.transport.playing ? HW.topDim : HW.white, key: "sp" });
  btn(frame, controls, "play", { x: rx + 7, y: ry, columns: 6, rows: 2 }, { label: "▶", sub: "PLAY", bg: HW.darkGrey, fg: model.transport.playing ? HW.green : HW.white, active: model.transport.playing });
  if (rr + 12 <= x + w) text(frame, rr + 11, ry + 1, "🎤", { fg: HW.inkSoft });

  // ---- Bottom-left utility ----
  btn(frame, controls, "erase", { x: leftCols[0], y: y + h - 4, columns: 12, rows: 2 }, { label: "ERASE", bg: HW.grey, fg: HW.white, key: "⌫" });
  btn(frame, controls, "noterepeat", { x: leftCols[1], y: y + h - 4, columns: 12, rows: 2 }, { label: "NOTE REP", bg: HW.grey, fg: HW.white, enabled: false });

  // ---- Status strip ----
  const statusY = y + h - 1;
  paint(frame, { x, y: statusY, columns: w, rows: 1 }, { bg: HW.caseTop });
  const clip: Rect = { x, y: statusY, columns: w, rows: 1 };
  const status = model.audioError ? `! AUDIO: ${model.audioError}` : `term-mpc — ${model.status}`;
  text(frame, x + 1, statusY, status, { fg: model.audioError ? HW.led : HW.topText }, clip);
  const hintX = x + w - model.hint.length - 2;
  if (hintX > x + 40) text(frame, hintX, statusY, model.hint, { fg: HW.topDim }, clip);

  return { lcd, controls };
}
