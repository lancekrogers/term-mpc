// What a screen gives the chassis. The panel's K1-K3, B1-B3, ENCODER, -/+
// and pads reach the current screen through these; the legend and the B
// button captions are read from the same definitions.
import type { Frame, Rect } from "tui";
import type { ScreenId, State } from "../state.ts";

export interface KnobDef {
  label: string;
  display: string;
  /** 0..1 for the slider position. */
  meter: number;
  apply: (dir: number) => void;
  /** Set from a 0..1 slider drag, when the value is continuous. */
  set?: (v: number) => void;
}

export interface ButtonDef {
  label: string;
  press: () => void;
  /** Lit (the page or function in effect). */
  active?: boolean;
  /** The page tab on the display, when it differs from the label (a value, title case). */
  tab?: string;
}

export interface PadPress {
  vel: number;
  /** Key (or "mouse") holding the pad down, for Note On release. */
  heldKey: string | null;
}

export interface Screen {
  id: ScreenId;
  title: string;
  draw: (state: State, frame: Frame, rect: Rect) => void;
  /** K1-K3 on the current page (missing entries are unused knobs). */
  knobs?: (state: State) => (KnobDef | null)[];
  /** SHIFT+K1-K3; a missing entry falls back to the plain knob. */
  shiftKnobs?: (state: State) => (KnobDef | null)[];
  /** B1-B3. */
  buttons?: (state: State) => (ButtonDef | null)[];
  /** SHIFT+B1-B3. */
  shiftButtons?: (state: State) => (ButtonDef | null)[];
  encoder?: { label: string; turn: (state: State, dir: number, shift: boolean) => void };
  push?: { label: string; press: (state: State, shift?: boolean) => void };
  /** -/+ (SHIFT gives UNDO/REDO before this is asked). */
  minusPlus?: { label: string; press: (state: State, dir: number) => void };
  /** A pad press with no modifier armed. Return false to let the pad play. */
  pad?: (state: State, local: number, hit: PadPress) => boolean;
  enter?: (state: State) => void;
  leave?: (state: State) => void;
  /** The fader, when the screen uses it (otherwise it moves the fader target). */
  fader?: (state: State, dir: number, shift: boolean) => void;
  /** What the screen's own fader does, for the legend and explain mode (required with `fader`). */
  faderRole?: string;
  /** What a pad press does here (required with `pad`); null when pads do nothing. */
  padRole?: (state: State) => string | null;
  /** A vertical list has the focus: the highlighted row and a move (+1 = down). ↑/↓ and the wheel over the display move it; otherwise they act as -/+. */
  list?: (state: State) => { index: number; move: (dir: number) => void } | null;
  /** What a pad shows instead of its sample (a sequence, an effect, a pick), or null. */
  padLook?: (state: State, local: number) => PadLook | null;
  /** Replaces the generated bottom line (a page where the keys do something else, like typing). */
  legend?: (state: State) => string;
  /** A vertical drag on a held pad: pressure 0..1. */
  pressure?: (state: State, local: number, value: number) => void;
  /** The mouse button was let go. */
  mouseUp?: (state: State) => void;
}

export interface PadLook {
  /** Shown after the pad number. */
  label: string;
  /** Has content: marked, and in the sample's colour unless `color` says otherwise (grey when false). */
  lit: boolean;
  /** Filled bright (playing, engaged, in the mask, or blinking while queued). */
  hot: boolean;
  /** Outlined as the current one; when left out, the selected pad is. */
  selected?: boolean;
  /** Picked (Time Correct, COPY). */
  marked?: boolean;
  /** Palette colour. */
  color?: number;
  /** Keep the pad's sample tags (mute, loop, reverse, Note On) and level bar. */
  tags?: boolean;
}
