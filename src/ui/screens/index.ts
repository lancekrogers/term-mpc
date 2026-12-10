// The screen registry. A new screen is a `Screen` (types.ts) added to
// the registry under its id; the actions that open it call `setScreen`.
import { type ScreenId, type State } from "../state.ts";
import { chopScreen } from "./chop.ts";
import { browserScreen } from "../browser.ts";
import { nameEntryScreen } from "../nameentry.ts";
import { placeholderScreen } from "./placeholder.ts";
import { recordScreen } from "./sample-record.ts";
import { resampleScreen, saveSampleScreen } from "./sample-edits.ts";
import { faderScreen, inputConfigScreen } from "./sample-menus.ts";
import { projectScreen } from "./project.ts";
import { sampleScreen } from "./sample.ts";
import { seqScreen } from "./seq.ts";
import { songScreen } from "./song.ts";
import { stepEditScreen } from "./stepedit.ts";
import { timeCorrectScreen } from "./timecorrect.ts";
import type { Screen } from "./types.ts";

const EFFECTS = "the effects screens";
const MENUS = "the menu screens";

// Built on first use: screens and the registry import each other.
let registry: Record<ScreenId, Screen> | null = null;

const build = (): Record<ScreenId, Screen> => ({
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
  timecorrect: timeCorrectScreen,
  stepedit: stepEditScreen,
  fader: faderScreen,
  midiconfig: placeholderScreen("midiconfig", "MIDI CONFIG", MENUS, "Takeover settings and the two resets."),
  project: projectScreen(),
  inputconfig: inputConfigScreen,
  savesample: saveSampleScreen,
  resample: resampleScreen,
  browser: browserScreen(),
  nameentry: nameEntryScreen,
});

export function screens(): Record<ScreenId, Screen> {
  return (registry ??= build());
}

export function currentScreen(state: State): Screen {
  return screens()[state.mode];
}

export function setScreen(state: State, id: ScreenId): void {
  if (state.mode === id) return;
  state.project.sixteenLevels.on = false; // 16 Levels is a SAMPLE-mode pad behaviour
  screens()[state.mode].leave?.(state);
  state.seqUi.confirm = null;
  state.mode = id;
  state.knobPage = 0;
  state.knobSel = 0;
  const screen = screens()[id];
  if (screen.enter) screen.enter(state);
  else state.status = screen.title;
}
