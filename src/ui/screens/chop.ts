// CHOP: the selected pad's sample cut into up to 16 slices between Start and
// End. The pad's `chop` is the truth; `state.slices` mirrors it for the pads.
import {
  addSlicePoint,
  chopRegions,
  editedChop,
  mergeSlice,
  rechop,
  removeSlice as removePoint,
  setSliceEnd,
  setSliceStart,
  splitSlice,
} from "../../chop.ts";
import { CHOP_TYPES, type ChopType, type Pad } from "../../model.ts";
import { link } from "../ctx.ts";
import { type State, clamp, globalPad, padAt, sampleOf } from "../state.ts";
import { fireSlice } from "../transport.ts";
import { extract } from "./sample-edits.ts";
import { framesOf, list, num, viewRange, zoomParam, type Page, type Param } from "./sample-params.ts";
import { attachEvents } from "./sample-record.ts";
import { sui } from "./sample-state.ts";
import { drawSampleScreen, pageButtons, paramControls, sampleKnobs } from "./sample.ts";
import type { Screen } from "./types.ts";

const TYPE_NAMES: Record<ChopType, string> = {
  threshold: "THRESHOLD",
  regions4: "REGIONS 4",
  regions8: "REGIONS 8",
  regions16: "REGIONS 16",
  manual: "MANUAL",
};

function sourcePad(state: State): Pad {
  return padAt(state, state.chopSource);
}

/** Copies the pad's slices into `state.slices` and keeps the selected slice in range. */
export function mirrorSlices(state: State): void {
  const points = sourcePad(state).chop.points;
  state.slices = [...points, 1];
  if (state.mode === "chop") state.cursor = clamp(state.cursor, 0, Math.max(0, points.length - 1));
}

/** Re-chops the source pad with its type (and threshold) from its decoded audio. */
export function chopNow(state: State, type?: ChopType, threshold?: number): void {
  const p = sourcePad(state);
  const audio = p.sample ? link.buffers.get(p.sample) : undefined;
  if (audio) p.chop = { ...rechop(p.chop, audio, p.start, p.end, type, threshold), on: true };
  else {
    const next = { ...p.chop, type: type ?? p.chop.type, threshold: threshold ?? p.chop.threshold, on: true };
    if (next.type.startsWith("regions")) next.points = chopRegions(Number(next.type.slice(7)));
    p.chop = next;
  }
  mirrorSlices(state);
}

/** Slice edits make the chop Manual (and are not undoable). */
function editPoints(state: State, points: number[]): void {
  const p = sourcePad(state);
  p.chop = { ...editedChop(p.chop, points), on: true };
  mirrorSlices(state);
}

function sliceStep(state: State, p: Pad): number {
  const [a, b] = viewRange(state, p, 0.5);
  const frames = Math.max(1, framesOf(state, p));
  const window = Math.max(1e-9, p.end - p.start);
  return Math.max(1 / frames / window, (b - a) / window / 100);
}

const GAP = 0.001;

/** Slice 1 starts at the pad's Start: moving it moves Start and keeps the other slices where they are. */
function moveStart(p: Pad, start: number): number[] {
  const span = p.end - p.start;
  const abs = p.chop.points.map((f) => p.start + f * span);
  const limit = (abs[1] ?? p.end) - GAP;
  p.start = clamp(start, 0, limit);
  if (p.loopLock) p.loopPoint = p.start;
  const next = p.end - p.start;
  return [0, ...abs.slice(1).map((a) => (a - p.start) / next)];
}

/** The last slice ends at the pad's End: moving it moves End and keeps the other slices. */
function moveEnd(p: Pad, end: number): number[] {
  const span = p.end - p.start;
  const abs = p.chop.points.map((f) => p.start + f * span);
  p.end = clamp(end, abs[abs.length - 1] + GAP, 1);
  const next = p.end - p.start;
  return abs.map((a) => (a - p.start) / next);
}

function slicePoint(state: State, p: Pad, edge: 0 | 1): number {
  const pts = p.chop.points;
  const i = clamp(state.cursor, 0, pts.length - 1);
  return edge === 0 ? (pts[i] ?? 0) : (pts[i + 1] ?? 1);
}

function setEdge(state: State, p: Pad, edge: 0 | 1, at: number): void {
  const pts = p.chop.points;
  const i = clamp(state.cursor, 0, pts.length - 1);
  sui(state).zoomAt = edge === 0 ? "sliceStart" : "sliceEnd";
  const window = p.end - p.start;
  if (edge === 0 && i === 0) editPoints(state, moveStart(p, p.start + at * window));
  else if (edge === 1 && i === pts.length - 1) editPoints(state, moveEnd(p, p.start + at * window));
  else editPoints(state, edge === 0 ? setSliceStart(pts, i, at) : setSliceEnd(pts, i, at));
}

function edgeParam(label: string, edge: 0 | 1): Param {
  return {
    label: () => label,
    display: (s, p) => `${(slicePoint(s, p, edge) * 100).toFixed(2)}%`,
    meter: (s, p) => slicePoint(s, p, edge),
    step: (s, p, dir) => setEdge(s, p, edge, slicePoint(s, p, edge) + dir * sliceStep(s, p)),
    set: (s, p, v) => setEdge(s, p, edge, v),
  };
}

const chopType = list({
  label: "CHOP TYPE",
  values: CHOP_TYPES,
  get: (_s, p) => p.chop.type,
  put: (s, p, v) => {
    if (v === "manual") {
      p.chop = { ...p.chop, type: "manual", on: true };
      sui(s).manualArmed = true;
      mirrorSlices(s);
      s.status = "MANUAL: tap PAD 1 to play the sample, then tap pads to drop slice points";
      return;
    }
    // Another type: PAD 1 plays slice 1 again, even after a later slice edit makes the chop Manual.
    sui(s).manualArmed = false;
    chopNow(s, v);
  },
  fmt: (v) => TYPE_NAMES[v],
});

const threshold = num({
  label: "THRESHOLD",
  min: 0,
  max: 100,
  step: 1,
  get: (_s, p) => p.chop.threshold,
  put: (s, p, v) => {
    if (p.chop.type === "threshold") chopNow(s, "threshold", v);
    else p.chop = { ...p.chop, threshold: v };
  },
  fmt: (v) => `${v}%`,
});

/** The chop controls that replace TRIM while CHOP is on. */
export const chopPage: Page = {
  name: "CHOP",
  button: 0,
  knobs: [edgeParam("START", 0), edgeParam("END", 1), chopType],
  shift: [zoomParam("ZOOM:START", "sliceStart"), zoomParam("ZOOM:END", "sliceEnd"), threshold],
};

/** Manual chop: is a tap now a slice mark (the sample is playing for marking)? */
function marking(state: State): boolean {
  return state.clock() < sui(state).markUntil;
}

function startManual(state: State): void {
  const p = sourcePad(state);
  const ui = sui(state);
  p.chop = { ...p.chop, type: "manual", points: [0], on: true };
  mirrorSlices(state);
  attachEvents(state);
  link.chopPlay(globalPad(state, state.chopSource));
  const frames = framesOf(state, p) * Math.abs(p.end - p.start);
  const rate = Math.pow(2, (p.semi + p.fine / 100) / 12);
  ui.manualArmed = false;
  ui.markUntil = state.clock() + (frames / 44100 / rate) * 1000 + 150;
  state.status = "MANUAL: tap pads to drop slice points while it plays";
}

/** A `chopMark` from the engine: the playhead when a pad was tapped. */
export function applyMark(state: State, pad: number, point: number): void {
  const p = state.project.pads[pad];
  if (!p) return;
  p.chop = { ...p.chop, type: "manual", on: true, points: addSlicePoint(p.chop.points, point) };
  if (state.mode === "chop" && globalPad(state, state.chopSource) === pad) mirrorSlices(state);
  state.status = `slice point at ${(point * 100).toFixed(1)}% — ${p.chop.points.length} slices`;
}

function split(state: State): void {
  const before = sourcePad(state).chop.points.length;
  editPoints(state, splitSlice(sourcePad(state).chop.points, state.cursor));
  const n = sourcePad(state).chop.points.length;
  state.status = n > before ? `slice ${state.cursor + 1} split — ${n} slices` : "can't split (16 slices at most)";
}

function merge(state: State): void {
  if (state.cursor === 0) {
    state.status = "slice 1 has no previous slice to merge with";
    return;
  }
  editPoints(state, mergeSlice(sourcePad(state).chop.points, state.cursor));
  state.cursor = Math.max(0, state.cursor - 1);
  state.status = `merged — ${sourcePad(state).chop.points.length} slices`;
}

export const chopScreen: Screen = {
  id: "chop",
  title: "CHOP",
  draw: (state, frame, rect) => drawSampleScreen(state, frame, rect, true),
  knobs: (state) => sampleKnobs(state),
  shiftKnobs: (state) => sampleKnobs(state, true),
  buttons: (state) => pageButtons(state),
  shiftButtons: (state) => [
    { label: "EXTRACT", press: () => extract(state) },
    { label: "SPLIT", press: () => split(state) },
    { label: "MERGE", press: () => merge(state) },
  ],
  // Read when used, not spread: sample.ts and this file import each other.
  get encoder() {
    return paramControls.encoder;
  },
  get push() {
    return paramControls.push;
  },
  get minusPlus() {
    return paramControls.minusPlus;
  },
  padRole: (state) => (marking(state) ? "drop a slice point" : "play and pick a slice"),
  pad: (state, local, hit) => {
    const p = sourcePad(state);
    if (marking(state)) {
      link.chopMark();
      state.flash[local]?.set(1);
      state.flash[local]?.to(0);
      return true;
    }
    if (p.chop.type === "manual" && local === 0 && (sui(state).manualArmed || p.chop.points.length <= 1)) {
      startManual(state);
      return true;
    }
    if (local >= p.chop.points.length) {
      state.status = `no slice ${local + 1} — ${p.chop.points.length} slices`;
      return true;
    }
    fireSlice(state, local, hit.heldKey, hit.vel);
    return true;
  },
  enter: (state) => {
    state.chopSource = state.cursor;
    state.cursor = 0;
    sui(state).zoomAt = "sliceStart";
    const p = sourcePad(state);
    if (!p.sample) {
      p.chop = { ...p.chop, on: true };
      mirrorSlices(state);
      state.status = "CHOP: this pad has no sample";
      return;
    }
    if (p.chop.type === "manual" && p.chop.points.length > 1) {
      p.chop = { ...p.chop, on: true };
      mirrorSlices(state);
    } else chopNow(state);
    state.status = `chop: ${sampleOf(state, state.chopSource)?.name ?? "?"} → ${p.chop.points.length} slices (${TYPE_NAMES[p.chop.type]}) · pads play slices`;
  },
  leave: (state) => {
    state.cursor = state.chopSource;
    sui(state).markUntil = 0;
    sui(state).zoomAt = "start";
  },
};

/** ERASE + pad in CHOP: the slice is removed and joins the one before it (slice 1 joins the next). */
export function removeSlice(state: State, local: number): void {
  const points = sourcePad(state).chop.points;
  if (points.length < 2 || local >= points.length) {
    state.status = "no slice to remove there";
    return;
  }
  editPoints(state, removePoint(points, local));
  state.status = `slice ${local + 1} removed — ${sourcePad(state).chop.points.length} slices`;
}

