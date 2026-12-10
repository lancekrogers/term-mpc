import { drawBox, text, type Frame, type Rect, type StyleInput } from "tui";
import { type Audio } from "../../audiofile.ts";
import { type Pad } from "../../model.ts";
import { peaks } from "../../sampleedit.ts";
import { type Sample } from "../../wav.ts";
import { link } from "../ctx.ts";
import { armed } from "../modifiers.ts";
import { C, type State, clamp, globalPad, sampleOf } from "../state.ts";
import { chopPage } from "./chop.ts";
import { drawParamRow, titleCase, type ParamCell } from "./lcd.ts";
import { padLabel } from "./seqtools.ts";
import { normalize } from "./sample-edits.ts";
import { PAGES, adjustSel, cycleSel, encoderSlots, framesOf, pageKnobs, viewRange, zoomPoint, type Page } from "./sample-params.ts";
import { editPad, sui } from "./sample-state.ts";
import type { ButtonDef, KnobDef, Screen } from "./types.ts";

/** The page the knobs show: B1-B3 pick it; in Chop the TRIM page is the chop page. */
export function pageOf(state: State): Page {
  const page = PAGES[clamp(state.knobPage, 0, PAGES.length - 1)];
  return state.mode === "chop" && page === PAGES[0] ? chopPage : page;
}

/** K1-K3 (or SHIFT+K1-K3) of the current page. */
export function sampleKnobs(state: State, shift = false): (KnobDef | null)[] {
  return pageKnobs(state, pageOf(state), shift);
}

function setPage(state: State, index: number): void {
  state.knobPage = index;
  const first = encoderSlots(pageOf(state))[0] ?? { k: 0, shift: false };
  sui(state).sel = { ...first };
  state.knobSel = first.k;
  state.status = `${pageOf(state).name} page`;
}

/** B1-B3: each cycles through its own pages (B1 Trim / Mix / Amp Env, B2 Tune / Play, B3 Filter / Filt Env). */
export function pageButtons(state: State): ButtonDef[] {
  return [0, 1, 2].map((b) => {
    const pages = PAGES.map((p, i) => (p.button === b ? i : -1)).filter((i) => i >= 0);
    const at = pages.indexOf(state.knobPage);
    const shown = at >= 0 ? state.knobPage : pages[0];
    const name = state.mode === "chop" && shown === 0 ? chopPage.name : PAGES[shown].name;
    return { label: name, tab: titleCase(name), active: at >= 0, press: () => setPage(state, at >= 0 ? pages[(at + 1) % pages.length] : pages[0]) };
  });
}

export function toggleLoopLock(state: State): void {
  const p = editPad(state);
  p.loopLock = !p.loopLock;
  if (p.loopLock) p.loopPoint = p.start;
  state.status = `loop lock ${p.loopLock ? "on — loop starts at the start point" : "off"}`;
}

/** Encoder, push and -/+ on the Sample pages adjust the parameters at the bottom of the screen. */
export const paramControls: Pick<Screen, "encoder" | "push" | "minusPlus"> = {
  encoder: { label: "adjust", turn: (state, dir) => adjustSel(state, pageOf(state), dir) },
  push: { label: "next param", press: (state, shift) => cycleSel(state, pageOf(state), !!shift) },
  minusPlus: { label: "adjust", press: (state, dir) => adjustSel(state, pageOf(state), dir) },
};

export const sampleScreen: Screen = {
  id: "sample",
  title: "SAMPLE",
  draw: (state, frame, rect) => drawSampleScreen(state, frame, rect, false),
  knobs: (state) => sampleKnobs(state),
  shiftKnobs: (state) => sampleKnobs(state, true),
  buttons: pageButtons,
  shiftButtons: (state) => [
    { label: "LOOP LOCK", press: () => toggleLoopLock(state), active: editPad(state).loopLock },
    { label: "NORMALIZE", press: () => normalize(state) },
    null,
  ],
  ...paramControls,
  enter: (state) => {
    state.status = "pads play · B1-B3 pages · CHOP (5) chops this pad · SAMPLE REC (F9) records";
  },
};

export function boxFor(state: State, frame: Frame, rect: Rect, title: string): Rect {
  return drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style({ fg: C.line }),
    title: ` ${title} `,
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
}

const SIXTEEN: Record<string, string> = { velocity: "VEL", filter: "FILT", tune: "TUNE" };

/** The four boxed icons at the right of the name line: Note On, Reverse, Loop, 16 Levels. */
export function padIcons(state: State, p: Pad): { text: string; on: boolean }[] {
  return [
    { text: "♪", on: p.noteOn },
    { text: "◀", on: p.reverse },
    { text: "↻", on: p.loop },
    { text: "16", on: state.project.sixteenLevels.on },
  ];
}

/** States the hardware shows elsewhere (pad lights, its own pages), written out before the icons. */
function padFlags(state: State, p: Pad): { text: string; color: number }[] {
  const six = state.project.sixteenLevels;
  return [
    { text: `16:${SIXTEEN[six.type]}`, on: six.on, color: C.accent },
    { text: "FULL", on: state.project.fullLevel, color: C.accent },
    { text: p.warpMode === "pitch" ? "WARP:P" : "WARP:S", on: p.warp !== "off", color: C.accent },
    { text: "MUTE", on: p.mute, color: C.rec },
  ].filter((f) => f.on);
}

/** The K1-K3 row: the page's parameters, the selected one bracketed, a bar under each. */
export function knobCells(knobs: (KnobDef | null)[], selected: number): (ParamCell | null)[] {
  return knobs.map((k, i) => (k ? { label: titleCase(k.label), value: k.display, meter: k.meter, selected: i === selected } : null));
}

/**
 * The Sample page as the hardware draws it: the pad and sample name with the
 * state icons, the stereo waveform between two rulers with its start, end
 * and loop markers, and the three knob parameters along the bottom.
 */
export function drawSampleScreen(state: State, frame: Frame, rect: Rect, chop: boolean): void {
  if (rect.rows < 3 || rect.columns < 20) return;
  const p = editPad(state);
  const slices = chop ? p.chop.points.length : 0;
  const local = chop ? state.chopSource : state.cursor;
  const sample = sampleOf(state, local);
  const audio = p.sample ? link.buffers.get(p.sample) : undefined;
  const frames = framesOf(state, p);

  // Name line: A01 and the sample's name; the boxed icons at the right.
  const name = sample ? sample.name.replace(/\.[a-z0-9]+$/i, "") : "(empty)";
  const id = padLabel(globalPad(state, local));
  const head = chop ? `${id}  CHOP · ${slices} slice${slices === 1 ? "" : "s"} · ${p.chop.type.toUpperCase()}  ${name}` : `${id}  ${name}`;
  let x = rect.x + rect.columns;
  for (const icon of padIcons(state, p).reverse()) {
    const box = `[${icon.text}]`;
    x -= box.length;
    text(frame, x, rect.y, box, icon.on ? { fg: C.slice, bold: true } : { fg: C.faint, dim: true });
  }
  for (const flag of padFlags(state, p).reverse()) {
    if (x - flag.text.length - 1 < rect.x + head.length + 1) break;
    x -= flag.text.length + 1;
    text(frame, x, rect.y, flag.text, { fg: flag.color, bold: true });
  }
  text(frame, rect.x, rect.y, head, { fg: p.mute ? C.faint : C.accent, bold: true }, { ...rect, columns: x - rect.x - 1, rows: 1 });

  const page = pageOf(state);
  const shift = armed(state, "shift");
  const params = rect.rows >= 6 ? 2 : rect.rows >= 4 ? 1 : 0;
  if (params > 0) {
    const sel = sui(state).sel;
    const knobs = sampleKnobs(state, shift);
    const hasShift = !shift && pageKnobs(state, page, true).some(Boolean);
    drawParamRow(frame, { x: rect.x, y: rect.y + rect.rows - params, columns: rect.columns, rows: params }, knobCells(knobs, sel.shift === shift ? sel.k : -1), hasShift);
  }

  const waveArea: Rect = { x: rect.x, y: rect.y + 1, columns: rect.columns, rows: rect.rows - 1 - params };
  if (waveArea.rows < 1) return;
  let waveRect = waveArea;
  if (page.name === "MIX" && waveArea.columns > 12) {
    waveRect = { ...waveArea, x: waveArea.x + 3, columns: waveArea.columns - 6 };
    drawVolumeMeter(frame, { ...waveArea, columns: 2 }, p);
    drawPanMeter(frame, { ...waveArea, x: waveArea.x + waveArea.columns - 2, columns: 2 }, p);
  }

  const ui = sui(state);
  const [from, to] = viewRange(state, p, zoomPoint(state, p, ui.zoomAt));
  const span = Math.max(1e-9, p.end - p.start);
  const absSlices = chop ? p.chop.points.map((pt) => p.start + pt * span) : undefined;
  const markers: Marker[] = [];
  if (!chop && (p.loop || page.name === "TRIM")) markers.push({ at: p.loopLock ? p.start : p.loopPoint, ch: "L" });
  markers.push({ at: p.start, ch: "▾" }, { at: p.end, ch: "▾" });
  drawWaveform(frame, waveRect, {
    audio,
    sample,
    frames,
    from,
    to,
    start: p.start,
    end: p.end,
    markers,
    slices: absSlices,
    sliceSel: chop ? state.cursor : undefined,
    color: p.mute ? C.faint : C.accent,
  });
}

export interface Marker {
  at: number;
  ch: string;
}

export interface WaveOpts {
  audio?: Audio;
  sample?: Sample;
  frames: number;
  /** Visible range, 0..1 of the sample. */
  from: number;
  to: number;
  start: number;
  end: number;
  markers: Marker[];
  /** Slice starts, 0..1 of the sample. */
  slices?: number[];
  sliceSel?: number;
  color: StyleInput["fg"];
}

let lastPeaks: { audio: Audio; from: number; to: number; cols: number; ch: "l" | "r"; pk: ReturnType<typeof peaks> }[] = [];

/** The screen redraws every frame while playing; the peaks change only with the sample, zoom or size. */
function cachedPeaks(audio: Audio, from: number, to: number, cols: number, ch: "l" | "r"): ReturnType<typeof peaks> {
  const c = lastPeaks.find((e) => e.ch === ch);
  if (c && c.audio === audio && c.from === from && c.to === to && c.cols === cols) return c.pk;
  const pk = peaks(audio, from, to, cols, ch);
  lastPeaks = [...lastPeaks.filter((e) => e.ch !== ch), { audio, from, to, cols, ch, pk }];
  return pk;
}

/** One channel's min/max per column in half-cell blocks (▀ ▄ █) around its centre line. */
function drawChannel(frame: Frame, x: number, top: number, rows: number, lo: Float32Array, hi: Float32Array, styleAt: (c: number) => StyleInput): void {
  const halves = rows * 2;
  const mid = halves / 2;
  for (let c = 0; c < lo.length; c++) {
    let a = Math.floor(mid - clamp(hi[c], -1, 1) * mid);
    let b = Math.ceil(mid - clamp(lo[c], -1, 1) * mid);
    if (b - a < 1) [a, b] = [Math.floor(mid - 0.5), Math.floor(mid - 0.5) + 1];
    a = clamp(a, 0, halves - 1);
    b = clamp(b, a + 1, halves);
    for (let r = 0; r < rows; r++) {
      const up = 2 * r >= a && 2 * r < b;
      const down = 2 * r + 1 >= a && 2 * r + 1 < b;
      if (up || down) text(frame, x + c, top + r, up && down ? "█" : up ? "▀" : "▄", styleAt(c));
    }
  }
}

/**
 * The waveform between `from` and `to`: left over right channel, a ruler
 * above (marker heads) and below (slice numbers, zoom arrows) when there is room.
 */
export function drawWaveform(frame: Frame, rect: Rect, o: WaveOpts): void {
  if (rect.columns < 4 || rect.rows < 1) return;
  if (!o.sample && !o.audio) {
    const parts = ["no sample on this pad", "SAMPLE SELECT (;) loads one", "SAMPLE REC (F9) records"];
    const lines: string[] = [];
    for (const w of parts) {
      const last = lines[lines.length - 1];
      if (last !== undefined && last.length + 3 + w.length <= rect.columns) lines[lines.length - 1] = `${last} · ${w}`;
      else lines.push(w);
    }
    const shown = lines.slice(0, rect.rows);
    const y0 = rect.y + Math.max(0, Math.floor((rect.rows - shown.length) / 2));
    shown.forEach((line, i) => text(frame, rect.x, y0 + i, line, { fg: C.muted }, rect));
    return;
  }
  const rulers = rect.rows >= 5;
  const top = rulers ? rect.y + 1 : rect.y;
  const rows = rulers ? rect.rows - 2 : rect.rows;
  const cols = rect.columns;
  const view = Math.max(1e-9, o.to - o.from);
  const colOf = (f: number) => Math.round(((f - o.from) / view) * (cols - 1));
  const at = (c: number) => o.from + (c / Math.max(1, cols - 1)) * view;

  const channel = (ch: "l" | "r"): [Float32Array, Float32Array] => {
    if (o.audio && o.frames > 0) {
      const pk = cachedPeaks(o.audio, Math.floor(o.from * o.frames), Math.ceil(o.to * o.frames), cols, ch);
      return [pk.min, pk.max];
    }
    const env = o.sample!.peaks;
    const lo = new Float32Array(cols);
    const hi = new Float32Array(cols);
    for (let c = 0; c < cols; c++) {
      const v = env[Math.min(env.length - 1, Math.floor(at(c) * env.length))] ?? 0;
      hi[c] = v;
      lo[c] = -v;
    }
    return [lo, hi];
  };
  const sel = o.slices && o.sliceSel !== undefined ? [o.slices[o.sliceSel], o.slices[o.sliceSel + 1] ?? o.end] : null;
  const styleAt = (c: number): StyleInput => {
    const f = at(c);
    const inside = f >= o.start && f <= o.end;
    const picked = sel !== null && f >= sel[0] && f <= sel[1];
    return { fg: picked ? C.selected : inside ? o.color : C.faint, bold: inside };
  };
  // Two channels with a divider when there are three rows or more; one mixed lane otherwise.
  const stereo = rows >= 3;
  const lRows = stereo ? Math.floor((rows - 1) / 2) : rows;
  const rTop = top + lRows + 1;
  const rRows = stereo ? rows - lRows - 1 : 0;
  if (stereo) text(frame, rect.x, top + lRows, "─".repeat(cols), { fg: C.line }, rect);
  if (stereo) {
    const [ll, lh] = channel("l");
    drawChannel(frame, rect.x, top, lRows, ll, lh, styleAt);
    const [rl, rh] = channel("r");
    drawChannel(frame, rect.x, rTop, rRows, rl, rh, styleAt);
  } else {
    const [ll, lh] = channel("l");
    const [rl, rh] = channel("r");
    drawChannel(frame, rect.x, top, rows, ll.map((v, i) => Math.min(v, rl[i])), lh.map((v, i) => Math.max(v, rh[i])), styleAt);
  }
  if (rulers) {
    const tick = Math.max(4, Math.round(cols / 16));
    for (let c = 0; c < cols; c++) {
      const ch = c % tick === 0 ? "╵" : "·";
      text(frame, rect.x + c, rect.y, ch, { fg: C.line });
      text(frame, rect.x + c, rect.y + rect.rows - 1, c % tick === 0 ? "╷" : "·", { fg: C.line });
    }
  }
  for (const m of o.markers) {
    const c = colOf(m.at);
    if (c < 0 || c >= cols) continue;
    for (let y = top; y < top + rows; y++) if (!stereo || y !== top + lRows) text(frame, rect.x + c, y, "│", { fg: C.selected, bold: true });
    if (rulers) text(frame, rect.x + c, rect.y, m.ch, { fg: C.selected, bold: true });
  }
  if (o.slices) {
    o.slices.forEach((s, i) => {
      const c = colOf(s);
      if (c < 0 || c >= cols) return;
      const picked = i === o.sliceSel;
      for (let y = top; y < top + rows; y++) text(frame, rect.x + c, y, picked ? "▌" : "┆", { fg: picked ? C.selected : C.slice, bold: picked });
      if (rulers) text(frame, rect.x + c, rect.y + rect.rows - 1, String(i + 1), { fg: picked ? C.selected : C.slice, bold: picked });
    });
  }
  if (rulers && o.from > 0.0005) text(frame, rect.x, rect.y + rect.rows - 1, "◂", { fg: C.muted });
  if (rulers && o.to < 0.9995) text(frame, rect.x + cols - 1, rect.y + rect.rows - 1, "▸", { fg: C.muted });
}

function drawVolumeMeter(frame: Frame, rect: Rect, p: Pad): void {
  const v = p.volumeDb === -Infinity ? 0 : clamp((p.volumeDb + 74) / 80, 0, 1);
  const h = Math.round(v * rect.rows);
  for (let i = 0; i < rect.rows; i++) {
    const y = rect.y + rect.rows - 1 - i;
    text(frame, rect.x, y, i < h ? "█" : "│", { fg: i < h ? C.play : C.faint });
  }
  text(frame, rect.x + 1, rect.y, "V", { fg: C.muted });
}

function drawPanMeter(frame: Frame, rect: Rect, p: Pad): void {
  const mid = rect.y + Math.floor(rect.rows / 2);
  const at = clamp(Math.round(mid + (p.pan / 50) * (rect.rows / 2 - 0.5)), rect.y, rect.y + rect.rows - 1);
  for (let y = rect.y; y < rect.y + rect.rows; y++) {
    const lit = (y >= Math.min(mid, at) && y <= Math.max(mid, at)) || y === at;
    text(frame, rect.x + 1, y, lit ? "█" : "│", { fg: lit ? C.accent : C.faint });
  }
  text(frame, rect.x, rect.y, "L", { fg: C.muted });
  text(frame, rect.x, rect.y + rect.rows - 1, "R", { fg: C.muted });
}
