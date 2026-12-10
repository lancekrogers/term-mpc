// The screen registry. A new screen is a `Screen` (types.ts) added to
// SCREENS under its id; the actions that open it call `setScreen`.
import { type ScreenId, type State } from "../state.ts";
import { chopScreen } from "./chop.ts";
import { placeholderScreen } from "./placeholder.ts";
import { recordScreen } from "./sample-record.ts";
import { resampleScreen, saveSampleScreen } from "./sample-edits.ts";
import { faderScreen, inputConfigScreen } from "./sample-menus.ts";
import { sampleScreen } from "./sample.ts";
import { seqScreen } from "./seq.ts";
import { songScreen } from "./song.ts";
import type { Screen } from "./types.ts";

const EFFECTS = "the effects screens";
const SEQUENCE = "the sequence screens";
const MENUS = "the menu screens";

export const SCREENS: Record<ScreenId, Screen> = {
  sample: sampleScreen,
  chop: chopScreen,
  record: recordScreen,
  seq: seqScreen,
  song: songScreen,
  padfx: placeholderScreen("padfx", "PAD FX", EFFECTS, "Pads trigger effects on the whole sequence."),
  flexbeat: placeholderScreen("flexbeat", "FLEX BEAT", EFFECTS, "Pads warp the sequence: chops, scratches, gates."),
  knobfx: placeholderScreen("knobfx", "KNOB FX", EFFECTS, "K1-K3 play an effect on chosen pads."),
  fxselect: placeholderScreen("fxselect", "FX SELECT", EFFECTS, "Pick the Knob FX and the pads it affects."),
  compressor: placeholderScreen("compressor", "COMPRESSOR", EFFECTS, "Attack, release, amount, in boost, color."),
  timecorrect: placeholderScreen("timecorrect", "TIME CORRECT", SEQUENCE, "Quantize, shift and swing pads' events."),
  stepedit: placeholderScreen("stepedit", "STEP EDIT", SEQUENCE, "Step through events and edit them."),
  fader: faderScreen,
  midiconfig: placeholderScreen("midiconfig", "MIDI CONFIG", MENUS, "Takeover settings and the two resets."),
  project: placeholderScreen("project", "PROJECT", "the project screens", "Load, save and start projects."),
  inputconfig: inputConfigScreen,
  savesample: saveSampleScreen,
  resample: resampleScreen,
};

export function currentScreen(state: State): Screen {
  return SCREENS[state.mode];
}

export function setScreen(state: State, id: ScreenId): void {
  if (state.mode === id) return;
  state.project.sixteenLevels.on = false; // 16 Levels is a SAMPLE-mode pad behaviour
  SCREENS[state.mode].leave?.(state);
  state.mode = id;
  state.knobPage = 0;
  state.knobSel = 0;
  const screen = SCREENS[id];
  if (screen.enter) screen.enter(state);
  else state.status = screen.title;
}
