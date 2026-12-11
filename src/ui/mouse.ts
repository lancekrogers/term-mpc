import { type Key, type Rect } from "tui";
import { BY_ID } from "./bindings.ts";
import { pressControl, turnControl } from "./controls.ts";
import { type Control, type State, clamp, globalPad } from "./state.ts";
import { MOUSE, releaseMouseMods } from "./modifiers.ts";
import { releaseHeld, setNoteRepeat } from "./transport.ts";
import { currentScreen } from "./screens/index.ts";

export function insideRect(x: number, y: number, r: Rect): boolean {
  return x >= r.x && x < r.x + r.columns && y >= r.y && y < r.y + r.rows;
}

/** 0..1 from the top of a rect (top = 1). */
function height(y: number, r: Rect): number {
  return clamp(1 - (y - r.y) / Math.max(1, r.rows - 1), 0, 1);
}

/** Sets a turnable control from the pointer: y for the fader, x for the others. */
function dragTo(state: State, c: Control, x: number, y: number, drag: boolean): void {
  if (c.id === "fader") {
    turnControl(state, c.id, 0, { to: height(y, c.rect), drag });
    return;
  }
  const inner = Math.max(1, c.rect.columns - 2);
  const frac = clamp((x - (c.rect.x + 1)) / Math.max(1, inner - 1), 0, 1);
  turnControl(state, c.id, 0, { to: frac, drag });
}

export function handleMouse(state: State, key: Key): boolean {
  const m = key.mouse;
  if (!m) return true;
  const hit = state.hits.find((h) => insideRect(m.x, m.y, h.rect));
  const b = hit ? BY_ID.get(hit.id) : undefined;
  if (m.action === "scroll-up" || m.action === "scroll-down") {
    const overList = !hit && state.displayRect && insideRect(m.x, m.y, state.displayRect) && currentScreen(state).list?.(state);
    if (overList) turnControl(state, "arrows", m.action === "scroll-up" ? 1 : -1);
    else if (hit && b?.turnAction) turnControl(state, hit.id, m.action === "scroll-up" ? 1 : -1);
    return true;
  }
  if (m.action === "press" && m.button === "left") {
    if (!hit || !b) return true;
    if (b.group === "pad") {
      // Higher on the pad hits harder, like a velocity-sensitive pad.
      const vel = Math.round(27 + 100 * height(m.y, hit.rect));
      state.dragId = hit.id;
      state.pressure = { pad: globalPad(state, b.arg ?? 0), value: 0 };
      pressControl(state, hit.id, { by: "mouse", vel });
      return true;
    }
    if (b.id === "encoder") {
      // Left third turns down, right third up, the middle pushes.
      const third = (m.x - hit.rect.x) / Math.max(1, hit.rect.columns);
      if (third < 1 / 3) turnControl(state, hit.id, -1);
      else if (third >= 2 / 3) turnControl(state, hit.id, 1);
      else pressControl(state, hit.id);
      return true;
    }
    if (b.turnAction) {
      state.dragId = hit.id;
      dragTo(state, hit, m.x, m.y, false);
      return true;
    }
    // A modifier button stays down while the mouse button does.
    pressControl(state, hit.id, b.modifier ? { by: MOUSE } : {});
    return true;
  }
  if (m.action === "drag" && state.dragId) {
    const control = state.hits.find((h) => h.id === state.dragId);
    if (!control) return true;
    const pad = BY_ID.get(control.id);
    if (pad?.group === "pad") {
      state.pressure.value = height(m.y, control.rect);
      currentScreen(state).pressure?.(state, pad.arg ?? 0, state.pressure.value);
    } else dragTo(state, control, m.x, m.y, true);
    return true;
  }
  if (m.action === "release") {
    state.dragId = null;
    state.pressure.value = 0;
    for (const [pad, by] of [...state.held]) if (by === MOUSE) releaseHeld(state, pad);
    currentScreen(state).mouseUp?.(state);
    if (releaseMouseMods(state).includes("noteRepeat")) setNoteRepeat(state, false);
    return true;
  }
  return true;
}
