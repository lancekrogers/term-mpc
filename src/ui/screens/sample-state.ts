// UI state of the Sample, Chop and Sample Record screens and their menus,
// kept beside `State` (one record per State) so the shared State stays small.
import { type Pad } from "../../model.ts";
import { type InputSource, type InputStream } from "../../sampler.ts";
import { type ScreenId, type State, globalPad } from "../state.ts";

export type ZoomAt = "start" | "end" | "loop" | "sliceStart" | "sliceEnd";

export interface SampleUi {
  /** Waveform zoom 0..100 and the point it is centred on. */
  zoom: number;
  zoomAt: ZoomAt;
  /** The parameter the encoder and -/+ adjust: knob 0-2, plain or SHIFT. */
  sel: { k: number; shift: boolean };
  /** Manual chop: armed for PAD 1, and marking while the sample plays until `markUntil`. */
  manualArmed: boolean;
  markUntil: number;
  /** K1 Source choices; null until listed. */
  sources: InputSource[] | null;
  listing: boolean;
  stream: InputStream | null;
  streamIndex: number;
  /** The pad a take started on (-1 none), until the engine reports it idle. */
  takePad: number;
  /** Save Sample name entry. */
  name: string;
  nameAt: number;
  /** Fader menu and Input Config rows. */
  faderRow: number;
  configRow: number;
  /** Screen to return to from Input Config, Fader, Resample and Save Sample. */
  back: ScreenId;
  /** Resample: rendering (the pad), or -1. */
  rendering: number;
}

const uis = new WeakMap<State, SampleUi>();

export function sui(state: State): SampleUi {
  let ui = uis.get(state);
  if (!ui) {
    ui = {
      zoom: 0,
      zoomAt: "start",
      sel: { k: 0, shift: false },
      manualArmed: false,
      markUntil: 0,
      sources: null,
      listing: false,
      stream: null,
      streamIndex: -1,
      takePad: -1,
      name: "",
      nameAt: 0,
      faderRow: 0,
      configRow: 0,
      back: "sample",
      rendering: -1,
    };
    uis.set(state, ui);
  }
  return ui;
}

/** Global index of the pad the Sample pages edit: the 16 Levels source, the chop source or the selected pad. */
export function editIndex(state: State): number {
  const six = state.project.sixteenLevels;
  if (six.on) return six.pad;
  return globalPad(state, state.mode === "chop" ? state.chopSource : state.cursor);
}

export function editPad(state: State): Pad {
  return state.project.pads[editIndex(state)];
}
