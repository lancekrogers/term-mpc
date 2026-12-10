import { type ChopType } from "../../model.ts";
import { REGION_COUNTS, type State, clamp, clampI, padAt, sampleOf } from "../state.ts";
import { fireSlice } from "../transport.ts";
import { tuneKnob } from "./knobs.ts";
import { placeholder } from "./placeholder.ts";
import { drawSampleScreen } from "./sample.ts";
import type { KnobDef, Screen } from "./types.ts";

export function chopKnobs(state: State): KnobDef[] {
  if (state.slices.length < 2) computeSlices(state);
  const src = padAt(state, state.chopSource);
  const regions = state.chopType === "regions";
  return [
    {
      label: "TYPE",
      display: regions ? "REGIONS" : "THRESH",
      meter: regions ? 0.5 : 0.8,
      apply: () => {
        state.chopType = regions ? "threshold" : "regions";
        computeSlices(state);
        state.status = `chop type: ${state.chopType}`;
      },
    },
    {
      label: regions ? "AMOUNT" : "THRSH",
      display: regions ? `${state.regions} slices` : `${Math.round(state.threshold * 100)}%`,
      meter: regions ? REGION_COUNTS.indexOf(state.regions) / Math.max(1, REGION_COUNTS.length - 1) : state.threshold,
      apply: (d) => {
        if (state.chopType === "regions") {
          const i = clampI(REGION_COUNTS.indexOf(state.regions) + (d > 0 ? 1 : -1), REGION_COUNTS.length - 1);
          state.regions = REGION_COUNTS[i];
        } else {
          state.threshold = clamp(state.threshold + d * 0.1, 0.05, 0.95);
        }
        computeSlices(state);
        state.status = `chop: ${state.slices.length - 1} slices`;
      },
    },
    tuneKnob(state, src),
  ];
}

const later = (state: State, name: string) => () => placeholder(state, name, "the Chop screen");

export const chopScreen: Screen = {
  id: "chop",
  title: "CHOP",
  draw: (state, frame, rect) => drawSampleScreen(state, frame, rect, true),
  knobs: chopKnobs,
  shiftButtons: (state) => [
    { label: "EXTRACT", press: later(state, "EXTRACT") },
    { label: "SPLIT", press: later(state, "SPLIT") },
    { label: "MERGE", press: later(state, "MERGE") },
  ],
  encoder: {
    label: "slice",
    turn: (state, dir) => {
      state.cursor = clampI(state.cursor + dir, Math.max(0, state.slices.length - 2));
      state.status = `slice ${state.cursor + 1}/${state.slices.length - 1}`;
    },
  },
  push: {
    label: "re-chop",
    press: (state) => {
      computeSlices(state);
      state.status = `chop: ${state.slices.length - 1} slices`;
    },
  },
  pad: (state, local, hit) => {
    fireSlice(state, local, hit.heldKey, hit.vel);
    return true;
  },
  enter: (state) => {
    state.chopSource = state.cursor;
    computeSlices(state);
    state.status = `chop: ${sampleOf(state, state.chopSource)?.name ?? "?"} → ${state.slices.length - 1} slices`;
  },
};

/** ERASE + pad in CHOP: the slice joins the one before it (the first joins the next). */
export function removeSlice(state: State, local: number): void {
  const count = state.slices.length - 1;
  if (count < 2 || local >= count) {
    state.status = "no slice to remove there";
    return;
  }
  state.slices.splice(Math.max(1, local), 1);
  storeChop(state, "manual");
  state.cursor = Math.min(state.cursor, state.slices.length - 2);
  state.status = `slice ${local + 1} removed — ${state.slices.length - 1} slices`;
}

/** Mirrors the on-screen slices into the source pad so the engine plays them. */
export function storeChop(state: State, as?: ChopType): void {
  const pad = padAt(state, state.chopSource);
  const type: ChopType = as ?? (state.chopType === "threshold" ? "threshold" : (`regions${state.regions}` as ChopType));
  pad.chop = { on: true, type, threshold: Math.round(state.threshold * 100), points: state.slices.slice(0, -1) };
}

export function computeSlices(state: State): void {
  computeSliceBounds(state);
  storeChop(state);
}

export function computeSliceBounds(state: State): void {
  if (state.chopType === "regions") {
    state.slices = Array.from({ length: state.regions + 1 }, (_, i) => i / state.regions);
    return;
  }
  const sample = sampleOf(state, state.chopSource);
  if (!sample) {
    state.slices = [0, 1];
    return;
  }
  const src = padAt(state, state.chopSource);
  const base = src.start;
  const window = Math.max(0.05, src.end - base);
  const peaks = sample.peaks;
  const max = peaks.reduce((m, v) => (v > m ? v : m), 0) || 1;
  const thr = clamp(state.threshold, 0.05, 0.95);
  const cuts: number[] = [];
  for (let i = 1; i < peaks.length - 1; i++) {
    const abs = i / (peaks.length - 1);
    const f = (abs - base) / window;
    if (f <= 0.02 || f >= 0.98) continue;
    if (peaks[i] >= thr * max && peaks[i] >= peaks[i - 1] && peaks[i] >= peaks[i + 1]) {
      if (cuts.length === 0 || f - cuts[cuts.length - 1] > 0.03) cuts.push(f);
      if (cuts.length >= 15) break;
    }
  }
  state.slices = cuts.length > 0 ? [0, ...cuts, 1] : [0, 1];
  if (state.cursor > state.slices.length - 2) state.cursor = Math.max(0, state.slices.length - 2);
}
