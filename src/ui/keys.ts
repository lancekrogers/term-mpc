import { type Frame, type Key } from "tui";
import { quitApp } from "./actions.ts";
import { toggleGuide } from "./guide.ts";
import { BACK_KEY, SKIP_KEY, backStep, handleMenuKey, skipStep, syncLesson } from "./lesson.ts";
import { KEY_INDEX, type KeyHit } from "./bindings.ts";
import { pressControl, turnControl } from "./controls.ts";
import { automateChanges, syncEngine } from "./edit.ts";
import { handleMouse, insideRect } from "./mouse.ts";
import { handleNameKey } from "./nameentry.ts";
import { handlePickerKey } from "./screens/record.ts";
import { type State, globalPad } from "./state.ts";

/** A key as the binding table writes it: "z", "Z", "!", "f1", "shift+space", "ctrl+r". */
export function keyId(key: Key): string {
  if (key.name === "char") {
    // Without the kitty protocol a plain space arrives as a typed " ".
    if (key.text === " ") return `${key.ctrl ? "ctrl+" : ""}${key.alt ? "alt+" : ""}${key.shift ? "shift+" : ""}space`;
    if (key.ctrl) return `ctrl+${key.text.toLowerCase()}`;
    if (key.alt) return `alt+${key.text}`;
    return key.text;
  }
  return `${key.ctrl ? "ctrl+" : ""}${key.alt ? "alt+" : ""}${key.shift ? "shift+" : ""}${key.name}`;
}

/** The control a key reaches, falling back to the key's own base with SHIFT for terminals that report Shift as a flag. */
export function lookupKey(key: Key): KeyHit | null {
  const hit = KEY_INDEX.get(keyId(key));
  if (hit) return hit;
  if (!key.shift || key.ctrl || key.alt) return null;
  const base = KEY_INDEX.get(key.name === "char" ? key.base : key.name);
  if (!base) return null;
  if (base.variant === "press" && base.binding.shiftKeys) return { binding: base.binding, variant: "shift" };
  if (base.variant === "up" && base.binding.turn?.shiftUp) return { binding: base.binding, variant: "shiftUp" };
  if (base.variant === "down" && base.binding.turn?.shiftDown) return { binding: base.binding, variant: "shiftDown" };
  return null;
}

const HELP_NEXT = new Set(["right", "down", "=", "+", "space"]);
const HELP_PREV = new Set(["left", "up", "-"]);

export function handleKey(state: State, key: Key): boolean {
  const id = keyId(key);
  if (id === "ctrl+c" || id === "ctrl+q") {
    quitApp(state);
    return true;
  }
  if (state.guide.menu.open && handleMenuKey(state, key, id)) return true;
  if (state.intro) {
    // The intro closes on any key, and that key still does its job (a pad still plays); esc only closes it.
    // A click closes it too, and reaches the panel when it landed outside the box.
    state.intro = false;
    state.introSeen = true;
    const m = key.mouse;
    const throughBox = m?.action === "press" && !!state.introRect && !insideRect(m.x, m.y, state.introRect);
    if (id === "escape" || (key.name === "mouse" && !throughBox)) return true;
  }
  if (state.picking) return handlePickerKey(state, key);
  if (state.mode === "nameentry" && handleNameKey(state, key)) return true;
  if (state.help) {
    if (lookupKey(key)?.binding.id === "guide") {
      state.help = false;
      toggleGuide(state);
    } else if (HELP_NEXT.has(id) || (key.name === "char" && HELP_NEXT.has(key.text))) state.helpPage++;
    else if (HELP_PREV.has(id) || (key.name === "char" && HELP_PREV.has(key.text))) state.helpPage = Math.max(0, state.helpPage - 1);
    else state.help = false;
    return true;
  }
  if (key.name === "mouse") return handleMouse(state, key);
  if ((id === SKIP_KEY || id === BACK_KEY) && state.guide.lesson) {
    if (id === SKIP_KEY) skipStep(state);
    else backStep(state);
    state.guide.open = true;
    return true;
  }
  const hit = lookupKey(key);
  if (!hit) return false;
  const by = key.base || null;
  const id2 = hit.binding.id;
  switch (hit.variant) {
    case "press":
    case "shift":
      // A held key repeats; only turning controls follow the repeat.
      if (key.event === "repeat") return true;
      pressControl(state, id2, { shift: hit.variant === "shift", by });
      return true;
    case "up":
    case "down":
      turnControl(state, id2, hit.variant === "up" ? 1 : -1);
      return true;
    case "shiftUp":
    case "shiftDown":
      turnControl(state, id2, hit.variant === "shiftUp" ? 1 : -1, { shift: true });
      return true;
  }
}

/** Key and mouse handling, then the engine catches up with whatever changed. */
export function onKey(state: State, key: Key, _frame?: Frame): boolean {
  const pad = globalPad(state, state.cursor);
  const project = state.project;
  const before = { ...project.pads[pad] };
  const handled = handleKey(state, key);
  // Undo, redo and reload swap the whole project: those are not knob moves.
  if (state.project === project) automateChanges(state, pad, before);
  syncEngine(state);
  if (state.guide.lesson) syncLesson(state);
  return handled;
}
