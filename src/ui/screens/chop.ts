import { type ChopType } from "../../model.ts";
import { type State, clamp, padAt, sampleOf } from "../state.ts";

// ---------------------------------------------------------------------------
// Chop
// ---------------------------------------------------------------------------

/** Mirrors the on-screen slices into the source pad so the engine plays them. */
export function storeChop(state: State): void {
  const pad = padAt(state, state.chopSource);
  const type: ChopType = state.chopType === "threshold" ? "threshold" : (`regions${state.regions}` as ChopType);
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
