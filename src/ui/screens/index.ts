// The screen registry. A new screen is a `Screen` (types.ts) added to
// SCREENS under its id; the actions that open it call `setScreen`.
import { type ScreenId, type State } from "../state.ts";
import { chopScreen } from "./chop.ts";
import { compressorScreen } from "./compressor.ts";
import { fxSelectScreen, knobFxScreen } from "./knobfx.ts";
import { midiConfigScreen } from "./midiconfig.ts";
import { flexBeatScreen, padFxScreen } from "./padfx.ts";
import { placeholderScreen } from "./placeholder.ts";
import { recordScreen } from "./record.ts";
import { sampleScreen } from "./sample.ts";
import { seqScreen } from "./seq.ts";
import { songScreen } from "./song.ts";
import type { Screen } from "./types.ts";

const SEQUENCE = "the sequence screens";
const MENUS = "the menu screens";

export const SCREENS: Record<ScreenId, Screen> = {
  sample: sampleScreen,
  chop: chopScreen,
  record: recordScreen,
  seq: seqScreen,
  song: songScreen,
  padfx: padFxScreen,
  flexbeat: flexBeatScreen,
  knobfx: knobFxScreen,
  fxselect: fxSelectScreen,
  compressor: compressorScreen,
  timecorrect: placeholderScreen("timecorrect", "TIME CORRECT", SEQUENCE, "Quantize, shift and swing pads' events."),
  stepedit: placeholderScreen("stepedit", "STEP EDIT", SEQUENCE, "Step through events and edit them."),
  fader: placeholderScreen("fader", "FADER", MENUS, "Choose what the fader controls, or turn it off."),
  midiconfig: midiConfigScreen,
  project: placeholderScreen("project", "PROJECT", "the project screens", "Load, save and start projects."),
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
