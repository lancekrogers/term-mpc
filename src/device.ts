// device.ts — draws term-mpc with the MPC Sample's *layout*: a top band with
// the MAIN VOLUME slider, the B1-B3 function buttons and a large SCREEN, then
// the MODE buttons on the left, the K1-K3 sliders and the 4x4 pad grid in the
// middle (with the hardware's shift labels printed between the pad rows), the
// PAD PLAY buttons and the sampler/transport controls on the right, and the
// level fader and utility buttons on the left.
//
// The layout scales with the terminal: a taller window gets a bigger screen and
// taller pads instead of leaving a void at the bottom.
//
// Colour: this is a TUI, so it uses the terminal's own palette (ANSI colours and
// "default") rather than baked-in hex — it follows whatever theme you run, and
// there are no saturated fills sitting still: a fill appears only on a hit or on
// the one active control.
import { drawBox, paint, text, type Frame, type Rect, type StyleInput } from "tui";

export type DeviceMode = "sample" | "chop" | "record" | "seq" | "song";

export interface PadCell {
  label: string;
  /** ANSI palette index for this pad's colour. */
  color: number;
  /** 0..1 hit flash. */
  flash: number;
  /** 0..1 playback level (a bar is drawn on the bottom edge when < 100%). */
  level: number;
  muted: boolean;
  used: boolean;
  slice: boolean;
  reverse: boolean;
  noteOn: boolean;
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
  masterVolume: number;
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
  sixteen: boolean;
  noteOn: boolean;
  reverse: boolean;
  /** true while the pointer is dragging one of the sliders. */
  dragging: string | null;
  status: string;
  hint: string;
  audioError: string | null;
}

/** ANSI palette indices; "default" follows the terminal's own colours. */
const P = {
  black: 0,
  red: 9,
  green: 10,
  yellow: 11,
  blue: 12,
  magenta: 13,
  cyan: 14,
  white: 7,
  grey: 8,
  dim: 8,
  text: 7,
};

const PAD_LABELS = [
  ["TRIM", "TIMECR", "WARP", "PROJ"],
  ["FADER", "QUANT", "RESAMP", "SONG"],
  ["COMP", "HALFS", "DBLS", "MIDI"],
  ["FULL", "HSEQ", "DSEQ", "COUNT"],
];

export interface DeviceGeometry {
  topH: number;
  lcd: Rect;
  gridY: number;
  padH: number;
  eraseY: number;
}

/** Fits the device to the terminal; null when there isn't room for the chassis. */
export function deviceGeometry(rect: Rect): DeviceGeometry | null {
  const w = rect.columns;
  const h = rect.rows;
  if (w < 88 || h < 36) return null;
  const statusY = rect.y + h - 1;
  const eraseY = statusY - 3;
  const gridBottom = eraseY - 1;
  let topH = Math.max(9, Math.min(26, Math.round(h * 0.36)));
  let gridY = rect.y + topH + 7;
  let padH = Math.max(3, Math.min(6, Math.floor((gridBottom - gridY - 3) / 4)));
  while (topH > 9 && gridY + 4 * padH + 3 > gridBottom) {
    topH--;
    gridY = rect.y + topH + 7;
    padH = Math.max(3, Math.min(6, Math.floor((gridBottom - gridY - 3) / 4)));
  }
  if (gridY + 4 * padH + 3 > gridBottom) return null;
  const lcd: Rect = {
    x: rect.x + 31,
    y: rect.y + 4,
    columns: Math.min(40, w - 34),
    rows: Math.max(4, topH - 5),
  };
  return { topH, lcd, gridY, padH, eraseY };
}

function btn(
  frame: Frame,
  controls: Control[],
  id: string,
  rect: Rect,
  opts: { label: string; key?: string; color: number; active?: boolean; enabled?: boolean; led?: number },
): void {
  const enabled = opts.enabled !== false;
  const active = opts.active === true && enabled;
  const color = enabled ? opts.color : P.grey;
  // A lit control is shown the terminal way: an inverse block, no bright fill
  // left around on everything else.
  if (active) paint(frame, rect, { inverse: true });
  text(frame, rect.x, rect.y, "▔".repeat(rect.columns), { fg: color, bold: true, inverse: active });
  if (opts.key) text(frame, rect.x + 1, rect.y, opts.key, { fg: color, dim: !enabled, inverse: active });
  if (opts.led) text(frame, rect.x + rect.columns - 2, rect.y, "●", { fg: active ? opts.led : P.grey, inverse: active });
  const label = opts.label.slice(0, Math.max(1, rect.columns - 1));
  const lx = rect.x + Math.max(0, Math.floor((rect.columns - label.length) / 2));
  const ly = rect.rows >= 2 ? rect.y + 1 : rect.y;
  text(frame, lx, ly, label, { fg: enabled ? (active ? color : P.text) : P.grey, bold: true, inverse: active }, rect);
  controls.push({ id, rect });
}

/** A horizontal slider: a track, a grab handle, and the name/value beneath. */
function slider(frame: Frame, rect: Rect, view: KnobView, dragging: boolean): void {
  const color = view.active || dragging ? P.yellow : P.grey;
  const inner = drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style({ fg: color }),
  });
  const w = Math.max(1, inner.columns);
  const pos = Math.min(w - 1, Math.max(0, Math.round(view.value * (w - 1))));
  for (let i = 0; i < w; i++) {
    text(frame, inner.x + i, inner.y, i === pos ? "◉" : "─", {
      fg: i === pos ? color : P.grey,
      bold: i === pos,
    });
  }
  const cap = rect.y + rect.rows;
  text(frame, rect.x, cap, view.label.slice(0, rect.columns), {
    fg: view.active || dragging ? P.yellow : P.text,
    bold: view.active || dragging,
  });
  text(frame, rect.x, cap + 1, view.display.slice(0, rect.columns), { fg: P.grey });
}

function padCell(frame: Frame, rect: Rect, cell: PadCell, selected: boolean): void {
  const hot = cell.flash > 0.5;
  const border = selected ? P.yellow : cell.slice ? P.cyan : hot ? cell.color : P.grey;
  const inner = drawBox(frame.cells, rect, {
    border: selected ? "heavy" : "rounded",
    style: frame.styles.style({ fg: border }),
  });
  if (hot) paint(frame, inner, { bg: cell.color });
  const labelFg = hot ? 0 : cell.muted ? P.grey : P.text;
  const tags: string[] = [];
  if (cell.muted) tags.push("M");
  if (cell.reverse) tags.push("R");
  if (cell.noteOn) tags.push("H");
  if (tags.length === 0 && cell.used) tags.push("▪");
  const mark = tags.join("").slice(0, 3);
  const room = Math.max(1, inner.columns - mark.length);
  const label = cell.label.slice(0, room);
  const ly = inner.y + Math.max(0, Math.floor((inner.rows - 1) / 2));
  text(frame, inner.x, ly, label, { fg: labelFg, bold: true }, inner);
  if (mark)
    text(frame, inner.x + inner.columns - mark.length, ly, mark, {
      fg: hot ? 0 : cell.muted ? P.red : cell.color,
      bold: true,
    });
  // Level bar on the bottom edge when the pad isn't at full level.
  if (cell.level < 0.995) {
    const barY = rect.y + rect.rows - 1;
    const filled = Math.max(1, Math.round(cell.level * (rect.columns - 2)));
    for (let i = 0; i < filled; i++) text(frame, rect.x + 1 + i, barY, "━", { fg: cell.color });
  }
}

export function drawDevice(frame: Frame, rect: Rect, model: DeviceModel): { lcd: Rect; controls: Control[] } | null {
  const geo = deviceGeometry(rect);
  if (!geo) return null;
  const { lcd, gridY, padH, eraseY } = geo;
  const x = rect.x;
  const y = rect.y;
  const w = rect.columns;
  const h = rect.rows;
  const controls: Control[] = [];
  const style = (s: StyleInput) => frame.styles.style(s);
  const statusY = y + h - 1;
  const bodyY = lcd.y + lcd.rows + 2;

  // ---- Top band ----
  paint(frame, { x, y, columns: w, rows: bodyY - y - 1 }, { bg: P.black });
  text(frame, x + 2, y + 1, "AKAI", { fg: P.red, bold: true });
  text(frame, x + 2, y + 2, "professional", { fg: P.grey });
  text(frame, x + w - 11, y + 1, "MPC SAMPLE", { fg: P.red, bold: true });

  const lcdOuter: Rect = { x: lcd.x - 1, y: lcd.y - 1, columns: lcd.columns + 2, rows: lcd.rows + 2 };
  drawBox(frame.cells, lcdOuter, { border: "rounded", style: style({ fg: P.grey }) });
  paint(frame, lcd, { bg: P.black });

  for (let i = 0; i < 3; i++) {
    btn(frame, controls, `b${i + 1}`, { x: lcd.x + 2 + i * 7, y: lcd.y - 2, columns: 6, rows: 1 }, {
      label: `B${i + 1}`,
      color: P.yellow,
      active: i === model.knobPage,
    });
  }

  const volRect: Rect = { x: x + 3, y: y + 5, columns: 11, rows: 3 };
  slider(frame, volRect, { label: "MAIN", display: "VOLUME", value: model.masterVolume, active: false }, model.dragging === "mainvolume");
  controls.push({ id: "mainvolume", rect: volRect });

  // ---- Left column: MODE buttons ----
  const leftA = x + 2;
  const leftB = x + 15;
  const modeRows = [bodyY, bodyY + 2, bodyY + 4];
  const modes: [string, string, string, number, boolean, boolean][] = [
    ["mode:sample", "SAMPLE", "F1", P.yellow, model.mode === "sample", true],
    ["mode:seq", "SEQ", "F4", P.yellow, model.mode === "seq", true],
    ["mode:padfx", "PAD FX", "", P.grey, false, false],
    ["mode:flexbeat", "FLEX", "", P.grey, false, false],
    ["mode:fxselect", "FX SEL", "", P.grey, false, false],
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
  btn(frame, controls, "shift", { x: leftA, y: bodyY + 6, columns: 12, rows: 2 }, {
    label: "SHIFT",
    color: P.yellow,
    active: model.shift,
  });
  btn(frame, controls, "padbank", { x: leftB, y: bodyY + 6, columns: 12, rows: 2 }, {
    label: `BANK ${"ABCDEFGH"[model.bank] ?? "A"}`,
    color: P.white,
  });

  // ---- K1-K3 sliders (centre, under the screen) ----
  const knobW = 9;
  const knobsW = knobW * 3 + 2;
  const knobsX = lcd.x + Math.max(0, Math.floor((lcd.columns - knobsW) / 2));
  for (let i = 0; i < 3; i++) {
    const kr: Rect = { x: knobsX + i * (knobW + 1), y: bodyY, columns: knobW, rows: 3 };
    const view = model.knobs[i] ?? { label: `K${i + 1}`, display: "", value: 0.5, active: false };
    slider(frame, kr, view, model.dragging === `knob${i}`);
    controls.push({ id: `knob${i}`, rect: kr });
  }

  // ---- PAD PLAY buttons (right) ----
  const rightA = x + w - 27;
  const rightB = x + w - 14;
  const padPlay: [string, string, string, boolean, boolean][] = [
    ["padplay:chop", "CHOP", "F2", model.mode === "chop", true],
    ["padplay:mute", "MUTE", "b", model.muteMode, true],
    ["padplay:noteon", "NOTE ON", "h", model.noteOn, true],
    ["padplay:reverse", "REVERSE", "u", model.reverse, true],
    ["padplay:16levels", "16 LEVELS", "6", model.sixteen, true],
  ];
  padPlay.forEach(([id, label, key, active, enabled], i) => {
    btn(frame, controls, id, { x: i % 2 ? rightB : rightA, y: modeRows[Math.floor(i / 2)], columns: 12, rows: 2 }, {
      label,
      key,
      color: P.cyan,
      active,
      enabled,
    });
  });

  // ---- Pads 4x4 ----
  const padGap = 1;
  const padW = Math.max(6, Math.min(9, Math.floor((w - 56 - 3) / 4)));
  const gridW = 4 * padW + 3 * padGap;
  const gridX = lcd.x + Math.max(0, Math.floor((lcd.columns - gridW) / 2));
  const rowY = (r: number) => gridY + r * (padH + padGap);
  if (padH >= 3) {
    const bands = [gridY - 1, rowY(0) + padH, rowY(1) + padH, rowY(2) + padH];
    bands.forEach((ly, band) => {
      if (ly >= eraseY - 1 || band >= PAD_LABELS.length) return;
      PAD_LABELS[band].forEach((label, c) => {
        text(frame, gridX + c * (padW + padGap) + 1, ly, label, { fg: P.dim }, {
          x: gridX,
          y: ly,
          columns: gridW,
          rows: 1,
        });
      });
    });
  }
  // Pad 1 (index 0) is bottom-left, pad 16 top-right.
  for (let i = 0; i < 16; i++) {
    const pr: Rect = { x: gridX + (i % 4) * (padW + padGap), y: rowY(3 - Math.floor(i / 4)), columns: padW, rows: padH };
    if (pr.y + pr.rows > eraseY) continue;
    padCell(
      frame,
      pr,
      model.pads[i] ?? {
        label: "",
        color: P.grey,
        flash: 0,
        level: 1,
        muted: false,
        used: false,
        slice: false,
        reverse: false,
        noteOn: false,
      },
      model.cursor === i,
    );
    controls.push({ id: `pad:${i}`, rect: pr });
  }

  // ---- Right column: sampler + transport, distributed over the height ----
  const rightTop = bodyY + 6;
  const rightBottom = eraseY - 1;
  const rightGroups = 4;
  const groupH = 2;
  const avail = rightBottom - rightTop + 1;
  // Gaps are widened so the stack spans the whole column, no void at the bottom.
  const gap = Math.max(1, Math.floor((avail - rightGroups * groupH) / (rightGroups - 1)));
  const spread = groupH + gap;
  let ry = rightTop;
  btn(frame, controls, "sampleselect", { x: rightA, y: ry, columns: 12, rows: 2 }, {
    label: "SAMPLE SEL",
    key: "o",
    color: P.white,
  });
  btn(frame, controls, "taptempo", { x: rightB, y: ry, columns: 12, rows: 2 }, {
    label: "TAP TEMPO",
    key: "t",
    color: P.white,
  });
  ry += spread;
  btn(frame, controls, "samplerecord", { x: rightA, y: ry, columns: 12, rows: 2 }, {
    label: "SAMPLE REC",
    key: "F3",
    color: P.red,
    active: model.mode === "record" || model.transport.sampling,
    led: P.red,
  });
  btn(frame, controls, "seqrecord", { x: rightB, y: ry, columns: 12, rows: 2 }, {
    label: "SEQ REC",
    key: "^R",
    color: P.red,
    active: model.transport.recording,
    led: P.red,
  });
  ry += spread;
  btn(frame, controls, "undo", { x: rightA, y: ry, columns: 12, rows: 2 }, { label: "− UNDO", color: P.white });
  btn(frame, controls, "redo", { x: rightB, y: ry, columns: 12, rows: 2 }, { label: "+ REDO", color: P.white });
  ry += spread;
  btn(frame, controls, "stop", { x: rightA, y: ry, columns: 12, rows: 2 }, { label: "■ STOP", key: "sp", color: P.white });
  btn(frame, controls, "play", { x: rightB, y: ry, columns: 12, rows: 2 }, {
    label: "▶ PLAY",
    color: P.green,
    active: model.transport.playing,
    led: P.green,
  });

  // ---- Left column: level fader (vertical) ----
  const faderRect: Rect = { x: x + 3, y: bodyY + 9, columns: 3, rows: Math.max(3, eraseY - 1 - (bodyY + 9)) };
  if (faderRect.y + faderRect.rows <= eraseY) {
    text(frame, faderRect.x + 1, faderRect.y, "│".repeat(faderRect.rows), { fg: P.grey });
    const handleY = faderRect.y + Math.round((1 - model.fader) * Math.max(0, faderRect.rows - 1));
    const hot = model.dragging === "fader";
    text(frame, faderRect.x, handleY, "▐█▌", { fg: hot ? P.black : P.text, bg: hot ? P.yellow : P.grey, bold: true });
    text(frame, x + 3, faderRect.y - 1, "LEVEL", { fg: hot ? P.yellow : P.grey });
    controls.push({ id: "fader", rect: faderRect });
  }

  // ---- Bottom-left utility ----
  btn(frame, controls, "erase", { x: leftA, y: eraseY, columns: 12, rows: 2 }, { label: "ERASE", key: "⌫", color: P.white });
  btn(frame, controls, "noterepeat", { x: leftB, y: eraseY, columns: 12, rows: 2 }, {
    label: "NOTE REP",
    color: P.white,
    enabled: false,
  });

  // ---- Status strip ----
  paint(frame, { x, y: statusY, columns: w, rows: 1 }, { bg: P.black });
  const clip: Rect = { x, y: statusY, columns: w, rows: 1 };
  const status = model.audioError ? `! AUDIO: ${model.audioError}` : `term-mpc — ${model.status}`;
  text(frame, x + 1, statusY, status, { fg: model.audioError ? P.red : P.text }, clip);
  const hintX = x + w - model.hint.length - 2;
  if (hintX > x + 40) text(frame, hintX, statusY, model.hint, { fg: P.grey }, clip);

  return { lcd, controls };
}