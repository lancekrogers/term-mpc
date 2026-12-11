// The name entry page shared by Save Project, Save Sample and song export.
// As on the hardware: the ENCODER changes the character under the cursor
// (SHIFT for capitals), pushing it moves on, -/+ move the cursor, B2 erases a
// character and SHIFT+B2 all of them, B3 Do It, B1 Cancel. In a terminal the
// keyboard also types: printable keys insert (so 7 8 9 - = type, they are not
// B1-B3 or -/+ here), enter is Do It, esc Cancel, backspace erases, ctrl+u or
// shift+backspace clears, ←/→ move and ↑/↓ change the character.
import { text, type Frame, type Key, type Rect } from "tui";
import { armed, consume } from "./modifiers.ts";
import { boxFor } from "./screens/sample.ts";
import type { Screen } from "./screens/types.ts";
import { C, type ScreenId, type State } from "./state.ts";

export interface NameEntryOptions {
  /** Shown as the page title, e.g. "SAVE PROJECT". */
  title: string;
  initial?: string;
  /** Default 32 characters. */
  maxLength?: number;
  /** A line under the name, e.g. where it will be written. */
  hint?: string;
  /** "path": the encoder also offers / and ~ (folder paths). */
  chars?: "name" | "path";
  /** B3 Do It with a non-empty name. The page has closed already (the previous screen is back). */
  onDone: (state: State, name: string) => void;
  /** B1 Cancel or esc. */
  onCancel?: (state: State) => void;
}

interface Entry {
  opts: NameEntryOptions;
  chars: string[];
  pos: number;
  back: ScreenId;
  /** The initial name is untouched: the first typed character replaces it. */
  fresh: boolean;
}

const LOWER = " abcdefghijklmnopqrstuvwxyz0123456789-_.";
const UPPER = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.";
const entries = new WeakMap<State, Entry>();
/** Keys that edit or move; any other key (a bare modifier, focus) leaves the initial name to be replaced. */
const EDIT_KEYS = new Set(["backspace", "delete", "left", "right", "home", "end", "up", "down"]);

/** Opens the name entry over the current screen; it returns there when done or cancelled. */
export function openNameEntry(state: State, opts: NameEntryOptions): void {
  const max = opts.maxLength ?? 32;
  const chars = [...(opts.initial ?? "")].slice(0, max);
  const back = state.mode === "nameentry" ? (entries.get(state)?.back ?? "sample") : state.mode;
  entries.set(state, { opts, chars, pos: chars.length, back, fresh: chars.length > 0 });
  // Not setScreen: the screen underneath keeps its state (no leave/enter).
  state.mode = "nameentry";
  state.status = `${opts.title}: type a name · ⏎ do it · esc cancel`;
}

/** The name being edited, or null when no name entry is open. */
export function nameEntryText(state: State): string | null {
  const e = entries.get(state);
  return e && state.mode === "nameentry" ? e.chars.join("") : null;
}

function entryOf(state: State): Entry | undefined {
  return state.mode === "nameentry" ? entries.get(state) : undefined;
}

function close(state: State, e: Entry): void {
  entries.delete(state);
  if (state.mode === "nameentry") state.mode = e.back;
}

export function nameDoIt(state: State): void {
  const e = entryOf(state);
  if (!e) return;
  const name = e.chars.join("").trim();
  if (!name) {
    state.status = `${e.opts.title}: enter a name first`;
    return;
  }
  close(state, e);
  e.opts.onDone(state, name);
}

export function nameCancel(state: State): void {
  const e = entryOf(state);
  if (!e) return;
  close(state, e);
  state.status = `${e.opts.title.toLowerCase()} cancelled`;
  e.opts.onCancel?.(state);
}

function insert(e: Entry, s: string): void {
  const max = e.opts.maxLength ?? 32;
  for (const ch of s) {
    if (e.chars.length >= max) return;
    if (ch < " " || ch === "\x7f") continue;
    e.chars.splice(e.pos, 0, ch);
    e.pos++;
  }
}

/** ENCODER: the character under the cursor steps through letters, digits and - _ . (capitals with SHIFT). */
export function nameTurn(state: State, dir: number, shift: boolean): void {
  const e = entryOf(state);
  if (!e || dir === 0) return;
  e.fresh = false;
  const set = (shift ? UPPER : LOWER) + (e.opts.chars === "path" ? "/~" : "");
  const cur = e.chars[e.pos] ?? " ";
  let at = set.indexOf(cur);
  if (at < 0) at = set.indexOf(shift ? cur.toUpperCase() : cur.toLowerCase());
  const next = set[(Math.max(0, at) + dir + set.length * 4) % set.length];
  if (e.pos >= e.chars.length) {
    if (e.chars.length >= (e.opts.maxLength ?? 32)) return;
    e.chars.push(next);
  } else e.chars[e.pos] = next;
}

/** -/+ (and ←/→): the cursor. */
export function nameMove(state: State, dir: number): void {
  const e = entryOf(state);
  if (!e) return;
  e.fresh = false;
  e.pos = Math.min(e.chars.length, Math.max(0, e.pos + dir));
}

/** B2: the character under the cursor (or the last one, at the end). */
export function nameErase(state: State): void {
  const e = entryOf(state);
  if (!e) return;
  e.fresh = false;
  if (e.pos < e.chars.length) e.chars.splice(e.pos, 1);
  else if (e.chars.length > 0) {
    e.chars.pop();
    e.pos = e.chars.length;
  }
}

export function nameClear(state: State): void {
  const e = entryOf(state);
  if (!e) return;
  e.fresh = false;
  e.chars = [];
  e.pos = 0;
}

function shiftHeld(state: State, key: Key): boolean {
  const on = armed(state, "shift");
  if (on) consume(state, "shift");
  return key.shift || on;
}

/**
 * Keys while the name entry is open. Returns false for keys it leaves to the
 * binding table (tab = SHIFT, the mouse).
 */
export function handleNameKey(state: State, key: Key): boolean {
  const e = entryOf(state);
  if (!e) return false;
  if (key.name === "mouse" || key.name === "tab") return false;
  if (key.event === "release") return true;
  const typing = key.name === "paste" || key.name === "space" || (key.name === "char" && !key.ctrl && !key.alt);
  if (typing && e.fresh) {
    e.chars = [];
    e.pos = 0;
  }
  if (typing || EDIT_KEYS.has(key.name) || (key.ctrl && key.text.toLowerCase() === "u")) e.fresh = false;
  if (key.name === "paste") insert(e, key.text.replace(/\s+/g, " "));
  else if (key.name === "space") insert(e, " ");
  else if (key.name === "char" && key.ctrl && key.text.toLowerCase() === "u") nameClear(state);
  else if (key.name === "char" && !key.ctrl && !key.alt) insert(e, key.text);
  else if (key.name === "enter") nameDoIt(state);
  else if (key.name === "escape") nameCancel(state);
  else if (key.name === "backspace") {
    if (shiftHeld(state, key)) nameClear(state);
    else if (e.pos > 0) {
      e.chars.splice(e.pos - 1, 1);
      e.pos--;
    }
  } else if (key.name === "delete") nameErase(state);
  else if (key.name === "left") nameMove(state, -1);
  else if (key.name === "right") nameMove(state, 1);
  else if (key.name === "home") e.pos = 0;
  else if (key.name === "end") e.pos = e.chars.length;
  else if (key.name === "up" || key.name === "down") nameTurn(state, key.name === "up" ? 1 : -1, shiftHeld(state, key));
  return true;
}

function draw(state: State, frame: Frame, rect: Rect): void {
  const e = entries.get(state);
  if (!e) return;
  const inside = boxFor(state, frame, rect, e.opts.title);
  const x = inside.x + 1;
  let y = inside.y;
  text(frame, x, y, "NAME", { fg: C.muted }, inside);
  y += 1;
  const width = Math.max(4, inside.columns - 4);
  const from = Math.max(0, e.pos - width + 1);
  for (let i = 0; i < Math.min(width, e.chars.length - from + 1); i++) {
    const at = from + i;
    const ch = e.chars[at] ?? " ";
    const style = at === e.pos ? { fg: "#000000", bg: C.accent, bold: true } : { fg: e.fresh ? C.accent : C.selected, bold: true, underline: true };
    text(frame, x + i, y, ch, style, inside);
  }
  y += 2;
  if (e.opts.hint && y < inside.y + inside.rows) text(frame, x, y++, e.opts.hint, { fg: C.faint }, inside);
  const help = [`${e.fresh ? "typing replaces the name" : "type a name"} · ⏎ DO IT · esc CANCEL`, "⌫ erase · ^U clear · ←→ move · ↑↓ change"];
  for (const line of help) if (y < inside.y + inside.rows) text(frame, x, y++, line, { fg: C.muted }, inside);
}

export const nameEntryScreen: Screen = {
  id: "nameentry",
  title: "NAME",
  draw,
  buttons: (state) => [
    { label: "CANCEL", press: () => nameCancel(state) },
    { label: "ERASE", press: () => nameErase(state) },
    { label: "DO IT", press: () => nameDoIt(state) },
  ],
  shiftButtons: (state) => [
    { label: "CANCEL", press: () => nameCancel(state) },
    { label: "CLEAR", press: () => nameClear(state) },
    { label: "DO IT", press: () => nameDoIt(state) },
  ],
  encoder: { label: "char", turn: (state, dir, shift) => nameTurn(state, dir, shift) },
  push: { label: "next", press: (state) => nameMove(state, 1) },
  minusPlus: { label: "cursor", press: (state, dir) => nameMove(state, dir) },
  pad: () => true,
  padRole: () => null,
  legend: () => "type a name  ⏎ DO IT  esc CANCEL  ⌫ erase  ^U clear  ←→ move  ↑↓ char",
  leave: (state) => {
    const e = entries.get(state);
    if (e) {
      entries.delete(state);
      e.opts.onCancel?.(state);
    }
  },
};
