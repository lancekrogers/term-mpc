import { computeSlices } from "./screens/chop.ts";
import { finishSample } from "./screens/record.ts";
import { type Mode, type State, sampleOf } from "./state.ts";

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

export function setMode(state: State, mode: Mode): void {
  if (state.mode === mode) return;
  state.project.sixteenLevels.on = false; // 16 Levels is a SAMPLE-mode pad behaviour
  if (state.mode === "record" && state.sampling) finishSample(state);
  state.mode = mode;
  state.knobPage = 0;
  state.knobSel = 0;
  if (mode === "chop") {
    state.chopSource = state.cursor;
    computeSlices(state);
    state.status = `chop: ${sampleOf(state, state.chopSource)?.name ?? "?"} → ${state.slices.length - 1} slices`;
  } else if (mode === "record") {
    state.status = "tap a pad to record into it";
  } else if (mode === "seq") {
    state.status = `SEQ ${state.curSeq + 1}`;
  } else if (mode === "song") {
    state.status = "arrows pick a sequence · enter adds it to the song";
  } else {
    state.status = "F2 chops this pad's sample · F3 records";
  }
}
