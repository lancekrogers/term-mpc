// The one table of controls: what is printed on the panel, which keys reach
// it, and which named action it runs. The key handler, mouse hit-testing, the
// wheel, the chassis, the legend and the help screen all read it.
//
// Key specs: a typed character as it arrives ("z", "Z", "!"), or a named key
// with modifiers ("f1", "shift+space", "ctrl+r", "backspace").
import type { ModName } from "./modifiers.ts";

export type ActionName =
  // modes and pad play
  | "modeSample" | "inputConfig" | "modeSeq" | "stepEdit" | "padFx" | "flexBeat" | "knobFx" | "fxSelect"
  | "chop" | "noteOn" | "loop" | "reverse" | "mute" | "unmuteAll" | "sixteenLevels" | "sixteenType"
  // record and transport
  | "sampleRecord" | "sampleRecall" | "seqRecord" | "seqRecall" | "play" | "continue" | "playStop" | "stop"
  // utility
  | "erase" | "copy" | "noteRepeat" | "triplet" | "bankNext" | "bankPrev" | "sampleSelect" | "saveSample"
  | "tapTempo" | "metro" | "shift" | "minus" | "plus" | "undo" | "redo"
  // screen controls
  | "button" | "knob" | "fader" | "encoder" | "push" | "mainVolume" | "pad"
  // SHIFT + pad
  | "fullLevel" | "halfSeq" | "doubleSeq" | "countIn" | "compressor" | "halfSpeed" | "doubleSpeed" | "midiConfig"
  | "faderMenu" | "recQuantize" | "resample" | "song" | "trimSample" | "timeCorrect" | "warp" | "project"
  // app
  | "help" | "guide" | "back" | "quit" | "save" | "load" | "inputTest" | "inputPick" | "explain" | "arrows";

export type Group = "mode" | "padplay" | "record" | "util" | "screen" | "pad" | "app";

export interface Binding {
  id: string;
  group: Group;
  /** Printed on the control. */
  label: string;
  /** The SHIFT function printed under it. */
  shiftLabel?: string;
  /** A shorter SHIFT label for narrow places (under a pad). */
  short?: string;
  /** Keys that press it. */
  keys: string[];
  /** Keys that press it with SHIFT. */
  shiftKeys?: string[];
  /** Keys that turn it (knobs, fader, encoder, MAIN VOLUME). */
  turn?: { down: string[]; up: string[]; shiftDown?: string[]; shiftUp?: string[] };
  action?: ActionName;
  shiftAction?: ActionName;
  turnAction?: ActionName;
  /** Index passed to the action: pad 0-15, knob 0-2, button 0-2. */
  arg?: number;
  modifier?: ModName;
  /** Drawn on the chassis (false: keyboard only). */
  panel: boolean;
  /** What the help screen says it does, when the label alone does not. */
  help?: string;
}

const PAD_KEYS = "zxcvasdfqwer1234";
const PAD_SHIFT_KEYS = "ZXCVASDFQWER!@#$";
/** Hardware SHIFT+pad functions, pad 1 first. */
export const SHIFT_PADS: [string, string, ActionName][] = [
  ["FULL LEVEL", "FULL LVL", "fullLevel"],
  ["HALF SEQ", "HALF SEQ", "halfSeq"],
  ["DOUBLE SEQ", "DBL SEQ", "doubleSeq"],
  ["COUNT-IN", "COUNT-IN", "countIn"],
  ["COMPRESSOR", "COMP", "compressor"],
  ["HALF SPEED", "HALF SPD", "halfSpeed"],
  ["DOUBLE SPEED", "DBL SPD", "doubleSpeed"],
  ["MIDI CONFIG", "MIDI CFG", "midiConfig"],
  ["FADER", "FADER", "faderMenu"],
  ["REC QUANTIZE", "REC QNT", "recQuantize"],
  ["RESAMPLE", "RESAMPLE", "resample"],
  ["SONG", "SONG", "song"],
  ["TRIM SAMPLE", "TRIM", "trimSample"],
  ["TIME CORRECT", "TIME COR", "timeCorrect"],
  ["WARP", "WARP", "warp"],
  ["PROJECT", "PROJECT", "project"],
];

export const BINDINGS: Binding[] = [
  // ---- Mode ----
  { id: "sample", group: "mode", label: "SAMPLE", shiftLabel: "INPUT CONFIG", keys: ["f1", "ctrl+a"], shiftKeys: ["shift+f1"], action: "modeSample", shiftAction: "inputConfig", modifier: "sample", panel: true, help: "Sample Mode; hold + pad selects without playing" },
  { id: "seq", group: "mode", label: "SEQ", shiftLabel: "STEP EDIT", keys: ["f2", "ctrl+w"], shiftKeys: ["shift+f2"], action: "modeSeq", shiftAction: "stepEdit", modifier: "seq", panel: true, help: "Sequence Mode" },
  { id: "padfx", group: "mode", label: "PAD FX", shiftLabel: "FLEX BEAT", keys: ["f3", "ctrl+p"], shiftKeys: ["shift+f3"], action: "padFx", shiftAction: "flexBeat", panel: true },
  { id: "knobfx", group: "mode", label: "KNOB FX", shiftLabel: "FX SELECT", keys: ["f4", "ctrl+k"], shiftKeys: ["shift+f4"], action: "knobFx", shiftAction: "fxSelect", panel: true },
  // ---- Pad play ----
  { id: "chop", group: "padplay", label: "CHOP", shiftLabel: "NOTE ON", keys: ["5", "f5"], shiftKeys: ["%", "shift+f5"], action: "chop", shiftAction: "noteOn", panel: true, help: "chop the selected pad / back to trim" },
  { id: "loop", group: "padplay", label: "LOOP", shiftLabel: "REVERSE", keys: ["g", "f6"], shiftKeys: ["G", "shift+f6"], action: "loop", shiftAction: "reverse", panel: true, help: "loop the selected pad" },
  { id: "mute", group: "padplay", label: "MUTE", shiftLabel: "UNMUTE ALL", keys: ["m", "f7"], shiftKeys: ["M", "shift+f7"], action: "mute", shiftAction: "unmuteAll", modifier: "mute", panel: true, help: "mute mode: pads mute/unmute" },
  { id: "16levels", group: "padplay", label: "16 LEVELS", shiftLabel: "TYPE", keys: ["6", "f8"], shiftKeys: ["^", "shift+f8"], action: "sixteenLevels", shiftAction: "sixteenType", panel: true, help: "selected pad across all 16 pads" },
  // ---- Record and transport ----
  { id: "samplerecord", group: "record", label: "SAMPLE REC", shiftLabel: "RECALL", keys: ["f9", "ctrl+e"], shiftKeys: ["shift+f9"], action: "sampleRecord", shiftAction: "sampleRecall", panel: true, help: "Sample Record: tap a pad to record into it" },
  { id: "seqrecord", group: "record", label: "SEQ REC", shiftLabel: "RECALL", keys: ["f10", "ctrl+r"], shiftKeys: ["shift+f10"], action: "seqRecord", shiftAction: "seqRecall", panel: true, help: "arm / punch sequence recording" },
  { id: "play", group: "record", label: "PLAY", shiftLabel: "CONTINUE", keys: ["p"], shiftKeys: ["P"], action: "play", shiftAction: "continue", panel: true, help: "play from the start" },
  { id: "stop", group: "record", label: "STOP", keys: ["."], action: "stop", panel: true, help: "stop; twice quickly stops all audio" },
  // ---- Utility ----
  { id: "erase", group: "util", label: "ERASE", shiftLabel: "COPY", keys: ["backspace"], shiftKeys: ["shift+backspace"], action: "erase", shiftAction: "copy", modifier: "erase", panel: true, help: "then a pad: erase its sample / events / sequence" },
  { id: "noterepeat", group: "util", label: "NOTE REPEAT", shiftLabel: "TRIPLET", keys: ["n"], shiftKeys: ["N"], action: "noteRepeat", shiftAction: "triplet", modifier: "noteRepeat", panel: true, help: "held pads repeat; B1-B3 pick the division" },
  { id: "padbank", group: "util", label: "PAD BANK", shiftLabel: "PREV BANK", keys: ["b"], shiftKeys: ["B"], action: "bankNext", shiftAction: "bankPrev", modifier: "padBank", panel: true, help: "next bank A-H; hold + pad 1-8 jumps" },
  { id: "sampleselect", group: "util", label: "SAMPLE SEL", shiftLabel: "SAVE SAMPLE", keys: [";"], shiftKeys: [":"], action: "sampleSelect", shiftAction: "saveSample", panel: true, help: "browse samples for the selected pad" },
  { id: "taptempo", group: "util", label: "TAP TEMPO", shiftLabel: "METRO", keys: ["t"], shiftKeys: ["T"], action: "tapTempo", shiftAction: "metro", modifier: "tapTempo", panel: true, help: "tap the tempo; hold + encoder sets BPM" },
  { id: "shift", group: "util", label: "SHIFT", keys: ["tab", "shift+tab"], action: "shift", modifier: "shift", panel: true, help: "secondary functions (sticky: tap, then the control)" },
  { id: "minus", group: "util", label: "−", shiftLabel: "UNDO", keys: ["-"], shiftKeys: ["_", "ctrl+z"], action: "minus", shiftAction: "undo", panel: true, help: "decrease / previous" },
  { id: "plus", group: "util", label: "+", shiftLabel: "REDO", keys: ["="], shiftKeys: ["+", "ctrl+y"], action: "plus", shiftAction: "redo", panel: true, help: "increase / next" },
  // ---- Screen controls ----
  ...[0, 1, 2].map(
    (i): Binding => ({ id: `b${i + 1}`, group: "screen", label: `B${i + 1}`, keys: ["789"[i]], shiftKeys: ["&*("[i]], action: "button", shiftAction: "button", arg: i, panel: true, help: "page / function shown on the screen" }),
  ),
  ...[0, 1, 2].map(
    (i): Binding => ({
      id: `k${i + 1}`,
      group: "screen",
      label: `K${i + 1}`,
      keys: [],
      turn: { up: ["yui"[i]], down: ["hjk"[i]], shiftUp: ["YUI"[i]], shiftDown: ["HJK"[i]] },
      turnAction: "knob",
      arg: i,
      panel: true,
      help: "knob: parameter shown on the screen",
    }),
  ),
  { id: "fader", group: "screen", label: "FADER", keys: [], turn: { up: ["o"], down: ["l"] }, turnAction: "fader", panel: true, help: "pad volume (SHIFT+PAD 9 picks)" },
  { id: "encoder", group: "screen", label: "ENCODER", keys: ["enter"], shiftKeys: ["shift+enter"], turn: { up: ["right"], down: ["left"], shiftUp: ["shift+right"], shiftDown: ["shift+left"] }, action: "push", shiftAction: "push", turnAction: "encoder", panel: true, help: "turn / push" },
  { id: "mainvolume", group: "screen", label: "MAIN VOLUME", keys: [], turn: { up: ["]"], down: ["["] }, turnAction: "mainVolume", panel: true },
  // ---- Pads, hardware numbering: pad 1 bottom-left ----
  ...SHIFT_PADS.map(
    ([shiftLabel, short, shiftAction], i): Binding => ({
      id: `pad${i + 1}`,
      group: "pad",
      label: `PAD ${i + 1}`,
      shiftLabel,
      short,
      keys: [PAD_KEYS[i]],
      shiftKeys: [PAD_SHIFT_KEYS[i]],
      action: "pad",
      shiftAction,
      arg: i,
      panel: true,
    }),
  ),
  // ---- Keyboard only ----
  { id: "playstop", group: "app", label: "PLAY/STOP", shiftLabel: "CONTINUE", keys: ["space"], shiftKeys: ["shift+space"], action: "playStop", shiftAction: "continue", panel: false, help: "play, or stop when playing" },
  { id: "arrows", group: "app", label: "↑/↓", keys: [], turn: { up: ["up"], down: ["down"] }, turnAction: "arrows", panel: false, help: "up/down a list; on a value, raise/lower it (as +/−)" },
  { id: "explain", group: "app", label: "EXPLAIN", keys: ["\\", "ctrl+/"], action: "explain", panel: false, help: "explain mode: the next control says what it does here instead of doing it" },
  { id: "help", group: "app", label: "HELP", keys: ["?"], action: "help", panel: false, help: "this list" },
  { id: "guide", group: "app", label: "GUIDE", keys: ["ctrl+g"], action: "guide", panel: false, help: "the lessons: pick one, skip or go back a step" },
  { id: "back", group: "app", label: "BACK", keys: ["escape"], action: "back", panel: false, help: "close / disarm / back to SAMPLE" },
  { id: "quit", group: "app", label: "QUIT", keys: ["ctrl+c", "ctrl+q"], action: "quit", panel: false, help: "quit (saves)" },
  { id: "save", group: "app", label: "SAVE", keys: ["ctrl+s"], action: "save", panel: false, help: "save the project now (it also auto-saves)" },
  { id: "load", group: "app", label: "RELOAD", keys: ["ctrl+o"], action: "load", panel: false, help: "reload the project from disk" },
  { id: "inputtest", group: "app", label: "INPUT TEST", keys: ["ctrl+t"], action: "inputTest", panel: false, help: "play a sound and check the input hears it" },
  { id: "inputpick", group: "app", label: "INPUT", keys: ["ctrl+d"], action: "inputPick", panel: false, help: "choose the input device" },
];

export const BY_ID = new Map(BINDINGS.map((b) => [b.id, b]));

export type Variant = "press" | "shift" | "up" | "down" | "shiftUp" | "shiftDown";
export interface KeyHit {
  binding: Binding;
  variant: Variant;
}

/** Key spec -> control. Building it throws on a key bound twice. */
export const KEY_INDEX: Map<string, KeyHit> = (() => {
  const index = new Map<string, KeyHit>();
  const add = (keys: string[] | undefined, binding: Binding, variant: Variant) => {
    for (const key of keys ?? []) {
      const prior = index.get(key);
      if (prior) throw new Error(`key "${key}" is bound to both ${prior.binding.id} and ${binding.id}`);
      index.set(key, { binding, variant });
    }
  };
  for (const b of BINDINGS) {
    add(b.keys, b, "press");
    add(b.shiftKeys, b, "shift");
    add(b.turn?.up, b, "up");
    add(b.turn?.down, b, "down");
    add(b.turn?.shiftUp, b, "shiftUp");
    add(b.turn?.shiftDown, b, "shiftDown");
  }
  return index;
})();

const NAMES: Record<string, string> = {
  space: "space",
  backspace: "⌫",
  enter: "⏎",
  escape: "esc",
  left: "←",
  right: "→",
  up: "↑",
  down: "↓",
  tab: "tab",
};

/** A key spec as printed: "F1", "^R", "⇧F1", "⌫". */
export function keyLabel(spec: string): string {
  const parts = spec.split("+");
  const name = parts.pop() ?? "";
  const base = NAMES[name] ?? (/^f\d+$/.test(name) ? name.toUpperCase() : name === "" ? "+" : name);
  if (parts.includes("ctrl")) return `^${base.toUpperCase()}`;
  if (parts.includes("shift")) return `⇧${base}`;
  return base;
}

/** The first key of a control (for printing on it), or "". */
export function primaryKey(b: Binding): string {
  return b.keys[0] ? keyLabel(b.keys[0]) : "";
}

/** "y/h" for a turnable control. */
export function turnKeys(b: Binding, shift = false): string {
  const t = b.turn;
  if (!t) return "";
  const up = shift ? t.shiftUp?.[0] : t.up[0];
  const down = shift ? t.shiftDown?.[0] : t.down[0];
  return up && down ? `${keyLabel(up)}/${keyLabel(down)}` : "";
}
