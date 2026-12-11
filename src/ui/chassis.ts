// The MPC Sample's top panel, drawn from the binding table in the hardware's
// arrangement. Across the top: AKAI with B1-B3 over the display and MPC
// SAMPLE, then MAIN VOLUME and the A-H bank letters, the display, the L/R
// meters and the speaker grille. Below it, the MODE buttons, SHIFT/PAD BANK,
// the fader and ERASE/NOTE REPEAT on the left; K1-K3 over the pads, each
// pad's number and SHIFT function printed under it, in the middle; the PAD
// PLAY buttons, SAMPLE SELECT/TAP TEMPO, the encoder, -/+, the record pair
// and STOP/PLAY on the right.
//
// The device has a natural size (MAX_W x MAX_H): a bigger terminal shows it
// at that size, centred, rather than stretching any part. Buttons are filled
// caps: bright when in effect, normal when available, dark when they do
// nothing on this screen (from live.ts).
import { drawBox, paint, text, type Frame, type Rect } from "tui";
import { BINDINGS, BY_ID, primaryKey, turnKeys, type Binding } from "./bindings.ts";
import { drawBankLetter, drawCap, drawDial, drawLedMeter, drawWheel, type Light } from "./panelart.ts";
import type { Control } from "./state.ts";

export interface PadCell {
  /** Number and name, for the compact console. */
  label: string;
  /** The name alone: the chassis prints the number under the pad. */
  name: string;
  /** ANSI palette index for this pad's colour. */
  color: number;
  /** 0..1 hit flash. */
  flash: number;
  /** 0..1 playback level (a bar is drawn on the bottom edge when < 100%). */
  level: number;
  /** The outline glows in the pad's colour (it holds a sample, a sequence with notes, ...). */
  lit: boolean;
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
  pads: PadCell[];
  cursor: number;
  knobs: KnobView[];
  fader: { label: string; display: string; value: number; on: boolean };
  mainVolume: number;
  /** Current bank, 0 = A. */
  bank: number;
  /** Output peaks 0..1, or the input peak while sampling. */
  meters: { l: number; r: number; input: number; showInput: boolean };
  /** Ids of lit (active) controls. */
  lit: Set<string>;
  /** Ids of panel controls that do something now; the rest are drawn dark. */
  live: Set<string>;
  /** The audio output is running (the green LED under the bank letter). */
  power: boolean;
  shift: boolean;
  encoder: string;
  /** Playhead, sequence and tempo; flags (record, metronome, player) on the line under it. */
  transport: [string, string];
  /** The current project, always shown. */
  project: string;
  /** Control id being dragged with the mouse. */
  dragging: string | null;
  status: string;
  legend: string;
  audioError: string | null;
  /** The first-song guide is open: it takes the meters' and the speaker's place. */
  guide: boolean;
}

/** ANSI palette indices; "default" follows the terminal's own colours. */
const PAD_FILL = 238;
const P = { black: 0, red: 9, green: 10, yellow: 11, blue: 39, cyan: 14, white: 15, grey: 8, text: 7, orange: 208 };

const BTN_W = 13;
/** Two buttons and the gap between them. */
const SIDE = 2 * BTN_W + 1;
const BANKS = "ABCDEFGH";
const EMPTY_PAD: PadCell = { label: "", name: "", color: P.grey, flash: 0, level: 1, lit: false, muted: false, used: false, slice: false, reverse: false, noteOn: false, loop: false, marked: false };

/** The device's natural size: above it, it is drawn at this size, centred. */
export const MAX_W = 122;
export const MAX_H = 46;

export interface ChassisGeometry {
  /** The whole device, centred in the terminal. */
  device: Rect;
  /** Inside the display's bezel, tab row included: as wide as the pad grid. */
  lcd: Rect;
  padW: number;
  padH: number;
  /** Columns between pads. */
  gap: number;
  /** Left edge of the pad grid (its width is 4 * padW + 3 * gap). */
  gridX: number;
}

/** Fits the chassis to the terminal; null when there isn't room. */
export function chassisGeometry(rect: Rect): ChassisGeometry | null {
  const w = Math.min(MAX_W, rect.columns);
  const h = Math.min(MAX_H, rect.rows);
  if (w < 88 || h < 36) return null;
  const device: Rect = { x: rect.x + Math.floor((rect.columns - w) / 2), y: rect.y + Math.floor((rect.rows - h) / 2), columns: w, rows: h };
  const centerW = w - 2 * (SIDE + 2);
  const padW = Math.max(6, Math.min(14, Math.floor((centerW - 5) / 4)));
  // A second column between the biggest pads leaves room for every SHIFT name in full.
  const gap = padW === 14 && centerW - 2 >= 4 * padW + 6 ? 2 : 1;
  const gridW = 4 * padW + 3 * gap;
  // Title row, the bezel, K1-K3 (4 rows), the pads with a label row each, status and legend.
  const lcdRows = (ph: number) => h - 1 - 2 - 4 - 4 * (ph + 1) - 2;
  let padH = 3;
  while (padH < 5 && lcdRows(padH + 1) >= 12) padH++;
  const gridX = device.x + SIDE + 2 + Math.floor((centerW - gridW) / 2);
  const lcd: Rect = { x: gridX, y: device.y + 2, columns: gridW, rows: lcdRows(padH) };
  if (lcd.rows < 5) return null;
  return { device, lcd, padW, padH, gap, gridX };
}

function lightOf(m: ChassisModel, id: string): Light {
  return m.lit.has(id) ? "lit" : m.live.has(id) ? "on" : "off";
}

/** One panel button: a filled cap with its name and key, the SHIFT function printed under it. */
function button(frame: Frame, controls: Control[], b: Binding, rect: Rect, m: ChassisModel, label = b.label): void {
  const light = lightOf(m, b.id);
  drawCap(frame, rect, b.id, label, primaryKey(b), light);
  const under: Rect = { ...rect, y: rect.y + 1, rows: 1 };
  if (b.shiftLabel && rect.rows > 1) {
    // Lit red while SHIFT is armed, as the hardware lights its SHIFT functions.
    const on = m.shift && light !== "off";
    text(frame, rect.x + 1, rect.y + 1, b.shiftLabel, { fg: on ? 196 : 124, bold: on, dim: !on }, under);
  } else if (b.id === "shift" && rect.rows > 1) {
    text(frame, rect.x + 1, rect.y + 1, m.shift ? "red names ON" : "+ red names", { fg: m.shift ? 196 : 245, bold: m.shift }, under);
  }
  controls.push({ id: b.id, rect });
}

/** A pair of buttons side by side at row y of a column starting at x. */
function pair(frame: Frame, controls: Control[], m: ChassisModel, x: number, y: number, ids: [string, string]): void {
  ids.forEach((id, c) => button(frame, controls, BY_ID.get(id) as Binding, { x: x + c * (BTN_W + 1), y, columns: BTN_W, rows: 2 }, m));
}

/** A section heading ruled across a column: ─── MODE ───. */
function heading(frame: Frame, x: number, y: number, label: string): void {
  const side = Math.max(0, Math.floor((SIDE - label.length - 2) / 2));
  const line = `${"─".repeat(side)} ${label} ${"─".repeat(SIDE - side - label.length - 2)}`;
  text(frame, x, y, line, { fg: P.grey });
  text(frame, x + side + 1, y, label, { fg: P.text, bold: true });
}

function hmeter(frame: Frame, x: number, y: number, width: number, label: string, peak: number): void {
  const db = peak > 0 ? 20 * Math.log10(peak) : -96;
  const cells = width - label.length - 1;
  const lit = Math.round(Math.max(0, Math.min(1, (db + 48) / 48)) * cells);
  text(frame, x, y, label, { fg: P.grey });
  for (let i = 0; i < cells; i++) {
    const at = i / Math.max(1, cells - 1);
    const fg = i >= lit ? P.grey : at > 0.9 ? P.red : at > 0.6 ? P.yellow : P.green;
    text(frame, x + label.length + 1 + i, y, i < lit ? "█" : "·", { fg });
  }
}

/** A pad: a grey filled pad, outlined in its colour (white and heavy when selected), filled in colour on a hit. */
function padCell(frame: Frame, rect: Rect, cell: PadCell, selected: boolean, shift: boolean): void {
  const hot = cell.flash > 0.5;
  const border = cell.marked ? P.red : selected ? P.yellow : cell.slice ? P.cyan : hot || cell.lit ? cell.color : 240;
  const inner = drawBox(frame.cells, rect, { border: selected || cell.marked ? "heavy" : "rounded", style: frame.styles.style({ fg: border, bold: selected }) });
  const bg = hot ? cell.color : PAD_FILL;
  paint(frame, inner, { bg });
  const labelFg = hot ? 0 : shift ? 244 : cell.muted ? P.red : P.white;
  const tags: string[] = [];
  if (cell.muted) tags.push("M");
  if (cell.loop) tags.push("L");
  if (cell.reverse) tags.push("R");
  if (cell.noteOn) tags.push("H");
  if (tags.length === 0 && cell.used) tags.push("▪");
  const mark = tags.join("").slice(0, 3);
  const room = Math.max(1, inner.columns - (mark ? mark.length + 1 : 0));
  const ly = inner.y + Math.max(0, Math.floor((inner.rows - 1) / 2));
  text(frame, inner.x, ly, cell.name.slice(0, room), { fg: labelFg, bg, bold: !shift }, inner);
  if (mark) text(frame, inner.x + inner.columns - mark.length, ly, mark, { fg: hot ? 0 : cell.muted ? P.red : cell.color, bg, bold: true });
  if (cell.level < 0.995) {
    const barY = rect.y + rect.rows - 1;
    const filled = Math.max(1, Math.round(cell.level * (rect.columns - 2)));
    for (let i = 0; i < filled; i++) text(frame, rect.x + 1 + i, barY, "━", { fg: cell.color });
  }
}

/** The five-LED L/R meters (IN while sampling) and the speaker grille, right of the display. */
function speaker(frame: Frame, m: ChassisModel, mx: number, lcd: Rect, bezel: Rect, edge: number): void {
  const rows = Math.min(lcd.rows - 1, 9);
  const top = lcd.y + Math.floor((lcd.rows - 1 - rows) / 2);
  drawLedMeter(frame, mx, top, rows, m.meters.showInput ? m.meters.input : m.meters.l);
  drawLedMeter(frame, mx + 2, top, rows, m.meters.showInput ? m.meters.input : m.meters.r);
  text(frame, mx, top + rows, m.meters.showInput ? "IN " : "L R", { fg: P.grey });
  const grille: Rect = { x: mx + 5, y: bezel.y, columns: edge - (mx + 5), rows: bezel.rows };
  if (grille.columns >= 6) {
    const holes = drawBox(frame.cells, grille, { border: "rounded", style: frame.styles.style({ fg: P.grey }) });
    for (let r = 0; r < holes.rows; r++)
      text(frame, holes.x, holes.y + r, (r % 2 ? " ·" : "· ").repeat(Math.ceil(holes.columns / 2)), { fg: P.grey, dim: true }, holes);
  }
}

/** A round knob, its turn keys to the left. */
function knob(frame: Frame, rect: Rect, view: KnobView, keys: string, live: boolean, hot: boolean): void {
  // Keys to the left of a centred dial when there is room, else the dial at the left and the keys after it.
  const left = Math.floor((rect.columns - 7) / 2) - 1 >= keys.length;
  const dx = left ? rect.x + Math.floor((rect.columns - 7) / 2) : rect.x;
  drawDial(frame, dx, rect.y, view.value, view.active || hot ? P.yellow : 39, live);
  const kx = left ? rect.x : dx + 8;
  text(frame, kx, rect.y + 1, keys, { fg: P.grey, dim: !live }, { ...rect, rows: 1, y: rect.y + 1, columns: rect.x + rect.columns - kx });
}

export function drawChassis(frame: Frame, rect: Rect, m: ChassisModel): { lcd: Rect; controls: Control[]; side: Rect; device: Rect } | null {
  const geo = chassisGeometry(rect);
  if (!geo) return null;
  const { lcd, padW, padH, gap, gridX, device } = geo;
  const { x, y } = device;
  const w = device.columns;
  const h = device.rows;
  const controls: Control[] = [];
  const b = (id: string) => BY_ID.get(id) as Binding;
  const statusY = y + h - 2;
  const legendY = y + h - 1;
  const leftA = x + 1;
  const rightA = x + w - SIDE - 1;
  const bezel: Rect = { x: lcd.x - 1, y: lcd.y - 1, columns: lcd.columns + 2, rows: lcd.rows + 2 };
  const below = bezel.y + bezel.rows;

  // ---- Title row: AKAI, B1-B3 over the display, MPC SAMPLE ----
  text(frame, x + 1, y, "AKAI", { fg: P.red, bold: true });
  text(frame, x + 6, y, "professional", { fg: P.grey });
  text(frame, x + w - 11, y, "MPC SAMPLE", { fg: P.red, bold: true });
  const bw = Math.floor(bezel.columns / 3);
  for (let i = 0; i < 3; i++) {
    const id = `b${i + 1}`;
    const r: Rect = { x: bezel.x + i * bw, y, columns: bw, rows: 1 };
    const cap = ` B${i + 1} ${primaryKey(b(id))} `;
    const cw = Math.min(bw - 2, cap.length + 2);
    drawCap(frame, { x: r.x + Math.max(0, Math.floor((bw - cw) / 2)), y, columns: cw, rows: 1 }, id, `B${i + 1}`, primaryKey(b(id)), m.live.has(id) ? "on" : "off");
    controls.push({ id, rect: r });
  }

  // ---- MAIN VOLUME, the bank letter and its LED, the transport ----
  text(frame, leftA, y + 1, "MAIN VOLUME", { fg: P.text, bold: true });
  text(frame, leftA + 12, y + 1, turnKeys(b("mainvolume")), { fg: P.grey });
  const vol: Rect = { x: leftA, y: y + 2, columns: 18, rows: 3 };
  drawDial(frame, leftA + 2, y + 2, m.mainVolume, m.dragging === "mainvolume" ? P.yellow : 39, true);
  text(frame, leftA + 11, y + 3, `${Math.round(m.mainVolume * 100)}%`, { fg: P.grey });
  controls.push({ id: "mainvolume", rect: vol });
  drawBankLetter(frame, leftA + 20, y + 1, BANKS[m.bank] ?? "A");
  text(frame, leftA + 24, y + 4, "●", { fg: m.power ? 46 : 22, bold: m.power });
  const strip: Rect = { x: leftA, y: 0, columns: SIDE, rows: 1 };
  text(frame, leftA, y + 5, m.project, { fg: P.grey }, { ...strip, y: y + 5 });
  text(frame, leftA, y + 6, m.transport[0], { fg: P.text, bold: true }, { ...strip, y: y + 6 });
  text(frame, leftA, y + 7, m.transport[1], { fg: P.grey }, { ...strip, y: y + 7 });

  // ---- The display, then the meters and the speaker grille ----
  drawBox(frame.cells, bezel, { border: "rounded", style: frame.styles.style({ fg: P.grey }) });
  paint(frame, lcd, { bg: P.black });
  const mx = bezel.x + bezel.columns + 2;
  const side: Rect = { x: mx, y: bezel.y, columns: x + w - mx, rows: bezel.rows };
  if (!m.guide) speaker(frame, m, mx, lcd, bezel, x + w - 1);
  else {
    // The guide has the meters' place: they move under the transport, across.
    const lvl = m.meters.showInput ? [["IN", m.meters.input]] : [["L ", m.meters.l], ["R ", m.meters.r]];
    lvl.forEach(([label, peak], i) => hmeter(frame, leftA, y + 9 + i, SIDE, label as string, peak as number));
  }

  // ---- Left column: MODE, SHIFT/PAD BANK, the fader, ERASE/NOTE REPEAT ----
  heading(frame, leftA, below, "MODE");
  pair(frame, controls, m, leftA, below + 1, ["sample", "seq"]);
  pair(frame, controls, m, leftA, below + 3, ["padfx", "knobfx"]);
  pair(frame, controls, m, leftA, below + 6, ["shift", "padbank"]);
  const faderTop = below + 9;
  const fader: Rect = { x: leftA + 2, y: faderTop + 1, columns: 3, rows: Math.max(3, statusY - 3 - faderTop - 1) };
  const hot = m.dragging === "fader";
  const faderLive = m.live.has("fader");
  text(frame, leftA, faderTop, `FADER ${turnKeys(b("fader"))}`, { fg: hot ? P.yellow : faderLive ? P.text : P.grey, bold: faderLive });
  for (let i = 0; i < fader.rows; i++) text(frame, fader.x + 1, fader.y + i, "│", { fg: P.grey });
  const handleY = fader.y + Math.round((1 - m.fader.value) * Math.max(0, fader.rows - 1));
  text(frame, fader.x, handleY, "▐█▌", { fg: hot ? P.black : faderLive ? P.text : P.grey, bg: hot ? P.yellow : faderLive ? P.grey : 236, bold: true });
  // The fader LED, brighter for a higher value.
  const led = m.fader.on ? m.fader.value : 0;
  text(frame, fader.x + 5, fader.y + Math.floor(fader.rows / 2), "▮", { fg: led > 0.66 ? P.white : led > 0.2 ? P.text : P.grey, bold: led > 0.66, dim: led <= 0.2 });
  text(frame, leftA + 9, fader.y + 1, m.fader.on ? m.fader.label : "OFF", { fg: faderLive ? P.text : P.grey }, { x: leftA + 9, y: fader.y + 1, columns: SIDE - 9, rows: 1 });
  text(frame, leftA + 9, fader.y + 2, m.fader.on ? m.fader.display : "", { fg: P.grey }, { x: leftA + 9, y: fader.y + 2, columns: SIDE - 9, rows: 1 });
  controls.push({ id: "fader", rect: fader });
  pair(frame, controls, m, leftA, statusY - 2, ["erase", "noterepeat"]);

  // ---- K1-K3 over the pads ----
  const knobY = below;
  const kw = Math.floor((bezel.columns - 2) / 3);
  for (let i = 0; i < 3; i++) {
    const id = `k${i + 1}`;
    const view = m.knobs[i] ?? { label: "", display: "", value: 0, active: false };
    const kr: Rect = { x: bezel.x + i * (kw + 1), y: knobY, columns: kw, rows: 3 };
    const dragging = m.dragging === id;
    const live = m.live.has(id);
    knob(frame, kr, view, turnKeys(b(id)), live, dragging);
    const head = `K${i + 1} `;
    const caption: Rect = { ...kr, y: knobY + 3, rows: 1 };
    const fg = !live ? P.grey : view.active || dragging ? P.yellow : P.text;
    text(frame, kr.x, knobY + 3, head, { fg, bold: live }, caption);
    const value = view.display || "—";
    // The whole name or none: the value carries the takeover arrow, so it always shows.
    if (head.length + view.label.length + 1 + value.length <= kw) text(frame, kr.x + head.length, knobY + 3, view.label, { fg }, caption);
    text(frame, kr.x + kw - value.length, knobY + 3, value, { fg: P.grey }, caption);
    controls.push({ id, rect: kr });
  }

  // ---- Pads: pad 1 bottom-left; each pad's number and SHIFT function under it ----
  const padsY = knobY + 4;
  // Under every pad: its number and full SHIFT name when all fit; else the number moves into the pad's
  // top edge and the full (or, failing that, short) name has the row to itself.
  const room = padW + gap - 1;
  const padBindings = BINDINGS.filter((p) => p.group === "pad");
  const withNumber = padBindings.every((p) => `${(p.arg ?? 0) + 1} ${p.shiftLabel ?? ""}`.length <= room);
  const full = withNumber || padBindings.every((p) => (p.shiftLabel ?? "").length <= room);
  for (let r = 0; r < 4; r++) {
    const rowY = padsY + r * (padH + 1);
    for (let c = 0; c < 4; c++) {
      const i = (3 - r) * 4 + c;
      const pr: Rect = { x: gridX + c * (padW + gap), y: rowY, columns: padW, rows: padH };
      padCell(frame, pr, m.pads[i] ?? EMPTY_PAD, m.cursor === i, m.shift);
      controls.push({ id: `pad${i + 1}`, rect: pr });
      const pb = BY_ID.get(`pad${i + 1}`);
      const num = String(i + 1);
      const fn = (full ? pb?.shiftLabel : pb?.short) ?? "";
      const under: Rect = { x: pr.x, y: rowY + padH, columns: room, rows: 1 };
      const numStyle = { fg: m.shift ? 245 : P.text, dim: m.shift };
      if (withNumber) text(frame, pr.x, rowY + padH, num, numStyle, under);
      else text(frame, pr.x + 1, rowY, num, numStyle, { ...pr, rows: 1 });
      text(frame, pr.x + (withNumber ? num.length + 1 : 0), rowY + padH, fn, { fg: m.shift ? 196 : 124, bold: m.shift }, under);
    }
  }

  // ---- Right column: PAD PLAY, SAMPLE SELECT/TAP TEMPO, encoder, -/+, record, transport ----
  heading(frame, rightA, below, "PAD PLAY");
  pair(frame, controls, m, rightA, below + 1, ["chop", "mute"]);
  pair(frame, controls, m, rightA, below + 3, ["loop", "16levels"]);
  pair(frame, controls, m, rightA, below + 6, ["sampleselect", "taptempo"]);
  const enc: Rect = { x: rightA + Math.floor((SIDE - BTN_W) / 2), y: below + 9, columns: BTN_W, rows: 3 };
  drawWheel(frame, enc, m.dragging === "encoder" ? P.yellow : P.grey, m.live.has("encoder"));
  const encCap = `ENC ${m.encoder}`;
  text(frame, rightA + Math.max(0, Math.floor((SIDE - encCap.length) / 2)), enc.y + 3, encCap, { fg: P.grey }, { x: rightA, y: enc.y + 3, columns: SIDE, rows: 1 });
  controls.push({ id: "encoder", rect: enc });
  pair(frame, controls, m, rightA, below + 13, ["minus", "plus"]);
  pair(frame, controls, m, rightA, statusY - 4, ["samplerecord", "seqrecord"]);
  pair(frame, controls, m, rightA, statusY - 2, ["stop", "play"]);

  // ---- Status and legend ----
  const clip = (row: number): Rect => ({ x, y: row, columns: w, rows: 1 });
  const status = m.audioError ? `! AUDIO: ${m.audioError}` : `term-mpc — ${m.status}`;
  text(frame, x + 1, statusY, status, { fg: m.audioError ? P.red : P.text }, clip(statusY));
  text(frame, x + 1, legendY, m.legend, { fg: P.grey }, clip(legendY));

  return { lcd, controls, side, device };
}

/** Panel controls the chassis must draw (every binding marked `panel`). */
export const PANEL_IDS = BINDINGS.filter((x) => x.panel).map((x) => x.id);
