// What every control does right now: one answer per control for the current
// screen, SHIFT and armed modes, read from the binding table and the screen's
// own handlers. The controls refuse what this says is dead, the panel dims
// it, the bottom line lists it and explain mode describes it, so the four
// cannot disagree.
import { BINDINGS, BY_ID, type Binding } from "./bindings.ts";
import { buttonFor, knobFor } from "./controls.ts";
import { faderView } from "./edit.ts";
import { armed } from "./modifiers.ts";
import { currentScreen } from "./screens/index.ts";
import type { Screen } from "./screens/types.ts";
import type { ScreenId, State } from "./state.ts";

/** "turn" for the knobs, fader, encoder and MAIN VOLUME; "press" for everything else (and the encoder's push). */
export type How = "press" | "turn";

/** Pad play buttons that act on the selected pad's sample: dark where the pads stand for something else. */
const SAMPLE_BUTTONS = new Set(["chop", "loop", "16levels"]);
/** Screens where those buttons have no function. */
const NO_SAMPLE_BUTTONS = new Set<ScreenId>([
  "seq",
  "stepedit",
  "song",
  "timecorrect",
  "project",
  "browser",
  "nameentry",
  "midiconfig",
  "fader",
  "resample",
  "fxselect",
  "inputconfig",
]);

/** Binding ids this screen leaves dark (both their plain and SHIFT functions). */
export function darkOn(screen: Screen): Set<string> {
  return NO_SAMPLE_BUTTONS.has(screen.id) ? SAMPLE_BUTTONS : new Set();
}

/** A control's SHIFT function applies: SHIFT is on and the control has one. */
export function shiftApplies(b: Binding, shift: boolean): boolean {
  return shift && (!!b.shiftAction || !!b.turn?.shiftUp || b.group === "pad" || b.group === "screen");
}

/** The pads' job right now, or null when they do nothing. */
export function padRole(state: State, local = state.cursor): string | null {
  const screen = currentScreen(state);
  if (state.copy) return "pick as a COPY destination";
  if (armed(state, "erase")) {
    if (state.mode === "chop") return "remove that slice";
    if (state.mode === "stepedit") return "erase that pad's events";
    const look = state.mode === "seq" ? null : screen.padLook?.(state, local);
    if (look && !look.tags) return null;
    if (state.mode === "seq" && !state.seqUi.sampleSeq && !state.seqRecord) return "erase that sequence";
    return state.playing || state.seqRecord ? "erase that pad's events" : "erase that pad's sample";
  }
  if (armed(state, "padBank")) return local < 8 ? "jump to bank A-H (pads 1-8)" : null;
  if (armed(state, "sample")) return "select the pad without playing it";
  if (armed(state, "mute")) return "mute / unmute the pad";
  if (screen.pad) return screen.padRole ? screen.padRole(state) : null;
  return "play the sample";
}

/** What -/+ do now. */
function minusPlusRole(state: State, shift: boolean, plus: boolean): string | null {
  if (shift) return plus ? "REDO" : "UNDO";
  if (state.noteRepeat) return "shift the repeat divisions";
  const mp = currentScreen(state).minusPlus;
  if (mp) return mp.label;
  const knob = knobFor(state, state.knobSel, false);
  return knob ? `nudge K${state.knobSel + 1} ${knob.label}` : null;
}

/**
 * What control `id` does now, as a short label, or null when it does nothing.
 * `shift`: SHIFT is on for this press (armed, or a shifted key).
 */
export function does(state: State, id: string, shift: boolean, how: How = "press"): string | null {
  const b = BY_ID.get(id);
  if (!b) return null;
  const screen = currentScreen(state);
  if (b.id === "shift") return "SHIFT";
  if (b.group === "pad") return shift ? (b.shiftLabel ?? null) : padRole(state, b.arg ?? 0);
  if (darkOn(screen).has(b.id)) return null;
  switch (b.id) {
    case "k1":
    case "k2":
    case "k3": {
      const k = knobFor(state, b.arg ?? 0, shift);
      if (!k) return null;
      return armed(state, "erase") ? `erase ${k.label} automation` : k.label;
    }
    case "b1":
    case "b2":
    case "b3":
      return buttonFor(state, b.arg ?? 0, shift)?.label ?? null;
    case "encoder":
      if (how === "press") return state.copy ? "finish the COPY" : (screen.push?.label ?? null);
      if (armed(state, "tapTempo")) return "BPM";
      return screen.encoder ? screen.encoder.label : null;
    case "fader":
      if (armed(state, "erase")) return "erase the fader's automation";
      if (screen.fader) return screen.faderRole ?? null;
      return faderView(state).on ? faderView(state).label : null;
    case "minus":
      return minusPlusRole(state, shift, false);
    case "plus":
      return minusPlusRole(state, shift, true);
    case "mainvolume":
      return "MAIN VOLUME";
    case "arrows": {
      if (screen.list?.(state) && !state.noteRepeat) return "move up/down the list";
      const plus = minusPlusRole(state, false, true);
      return plus ? `${plus} (as -/+)` : null;
    }
    case "chop":
      if (!shift && state.mode === "chop") return "back to the Trim page";
      break;
  }
  if (b.turnAction && !b.action) return b.label;
  return (shift && b.shiftLabel) || b.label;
}

/** Live with or without SHIFT for drawing: the plain or SHIFT function exists now, turning or pressing. */
export function liveNow(state: State, id: string, shift = armed(state, "shift")): boolean {
  const b = BY_ID.get(id);
  if (!b) return false;
  const s = shiftApplies(b, shift);
  return does(state, id, s, "press") !== null || (!!b.turn && does(state, id, s, "turn") !== null);
}

/** Ids of the panel controls that do something right now (SHIFT as armed). */
export function liveSet(state: State): Set<string> {
  const shift = armed(state, "shift");
  return new Set(BINDINGS.filter((b) => b.panel && liveNow(state, b.id, shift)).map((b) => b.id));
}
