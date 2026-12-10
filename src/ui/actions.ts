// Every named action a control can run. Behaviour that arrives with a later
// screen opens its placeholder screen or names itself on the status line.
import { type Division } from "../model.ts";
import { link, rt } from "./ctx.ts";
import type { ActionName } from "./bindings.ts";
import { openBrowser } from "./browser.ts";
import {
  cycleMetronome,
  cycleSixteenType,
  doRedo,
  doUndo,
  loadState,
  saveState,
  SEQ_EDITS,
  startCopy,
  switchBank,
  tapTempo,
  toggleCountIn,
  toggleFullLevel,
  toggleLoop,
  toggleNoteOn,
  toggleRecQuantize,
  toggleReverse,
  toggleSixteen,
  transformSeq,
  unmuteAll,
} from "./edit.ts";
import { armed, clearMods, consume } from "./modifiers.ts";
import { currentScreen, setScreen } from "./screens/index.ts";
import { placeholder } from "./screens/placeholder.ts";
import { toggleKnobFx } from "./screens/knobfx.ts";
import { openPicker, testInput } from "./screens/record.ts";
import { cancelSeqUi, enterSampleSeq, leaveSampleSeq } from "./screens/seqtools.ts";
import { openFrom, toggleWarpMode, trim } from "./screens/sample-edits.ts";
import { recall, sampleRecordButton, stopStream, stopTake } from "./screens/sample-record.ts";
import { type ScreenId, type State, BANK_NAMES } from "./state.ts";
import { play, playStop, seqRecall, setNoteRepeat, setRepeatDivision, shiftRepeatWindow, stopTransport, toggleSeqRecord } from "./transport.ts";

export interface ActionCtx {
  /** Pad 0-15, knob or button 0-2. */
  arg: number;
  dir: number;
  shift: boolean;
  /** Key base (or "mouse") holding the control, or null. */
  by: string | null;
}
type ActionFn = (state: State, c: ActionCtx) => void;

const open = (id: ScreenId): ActionFn => (state) => setScreen(state, id);
const later =
  (name: string, arrivesWith: string): ActionFn =>
  (state) =>
    placeholder(state, name, arrivesWith);
const seqEdit =
  (name: string, edit: keyof typeof SEQ_EDITS): ActionFn =>
  (state) =>
    transformSeq(state, name, SEQ_EDITS[edit]);

/** Actions handled by the control layer itself (knobs, B1-B3, pads, ...) never reach this table. */
const routed: ActionFn = () => {};

export const ACTIONS: Record<ActionName, ActionFn> = {
  modeSample: (state) => {
    if (armed(state, "seq")) {
      consume(state, "seq");
      enterSampleSeq(state);
      return;
    }
    leaveSampleSeq(state, "sample");
  },
  inputConfig: (state) => openFrom(state, "inputconfig"),
  modeSeq: (state) => {
    if (armed(state, "sample")) {
      consume(state, "sample");
      enterSampleSeq(state);
      return;
    }
    leaveSampleSeq(state, "seq");
  },
  stepEdit: open("stepedit"),
  padFx: open("padfx"),
  flexBeat: open("flexbeat"),
  knobFx: (state) => toggleKnobFx(state, setScreen),
  fxSelect: open("fxselect"),
  chop: (state) => setScreen(state, state.mode === "chop" ? "sample" : "chop"),
  noteOn: toggleNoteOn,
  loop: toggleLoop,
  reverse: toggleReverse,
  mute: (state) => {
    state.status = armed(state, "mute") ? "MUTE: pads mute and unmute (MUTE again ends)" : "mute mode off";
  },
  unmuteAll,
  sixteenLevels: toggleSixteen,
  sixteenType: (state) => cycleSixteenType(state),
  sampleRecord: sampleRecordButton,
  sampleRecall: recall,
  seqRecord: toggleSeqRecord,
  seqRecall,
  play: (state) => play(state, false),
  continue: (state) => play(state, true),
  playStop,
  stop: (state) => {
    stopTake(state);
    stopTransport(state);
  },
  erase: (state) => {
    state.status = armed(state, "erase")
      ? state.mode === "seq"
        ? "ERASE: tap a pad to erase that sequence"
        : state.playing
          ? "ERASE: tap a pad to erase its events (hold both to erase as it plays)"
          : "ERASE: tap a pad to erase its sample"
      : "erase off";
  },
  copy: startCopy,
  noteRepeat: (state) => setNoteRepeat(state, armed(state, "noteRepeat")),
  triplet: (state) => {
    const d = state.nrDivision;
    setRepeatDivision(state, (d.endsWith("T") ? d.slice(0, -1) : `${d}T`) as Division);
  },
  bankNext: (state) => switchBank(state, 1),
  bankPrev: (state) => switchBank(state, -1),
  sampleSelect: openBrowser,
  saveSample: (state) => openFrom(state, "savesample"),
  tapTempo,
  metro: cycleMetronome,
  shift: (state) => {
    state.status = armed(state, "shift") ? "SHIFT: the next control runs its SHIFT function" : "shift off";
  },
  minus: routed,
  plus: routed,
  undo: doUndo,
  redo: doRedo,
  button: routed,
  knob: routed,
  fader: routed,
  encoder: routed,
  push: routed,
  mainVolume: routed,
  pad: routed,
  fullLevel: toggleFullLevel,
  halfSeq: seqEdit("HALF SEQ", "halfSeq"),
  doubleSeq: seqEdit("DOUBLE SEQ", "doubleSeq"),
  countIn: toggleCountIn,
  compressor: open("compressor"),
  halfSpeed: seqEdit("HALF SPEED", "halfSpeed"),
  doubleSpeed: seqEdit("DOUBLE SPEED", "doubleSpeed"),
  midiConfig: open("midiconfig"),
  faderMenu: (state) => openFrom(state, "fader"),
  recQuantize: toggleRecQuantize,
  resample: (state) => openFrom(state, "resample"),
  song: open("song"),
  trimSample: trim,
  timeCorrect: open("timecorrect"),
  warp: toggleWarpMode,
  project: open("project"),
  help: (state) => {
    state.help = true;
    state.helpPage = 0;
  },
  back: goBack,
  quit: quitApp,
  save: (state) => {
    saveState(state);
    state.status = `saved ${state.project.name}`;
  },
  load: (state) => {
    loadState(state);
    state.status = `reloaded ${state.project.name}`;
  },
  inputTest: testInput,
  inputPick: (state) => openPicker(state, "choose"),
};

/** -/+ : the NOTE REPEAT division window, the screen's own use, or the last knob turned. */
export function minusPlus(state: State, dir: number, nudgeKnob: (dir: number) => boolean): void {
  if (state.noteRepeat) {
    shiftRepeatWindow(state, dir);
    return;
  }
  const mp = currentScreen(state).minusPlus;
  if (mp) mp.press(state, dir);
  else if (!nudgeKnob(dir)) state.status = `-/+ do nothing on ${currentScreen(state).title}`;
}

export function quitApp(state: State): void {
  if (state.sampling) {
    state.sampling.cancel();
    state.sampling = null;
  }
  stopStream(state);
  saveState(state);
  // Close the engine first so the sink gets EOF rather than SIGKILL.
  link.stopAll();
  void link.close().finally(() => rt.appRef?.exit(0));
}

/** esc: cancel what is armed or open, then leave the screen. */
export function goBack(state: State): void {
  const cleared = clearMods(state);
  if (state.copy) {
    state.copy = null;
    state.status = "copy cancelled";
    return;
  }
  if (cancelSeqUi(state)) return;
  if (cleared.length > 0) {
    state.status = `${cleared.map((m) => m.toUpperCase()).join(" ")} off`;
    return;
  }
  if (state.mode !== "sample") {
    setScreen(state, "sample");
    state.status = "back to SAMPLE · ctrl+c quits";
  } else {
    state.status = `esc = back · ctrl+c = quit · ? help · bank ${BANK_NAMES[state.bank]}`;
  }
}

