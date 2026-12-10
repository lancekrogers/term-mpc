import { drawBox, drawMeter, split, text, type Frame, type Rect, type StyleInput } from "tui";
import { type Audio } from "../../audiofile.ts";
import { type Pad } from "../../model.ts";
import { peaks } from "../../sampleedit.ts";
import { type Sample } from "../../wav.ts";
import { link } from "../ctx.ts";
import { armed } from "../modifiers.ts";
import { C, type State, clamp, colorOf, padName, sampleOf, sixteenOn } from "../state.ts";
import { chopPage } from "./chop.ts";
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
    return { label: name, active: at >= 0, press: () => setPage(state, at >= 0 ? pages[(at + 1) % pages.length] : pages[0]) };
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

/** Note On, Loop, Reverse, 16 Levels (with its type), Full Level, Warp mode and Mute. */
export function padIcons(state: State, p: Pad): { text: string; on: boolean }[] {
  const six = state.project.sixteenLevels;
  return [
    { text: "♪", on: p.noteOn },
    { text: "↻", on: p.loop },
    { text: "◀", on: p.reverse },
    { text: `16${six.on ? `:${SIXTEEN[six.type]}` : ""}`, on: six.on },
    { text: "FULL", on: state.project.fullLevel },
    { text: p.warpMode === "pitch" ? "WARP:P" : "WARP:S", on: p.warp !== "off" },
    { text: "MUTE", on: p.mute },
  ];
}

export function drawSampleScreen(state: State, frame: Frame, rect: Rect, chop: boolean): void {
  const p = editPad(state);
  const slices = chop ? p.chop.points.length : 0;
  const inside = boxFor(state, frame, rect, chop ? `CHOP · ${slices} slice${slices === 1 ? "" : "s"}` : sixteenOn(state) ? "SAMPLE · 16 LEVELS" : "SAMPLE");
  const local = chop ? state.chopSource : state.cursor;
  const sample = sampleOf(state, local);
  const audio = p.sample ? link.buffers.get(p.sample) : undefined;
  const frames = framesOf(state, p);

  // Line 1: name, pad, length, then the state icons.
  const info: Rect = { x: inside.x + 1, y: inside.y, columns: inside.columns - 2, rows: 1 };
  const name = sample ? sample.name.replace(/\.[a-z0-9]+$/i, "").toUpperCase() : "(empty)";
  const head = chop
    ? `${name}  ${padName(state, local)}  slice ${state.cursor + 1}/${slices}  ${p.chop.type.toUpperCase()}`
    : `${name}  ${padName(state, local)}  ${frames > 0 ? `${(frames / 44100).toFixed(2)}s` : ""}`;
  text(frame, info.x, info.y, head, { fg: p.mute ? C.faint : C.text, bold: true }, info);
  let x = info.x + info.columns;
  for (const icon of padIcons(state, p).reverse()) {
    if (!icon.on) continue;
    x -= icon.text.length + 1;
    if (x < info.x + head.length + 1) break;
    text(frame, x, info.y, icon.text, { fg: icon.text === "MUTE" ? C.rec : C.accent, bold: true });
  }

  const rest: Rect = { x: inside.x + 1, y: inside.y + 1, columns: inside.columns - 2, rows: inside.rows - 1 };
  if (rest.rows < 2 || rest.columns < 20) return;
  const showKnobs = rest.columns >= 56;
  const [waveArea, knobRect] = showKnobs ? split(rest, "columns", [-1, 26], 1) : [rest, null];
  const page = pageOf(state);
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
  markers.push({ at: p.start, ch: "S" }, { at: p.end, ch: "E" });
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
    color: p.mute ? C.faint : colorOf(sample),
  });
  if (knobRect) {
    const shift = armed(state, "shift");
    const sel = sui(state).sel;
    drawKnobPanel(frame, knobRect, `${page.name}${shift ? " · SHIFT" : ""}`, sampleKnobs(state, shift), sel.shift === shift ? sel.k : -1);
  }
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

let lastPeaks: { audio: Audio; from: number; to: number; cols: number; pk: ReturnType<typeof peaks> } | null = null;

/** The screen redraws every frame while playing; the peaks change only with the sample, zoom or size. */
function cachedPeaks(audio: Audio, from: number, to: number, cols: number): ReturnType<typeof peaks> {
  const c = lastPeaks;
  if (c && c.audio === audio && c.from === from && c.to === to && c.cols === cols) return c.pk;
  const pk = peaks(audio, from, to, cols);
  lastPeaks = { audio, from, to, cols, pk };
  return pk;
}

/** The waveform between `from` and `to`, min/max per column, with markers and slices. */
export function drawWaveform(frame: Frame, rect: Rect, o: WaveOpts): void {
  if (rect.columns < 4 || rect.rows < 1) return;
  if (!o.sample && !o.audio) {
    // Word-wrapped: the waveform area is narrow beside the parameter list.
    const words = "no sample on this pad · SAMPLE SELECT (;) loads one · SAMPLE REC (F9) records".split(" ");
    const lines: string[] = [];
    for (const w of words) {
      const last = lines[lines.length - 1];
      if (last !== undefined && last.length + 1 + w.length <= rect.columns) lines[lines.length - 1] = `${last} ${w}`;
      else lines.push(w);
    }
    const shown = lines.slice(0, rect.rows);
    const y0 = rect.y + Math.max(0, Math.floor((rect.rows - shown.length) / 2));
    shown.forEach((line, i) => text(frame, rect.x, y0 + i, line, { fg: C.muted }, rect));
    return;
  }
  const labels = rect.rows >= 5;
  const top = labels ? rect.y + 1 : rect.y;
  const rows = labels ? rect.rows - 2 : rect.rows;
  const cols = rect.columns;
  const mid = top + Math.floor((rows - 1) / 2);
  const half = rows / 2;
  const view = Math.max(1e-9, o.to - o.from);
  const colOf = (f: number) => Math.round(((f - o.from) / view) * (cols - 1));

  let lo: Float32Array;
  let hi: Float32Array;
  if (o.audio && o.frames > 0) {
    const pk = cachedPeaks(o.audio, Math.floor(o.from * o.frames), Math.ceil(o.to * o.frames), cols);
    lo = pk.min;
    hi = pk.max;
  } else {
    const env = o.sample!.peaks;
    lo = new Float32Array(cols);
    hi = new Float32Array(cols);
    for (let c = 0; c < cols; c++) {
      const f = o.from + (c / Math.max(1, cols - 1)) * view;
      const v = env[Math.min(env.length - 1, Math.floor(f * env.length))] ?? 0;
      hi[c] = v;
      lo[c] = -v;
    }
  }
  const sel = o.slices && o.sliceSel !== undefined ? [o.slices[o.sliceSel], o.slices[o.sliceSel + 1] ?? o.end] : null;
  text(frame, rect.x, mid, "─".repeat(cols), { fg: C.faint }, rect);
  for (let c = 0; c < cols; c++) {
    const f = o.from + (c / Math.max(1, cols - 1)) * view;
    const inside = f >= o.start && f <= o.end;
    const picked = sel !== null && f >= sel[0] && f <= sel[1];
    const style: StyleInput = { fg: picked ? C.selected : inside ? o.color : C.faint, bold: inside };
    const y0 = clamp(mid - Math.round(clamp(hi[c], -1, 1) * (half - 0.4)), top, top + rows - 1);
    const y1 = clamp(mid - Math.round(clamp(lo[c], -1, 1) * (half - 0.4)), top, top + rows - 1);
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) text(frame, rect.x + c, y, "█", style);
  }
  for (const m of o.markers) {
    const c = colOf(m.at);
    if (c < 0 || c >= cols) continue;
    for (let y = top; y < top + rows; y++) text(frame, rect.x + c, y, "│", { fg: C.accent, bold: true });
    if (labels) text(frame, rect.x + c, rect.y, m.ch, { fg: C.accent, bold: true });
  }
  if (o.slices) {
    o.slices.forEach((at, i) => {
      const c = colOf(at);
      if (c < 0 || c >= cols) return;
      const picked = i === o.sliceSel;
      for (let y = top; y < top + rows; y++) text(frame, rect.x + c, y, picked ? "▌" : "┆", { fg: picked ? C.selected : C.slice, bold: picked });
      if (labels) text(frame, rect.x + c, rect.y + rect.rows - 1, String(i + 1), { fg: picked ? C.selected : C.slice, bold: picked });
    });
  }
  if (labels && o.from > 0.0005) text(frame, rect.x, rect.y + rect.rows - 1, "◂", { fg: C.muted });
  if (labels && o.to < 0.9995) text(frame, rect.x + cols - 1, rect.y + rect.rows - 1, "▸", { fg: C.muted });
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

export function drawKnobPanel(frame: Frame, rect: Rect, title: string, knobs: (KnobDef | null)[], selected: number): void {
  if (rect.rows < 1 || rect.columns < 6) return;
  text(frame, rect.x, rect.y, title, { fg: C.accent, bold: true }, rect);
  const rows = rect.rows - 1;
  const spacing = rows >= knobs.length * 2 ? 2 : 1;
  for (let i = 0; i < knobs.length; i++) {
    const knob = knobs[i];
    if (!knob) continue;
    const y = rect.y + 1 + i * spacing;
    if (y >= rect.y + rect.rows) break;
    const sel = i === selected;
    text(frame, rect.x, y, `${sel ? "▸" : " "}K${i + 1} ${knob.label}`, { fg: sel ? C.accent : C.text, bold: sel }, rect);
    text(frame, rect.x + rect.columns - knob.display.length, y, knob.display, { fg: sel ? C.text : C.muted }, rect);
    if (spacing >= 2 && y + 1 < rect.y + rect.rows) {
      drawMeter(frame, { x: rect.x, y: y + 1, columns: rect.columns, rows: 1 }, clamp(knob.meter, 0, 1), {
        style: { fg: sel ? C.accent : C.muted },
        track: { fg: "#24262c" },
      });
    }
  }
}
