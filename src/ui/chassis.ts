// The MPC Sample's top panel, drawn from the binding table: MAIN VOLUME with
// the bank letter and the L/R meters top left, the mode and pad-play buttons
// and the fader down the left, B1-B3 over the screen and K1-K3 under it, the
// pads with their SHIFT functions printed under each row, and the encoder,
// -/+, SHIFT and the sampler/transport buttons down the right.
//
// Colour uses the terminal's own palette so it follows the user's theme; a
// fill appears only on a hit or on an active control.
import { drawBox, paint, text, type Frame, type Rect } from "tui";
import { BINDINGS, BY_ID, primaryKey, turnKeys, type Binding } from "./bindings.ts";
import type { Control } from "./state.ts";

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
  loop: boolean;
  /** Picked as a COPY destination. */
  marked: boolean;
}

export interface KnobView {
  label: string;
  display: string;
  /** 0..1. */
  value: number;
  active: boolean;
}

export interface ChassisModel {
  title: string;
  pads: PadCell[];
  cursor: number;
  knobs: KnobView[];
  bLabels: { label: string; active: boolean }[];
  fader: { label: string; display: string; value: number; on: boolean };
  mainVolume: number;
  bank: string;
  /** Output peaks 0..1, or the input peak while sampling. */
  meters: { l: number; r: number; input: number; showInput: boolean };
  /** Ids of lit (active) controls. */
  lit: Set<string>;
  shift: boolean;
  encoder: string;
  transport: string;
  /** Control id being dragged with the mouse. */
  dragging: string | null;
  status: string;
  legend: string;
  audioError: string | null;
}

/** ANSI palette indices; "default" follows the terminal's own colours. */
const P = { black: 0, red: 9, green: 10, yellow: 11, cyan: 14, white: 7, grey: 8, text: 7 };

const BTN_W = 13;

export interface ChassisGeometry {
  lcd: Rect;
  padW: number;
  padH: number;
}

/** Fits the chassis to the terminal; null when there isn't room. */
export function chassisGeometry(rect: Rect): ChassisGeometry | null {
  const w = rect.columns;
  const h = rect.rows;
  if (w < 88 || h < 36) return null;
  const centerW = w - 2 * (2 * BTN_W + 3);
  const padW = Math.max(6, Math.min(12, Math.floor((centerW - 3) / 4)));
  let padH = 3;
  const lcdRows = (ph: number) => h - 2 - 2 - 5 - 4 * (ph + 1) - 2;
  while (padH < 5 && lcdRows(padH + 1) >= 12) padH++;
  const lcd: Rect = { x: rect.x + 2 * BTN_W + 4, y: rect.y + 3, columns: centerW - 2, rows: lcdRows(padH) };
  if (lcd.rows < 4) return null;
  return { lcd, padW, padH };
}

/** One panel button: the label and its key on the first row, the SHIFT function under it. */
function button(frame: Frame, controls: Control[], b: Binding, rect: Rect, m: ChassisModel, label = b.label): void {
  const lit = m.lit.has(b.id);
  const shiftable = !!b.shiftLabel;
  const dim = m.shift && !shiftable && b.id !== "shift";
  const color = b.group === "record" ? P.red : b.group === "padplay" ? P.cyan : b.group === "mode" ? P.yellow : P.white;
  const top: Rect = { ...rect, rows: 1 };
  if (lit) paint(frame, top, { inverse: true });
  text(frame, rect.x, rect.y, label, { fg: dim ? P.grey : color, bold: !dim, inverse: lit }, top);
  const key = primaryKey(b);
  if (key && label.length + key.length + 1 <= rect.columns)
    text(frame, rect.x + rect.columns - key.length, rect.y, key, { fg: P.grey, inverse: lit }, top);
  if (b.shiftLabel && rect.rows > 1) {
    // Lit red while SHIFT is armed, as the hardware lights its SHIFT functions.
    text(frame, rect.x, rect.y + 1, b.shiftLabel, { fg: P.red, bold: m.shift, dim: !m.shift }, { ...rect, y: rect.y + 1, rows: 1 });
  }
  controls.push({ id: b.id, rect });
}

/** A horizontal slider in a box, the name and value beneath. */
function slider(frame: Frame, rect: Rect, view: KnobView, hot: boolean): void {
  const color = view.active || hot ? P.yellow : P.grey;
  const inner = drawBox(frame.cells, rect, { border: "rounded", style: frame.styles.style({ fg: color }) });
  const w = Math.max(1, inner.columns);
  const pos = Math.min(w - 1, Math.max(0, Math.round(view.value * (w - 1))));
  for (let i = 0; i < w; i++) text(frame, inner.x + i, inner.y, i === pos ? "◉" : "─", { fg: i === pos ? color : P.grey, bold: i === pos });
}

function meter(frame: Frame, x: number, y: number, width: number, label: string, peak: number): void {
  const db = peak > 0 ? 20 * Math.log10(peak) : -96;
  const frac = Math.max(0, Math.min(1, (db + 48) / 48));
  const cells = width - label.length - 1;
  const lit = Math.round(frac * cells);
  text(frame, x, y, label, { fg: P.grey });
  for (let i = 0; i < cells; i++) {
    const at = i / Math.max(1, cells - 1);
    const fg = i >= lit ? P.grey : at > 0.92 ? P.red : at > 0.75 ? P.yellow : P.green;
    text(frame, x + label.length + 1 + i, y, i < lit ? "█" : "·", { fg });
  }
}

function padCell(frame: Frame, rect: Rect, cell: PadCell, selected: boolean): void {
  const hot = cell.flash > 0.5;
  const border = cell.marked ? P.red : selected ? P.yellow : cell.slice ? P.cyan : hot ? cell.color : P.grey;
  const inner = drawBox(frame.cells, rect, { border: selected || cell.marked ? "heavy" : "rounded", style: frame.styles.style({ fg: border }) });
  if (hot) paint(frame, inner, { bg: cell.color });
  const labelFg = hot ? 0 : cell.muted ? P.red : P.text;
  const tags: string[] = [];
  if (cell.muted) tags.push("M");
  if (cell.loop) tags.push("L");
  if (cell.reverse) tags.push("R");
  if (cell.noteOn) tags.push("H");
  if (tags.length === 0 && cell.used) tags.push("▪");
  const mark = tags.join("").slice(0, 3);
  const room = Math.max(1, inner.columns - (mark ? mark.length + 1 : 0));
  const ly = inner.y + Math.max(0, Math.floor((inner.rows - 1) / 2));
  // Text carries its own background: without it a lit pad's label would sit on the terminal's.
  const bg = hot ? cell.color : undefined;
  text(frame, inner.x, ly, cell.label.slice(0, room), { fg: labelFg, bg, bold: true }, inner);
  if (mark) text(frame, inner.x + inner.columns - mark.length, ly, mark, { fg: hot ? 0 : cell.muted ? P.red : cell.color, bg, bold: true });
  if (cell.level < 0.995) {
    const barY = rect.y + rect.rows - 1;
    const filled = Math.max(1, Math.round(cell.level * (rect.columns - 2)));
    for (let i = 0; i < filled; i++) text(frame, rect.x + 1 + i, barY, "━", { fg: cell.color });
  }
}

/** Two buttons a row, in this order, per column. */
const LEFT_ROWS = [
  ["sample", "seq"],
  ["padfx", "knobfx"],
  ["chop", "loop"],
  ["mute", "16levels"],
];
const RIGHT_ROWS = [
  ["shift", "padbank"],
  ["sampleselect", "taptempo"],
  ["noterepeat", "erase"],
  ["samplerecord", "seqrecord"],
  ["stop", "play"],
];

export function drawChassis(frame: Frame, rect: Rect, m: ChassisModel): { lcd: Rect; controls: Control[]; side: Rect } | null {
  const geo = chassisGeometry(rect);
  if (!geo) return null;
  const { lcd, padW, padH } = geo;
  const { x, y } = rect;
  const w = rect.columns;
  const h = rect.rows;
  const controls: Control[] = [];
  const b = (id: string) => BY_ID.get(id) as Binding;
  const statusY = y + h - 2;
  const legendY = y + h - 1;
  const leftA = x + 1;
  const leftB = leftA + BTN_W + 1;
  const rightA = x + w - 2 * BTN_W - 2;
  const rightB = rightA + BTN_W + 1;

  // ---- Title ----
  text(frame, x + 1, y, "AKAI", { fg: P.red, bold: true });
  text(frame, x + 6, y, "professional", { fg: P.grey });
  text(frame, x + w - 11, y, "MPC SAMPLE", { fg: P.red, bold: true });
  const tx = lcd.x + Math.max(0, Math.floor((lcd.columns - m.transport.length) / 2));
  text(frame, tx, y, m.transport, { fg: P.text, bold: true }, { x: lcd.x, y, columns: lcd.columns, rows: 1 });

  // ---- MAIN VOLUME, bank letter, meters ----
  text(frame, leftA, y + 1, "MAIN VOLUME", { fg: P.text, bold: true });
  text(frame, leftA + 12, y + 1, turnKeys(b("mainvolume")), { fg: P.grey });
  const vol: Rect = { x: leftA, y: y + 2, columns: 18, rows: 3 };
  slider(frame, vol, { label: "", display: "", value: m.mainVolume, active: false }, m.dragging === "mainvolume");
  controls.push({ id: "mainvolume", rect: vol });
  text(frame, leftA + 20, y + 3, `BANK ${m.bank}`, { fg: P.yellow, bold: true });
  if (m.meters.showInput) {
    meter(frame, leftA, y + 5, 2 * BTN_W, "IN", m.meters.input);
  } else {
    meter(frame, leftA, y + 5, 2 * BTN_W, "L ", m.meters.l);
    meter(frame, leftA, y + 6, 2 * BTN_W, "R ", m.meters.r);
  }

  // ---- Left buttons ----
  LEFT_ROWS.forEach((row, r) => {
    row.forEach((id, c) => button(frame, controls, b(id), { x: c ? leftB : leftA, y: y + 8 + r * 3, columns: BTN_W, rows: 2 }, m));
  });

  // ---- Fader ----
  const faderTop = y + 21;
  const fader: Rect = { x: leftA + 1, y: faderTop + 1, columns: 3, rows: Math.max(3, statusY - faderTop - 2) };
  const hot = m.dragging === "fader";
  text(frame, leftA, faderTop, `FADER ${turnKeys(b("fader"))}`, { fg: hot ? P.yellow : P.text, bold: true });
  for (let i = 0; i < fader.rows; i++) text(frame, fader.x + 1, fader.y + i, "│", { fg: P.grey });
  const handleY = fader.y + Math.round((1 - m.fader.value) * Math.max(0, fader.rows - 1));
  text(frame, fader.x, handleY, "▐█▌", { fg: hot ? P.black : P.text, bg: hot ? P.yellow : P.grey, bold: true });
  text(frame, leftA + 6, fader.y + 1, m.fader.on ? m.fader.label : "OFF", { fg: P.text });
  text(frame, leftA + 6, fader.y + 2, m.fader.on ? m.fader.display : "", { fg: P.grey });
  controls.push({ id: "fader", rect: fader });

  // ---- B1-B3 over the screen ----
  const bw = Math.floor((lcd.columns + 2 - 2) / 3);
  for (let i = 0; i < 3; i++) {
    const def = m.bLabels[i] ?? { label: "", active: false };
    const r: Rect = { x: lcd.x - 1 + i * (bw + 1), y: y + 1, columns: bw, rows: 1 };
    const label = `${primaryKey(b(`b${i + 1}`))} B${i + 1} ${def.label}`;
    if (def.active) paint(frame, r, { inverse: true });
    text(frame, r.x, r.y, label, { fg: def.label ? P.yellow : P.grey, bold: !!def.label, inverse: def.active }, r);
    controls.push({ id: `b${i + 1}`, rect: r });
  }

  // ---- The screen ----
  drawBox(frame.cells, { x: lcd.x - 1, y: lcd.y - 1, columns: lcd.columns + 2, rows: lcd.rows + 2 }, { border: "rounded", style: frame.styles.style({ fg: P.grey }) });
  paint(frame, lcd, { bg: P.black });

  // ---- K1-K3 ----
  const knobY = lcd.y + lcd.rows + 1;
  const kw = Math.floor((lcd.columns + 2 - 2) / 3);
  for (let i = 0; i < 3; i++) {
    const view = m.knobs[i] ?? { label: "", display: "", value: 0, active: false };
    const kr: Rect = { x: lcd.x - 1 + i * (kw + 1), y: knobY, columns: kw, rows: 3 };
    const dragging = m.dragging === `k${i + 1}`;
    slider(frame, kr, view, dragging);
    const keys = turnKeys(b(`k${i + 1}`));
    const caption = `K${i + 1} ${view.label}`;
    text(frame, kr.x, knobY + 3, caption, { fg: view.active || dragging ? P.yellow : P.text, bold: true }, { ...kr, y: knobY + 3, rows: 1 });
    if (caption.length + keys.length + 1 <= kw) text(frame, kr.x + kw - keys.length, knobY + 3, keys, { fg: P.grey });
    text(frame, kr.x, knobY + 4, view.display || "—", { fg: P.grey }, { ...kr, y: knobY + 4, rows: 1 });
    controls.push({ id: `k${i + 1}`, rect: kr });
  }

  // ---- Pads: pad 1 bottom-left; each row's SHIFT functions printed under it ----
  const gridW = 4 * padW + 3;
  const gridX = lcd.x - 1 + Math.max(0, Math.floor((lcd.columns + 2 - gridW) / 2));
  const padsY = knobY + 5;
  for (let r = 0; r < 4; r++) {
    const rowY = padsY + r * (padH + 1);
    for (let c = 0; c < 4; c++) {
      const i = (3 - r) * 4 + c;
      const pr: Rect = { x: gridX + c * (padW + 1), y: rowY, columns: padW, rows: padH };
      padCell(frame, pr, m.pads[i] ?? { label: "", color: P.grey, flash: 0, level: 1, muted: false, used: false, slice: false, reverse: false, noteOn: false, loop: false, marked: false }, m.cursor === i);
      controls.push({ id: `pad${i + 1}`, rect: pr });
      const short = BY_ID.get(`pad${i + 1}`)?.short ?? "";
      text(frame, pr.x, rowY + padH, short, { fg: P.red, bold: m.shift, dim: !m.shift }, { x: pr.x, y: rowY + padH, columns: padW + 1, rows: 1 });
    }
  }

  // ---- Encoder and -/+ ----
  const enc: Rect = { x: rightA, y: y + 1, columns: BTN_W, rows: 3 };
  const encInner = drawBox(frame.cells, enc, { border: "rounded", style: frame.styles.style({ fg: m.dragging === "encoder" ? P.yellow : P.grey }) });
  const encLabel = "← ⏎ →";
  text(frame, encInner.x + Math.max(0, Math.floor((encInner.columns - encLabel.length) / 2)), encInner.y, encLabel, { fg: P.text, bold: true }, encInner);
  text(frame, rightA, y + 4, `ENC ${m.encoder}`, { fg: P.grey }, { x: rightA, y: y + 4, columns: BTN_W, rows: 1 });
  controls.push({ id: "encoder", rect: enc });
  button(frame, controls, b("minus"), { x: rightB, y: y + 1, columns: BTN_W, rows: 2 }, m, "− MINUS");
  button(frame, controls, b("plus"), { x: rightB, y: y + 3, columns: BTN_W, rows: 2 }, m, "+ PLUS");

  // ---- Right buttons ----
  RIGHT_ROWS.forEach((row, r) => {
    row.forEach((id, c) => button(frame, controls, b(id), { x: c ? rightB : rightA, y: y + 6 + r * 3, columns: BTN_W, rows: 2 }, m));
  });

  // ---- Status and legend ----
  const clip = (row: number): Rect => ({ x, y: row, columns: w, rows: 1 });
  const status = m.audioError ? `! AUDIO: ${m.audioError}` : `term-mpc — ${m.status}`;
  text(frame, x + 1, statusY, status, { fg: m.audioError ? P.red : P.text }, clip(statusY));
  text(frame, x + 1, legendY, m.legend, { fg: P.grey }, clip(legendY));

  // The free space under the transport buttons (the first-song guide draws there).
  const sideY = y + 6 + RIGHT_ROWS.length * 3;
  const side: Rect = { x: rightA, y: sideY, columns: 2 * BTN_W + 1, rows: Math.max(0, statusY - sideY) };
  return { lcd, controls, side };
}

/** Panel controls the chassis must draw (every binding marked `panel`). */
export const PANEL_IDS = BINDINGS.filter((x) => x.panel).map((x) => x.id);
