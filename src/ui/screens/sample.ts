import { drawBox, drawMeter, split, text, type Frame, type Rect, type StyleInput } from "tui";
import { type Sample } from "../../wav.ts";
import { moveCursor, cycleSixteenType, toggleLoopLock } from "../edit.ts";
import { C, type State, clamp, colorOf, padAt, padName, pct, sampleOf, sixteenOn } from "../state.ts";
import { fire } from "../transport.ts";
import { placeholder } from "./placeholder.ts";
import { filterKnob, swingKnob, tuneKnob, volumeKnob } from "./knobs.ts";
import type { KnobDef, Screen } from "./types.ts";
import { chopKnobs as chopKnobsOf } from "./chop.ts";

const PAGES = ["TRIM", "FX"];

/** K1-K3 of the SAMPLE screen: the 16 Levels page while it is on, else TRIM or FX. */
export function sampleKnobs(state: State): KnobDef[] {
  const p = padAt(state, state.cursor);
  const proj = state.project;
  if (sixteenOn(state)) {
    const six = proj.sixteenLevels;
    const src = proj.pads[six.pad];
    return [
      {
        label: "TYPE",
        display: six.type.toUpperCase(),
        meter: six.type === "velocity" ? 0 : six.type === "filter" ? 0.5 : 1,
        apply: (d) => cycleSixteenType(state, d > 0 ? 1 : -1),
      },
      volumeKnob(state, src),
      tuneKnob(state, src),
    ];
  }
  if (state.knobPage === 1) return [filterKnob(state, p), volumeKnob(state, p), swingKnob(state)];
  return [
    {
      label: "START",
      display: pct(p.start),
      meter: p.start,
      apply: (d) => {
        p.start = clamp(p.start + d * 0.02, 0, p.end - 0.03);
        state.status = `start ${pct(p.start)}`;
      },
      set: (v) => {
        p.start = clamp(v, 0, p.end - 0.03);
      },
    },
    {
      label: "END",
      display: pct(p.end),
      meter: p.end,
      apply: (d) => {
        p.end = clamp(p.end + d * 0.02, p.start + 0.03, 1);
        state.status = `end ${pct(p.end)}`;
      },
      set: (v) => {
        p.end = clamp(v, p.start + 0.03, 1);
      },
    },
    tuneKnob(state, p),
  ];
}

function page(state: State, index: number): void {
  state.knobPage = index;
  state.status = `${PAGES[index]} page`;
}

export const sampleScreen: Screen = {
  id: "sample",
  title: "SAMPLE",
  draw: (state, frame, rect) => drawSampleScreen(state, frame, rect, false),
  knobs: sampleKnobs,
  buttons: (state) => [
    { label: "TRIM", press: () => page(state, 0), active: state.knobPage === 0 },
    { label: "FX", press: () => page(state, 1), active: state.knobPage === 1 },
    null,
  ],
  shiftButtons: (state) => [
    { label: "LOOP LOCK", press: () => toggleLoopLock(state), active: padAt(state, state.cursor).loopLock },
    { label: "NORMALIZE", press: () => placeholder(state, "NORMALIZE", "the Sample screens") },
    null,
  ],
  encoder: { label: "pad", turn: (state, dir) => moveCursor(state, dir) },
  push: { label: "play pad", press: (state) => fire(state, state.cursor, false) },
  enter: (state) => {
    state.status = "pads play · CHOP (5) chops this pad · SAMPLE REC (F9) records";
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

export function drawSampleScreen(state: State, frame: Frame, rect: Rect, chop: boolean): void {
  const knobs = chop ? chopKnobsOf(state) : sampleKnobs(state);
  const title = chop ? "CHOP" : sixteenOn(state) ? "16 LEVELS" : PAGES[state.knobPage] ?? "";
  const inside = boxFor(state, frame, rect, chop ? `CHOP · SEQ ${state.curSeq + 1}` : "SAMPLE");
  const local = chop ? state.chopSource : state.cursor;
  const six = state.project.sixteenLevels;
  const pad = six.on ? state.project.pads[six.pad] : padAt(state, local);
  const sample = sampleOf(state, local);
  const info: Rect = { x: inside.x + 1, y: inside.y, columns: inside.columns - 2, rows: 1 };
  if (sample) {
    const bits = chop
      ? `${sample.name.toUpperCase()}  source pad ${padName(state, local)}  →  ${state.slices.length - 1} slices  (${state.chopType})`
      : [
          `${sample.name.toUpperCase()}  pad ${padName(state, local)}  ${sample.duration.toFixed(2)}s  ${(sample.sampleRate / 1000).toFixed(1)}kHz`,
          six.on ? `16L:${six.type}` : "",
          pad.reverse ? "REV" : "",
          pad.noteOn ? "NOTE ON" : "",
        ]
            .filter(Boolean)
            .join("  ");
    text(frame, info.x, info.y, bits, { fg: C.text, bold: true }, info);
  }

  const rest: Rect = { x: inside.x + 1, y: inside.y + 1, columns: inside.columns - 2, rows: inside.rows - 1 };
  if (rest.rows < 3 || rest.columns < 20) return;

  const showKnobs = rest.columns >= 46;
  const [waveRect, knobRect] = showKnobs
    ? split(rest, "columns", [-1, 30], 1)
    : [rest, null as unknown as Rect];

  drawWaveform(frame, waveRect, sample, {
    start: pad.start,
    end: pad.end,
    slices: chop ? state.slices : undefined,
    sliceSel: chop ? state.cursor : undefined,
    color: colorOf(sample),
  });
  if (showKnobs) drawKnobPanel(frame, knobRect, title, knobs, state.knobSel);
}

export function drawWaveform(
  frame: Frame,
  rect: Rect,
  sample: Sample | undefined,
  opts: { start: number; end: number; slices?: number[]; sliceSel?: number; color: number },
): void {
  if (!sample || rect.columns < 4 || rect.rows < 1) return;
  const { start, end, slices, sliceSel, color } = opts;

  // Reserve rows for labels when tall enough.
  const topRow = rect.rows >= 4 ? rect.y : -1;
  const bottomRow = rect.rows >= 4 ? rect.y + rect.rows - 1 : -1;
  const barY = topRow >= 0 ? rect.y + 1 : rect.y;
  const barRows = bottomRow >= 0 ? rect.rows - 2 : rect.rows;
  if (barRows < 1) return;

  if (topRow >= 0) text(frame, rect.x, topRow, "waveform", { fg: C.muted }, rect);

  const mid = barY + Math.floor((barRows - 1) / 2);
  text(frame, rect.x, mid, "─".repeat(rect.columns), { fg: C.faint }, rect);

  const peaks = sample.peaks;
  for (let x = 0; x < rect.columns; x++) {
    const frac = rect.columns > 1 ? x / (rect.columns - 1) : 0;
    const b = Math.min(peaks.length - 1, Math.floor(frac * peaks.length));
    const p = peaks[b] ?? 0;
    const inside = frac >= start - 0.005 && frac <= end + 0.005;
    const style: StyleInput = { fg: inside ? color : C.faint, bold: inside };
    const half = Math.max(0, Math.round(p * (barRows / 2 - 0.4)));
    const top = Math.max(barY, mid - half);
    const bot = Math.min(barY + barRows - 1, mid + half);
    for (let y = top; y <= bot; y++) text(frame, rect.x + x, y, "█", style);
  }

  const col = (f: number) => rect.x + clamp(Math.round(f * (rect.columns - 1)), 0, rect.columns - 1);
  // Trim markers.
  const labelEnd = rect.x + "waveform".length;
  for (const [f, letter] of [
    [start, "S"],
    [end, "E"],
  ] as const) {
    const x = col(f);
    for (let y = barY; y < barY + barRows; y++) text(frame, x, y, "│", { fg: C.accent, bold: true });
    if (topRow >= 0 && x > labelEnd) text(frame, x, topRow, letter, { fg: C.accent, bold: true });
  }
  // Slice markers.
  if (slices && slices.length > 1) {
    const count = slices.length - 1;
    const base = start;
    const window = Math.max(0.02, end - start);
    const stepCols = Math.floor(rect.columns / slices.length);
    for (let i = 0; i < slices.length; i++) {
      const abs = base + slices[i] * window;
      const x = col(abs);
      const isStart = i < count;
      const sel = sliceSel !== undefined && i === sliceSel;
      for (let y = barY; y < barY + barRows; y++) {
        text(frame, x, y, sel ? "▐" : "┆", { fg: sel ? C.selected : C.slice });
      }
      if (bottomRow >= 0 && stepCols >= 3 && isStart) {
        text(frame, x, bottomRow, String(i + 1), { fg: sel ? C.selected : C.slice, bold: sel });
      }
    }
  }
}

export function drawKnobPanel(
  frame: Frame,
  rect: Rect,
  title: string,
  knobs: (KnobDef | null)[],
  selected: number,
): void {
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
    text(
      frame,
      rect.x,
      y,
      `${sel ? "▸" : " "}K${i + 1} ${knob.label}`,
      { fg: sel ? C.accent : C.text, bold: sel },
      rect,
    );
    text(
      frame,
      rect.x + rect.columns - knob.display.length,
      y,
      knob.display,
      { fg: sel ? C.text : C.muted },
      rect,
    );
    if (spacing >= 2 && y + 1 < rect.y + rect.rows) {
      drawMeter(frame, { x: rect.x, y: y + 1, columns: rect.columns, rows: 1 }, clamp(knob.meter, 0, 1), {
        style: { fg: sel ? C.accent : C.muted },
        track: { fg: "#24262c" },
      });
    }
  }
}
