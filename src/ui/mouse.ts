import { type Key, type Rect } from "tui";
import { deviceControl, tapPad } from "./keys.ts";
import { knobPages } from "./knobs.ts";
import { setMode } from "./modes.ts";
import { type State, clamp, dbFromMeter, dbText, padAt, padName } from "./state.ts";
import { releaseHeld } from "./transport.ts";

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export function isSliderId(id: string): boolean {
  return id === "mainvolume" || id === "fader" || /^knob[0-2]$/.test(id);
}

/** Sets a slider from the pointer position: x for horizontal, y for the fader. */
export function applySlider(state: State, id: string, mx: number, my: number, rect: Rect): void {
  if (id === "fader") {
    const frac = clamp(1 - (my - rect.y) / Math.max(1, rect.rows - 1), 0, 1);
    const pad = padAt(state, state.cursor);
    pad.volumeDb = dbFromMeter(frac);
    state.status = `pad ${padName(state, state.cursor)} level ${dbText(pad.volumeDb)}`;
    return;
  }
  const innerW = Math.max(1, rect.columns - 2);
  const frac = clamp((mx - (rect.x + 1)) / Math.max(1, innerW - 1), 0, 1);
  if (id === "mainvolume") {
    state.project.mainVolume = frac;
    state.status = `master volume ${Math.round(frac * 100)}%`;
    return;
  }
  const idx = Number(id.slice(4));
  state.knobSel = idx;
  const pages = knobPages(state);
  const page = pages[Math.min(state.knobPage, Math.max(0, pages.length - 1))];
  const knob = page?.knobs[idx];
  if (knob?.set) {
    knob.set(frac);
    const fresh = knobPages(state)[Math.min(state.knobPage, Math.max(0, pages.length - 1))]?.knobs[idx];
    state.status = `K${idx + 1} ${fresh?.label ?? knob.label} ${fresh?.display ?? ""}`;
  }
}

export function handleMouse(state: State, key: Key): boolean {
  const m = key.mouse;
  if (!m) return true;
  if (m.action === "press" && m.button === "left") {
    const control = state.deviceHits.find((h) => insideRect(m.x, m.y, h.rect));
    if (control?.id.startsWith("pad:")) {
      // Clicking higher on a pad hits harder, like a velocity-sensitive pad.
      const r = control.rect;
      const vel = Math.round(127 - (100 * (m.y - r.y)) / Math.max(1, r.rows - 1));
      tapPad(state, Number(control.id.slice(4)), "mouse", clamp(vel, 1, 127));
      return true;
    }
    if (control) {
      if (isSliderId(control.id)) {
        state.dragId = control.id;
        applySlider(state, control.id, m.x, m.y, control.rect);
      } else {
        deviceControl(state, control.id);
      }
      return true;
    }
    const mode = state.modeHits.find((h) => insideRect(m.x, m.y, h));
    if (mode?.mode) {
      setMode(state, mode.mode);
      return true;
    }
    const hit = state.padHits.find((h) => insideRect(m.x, m.y, h));
    if (hit && hit.pad !== undefined) tapPad(state, hit.pad, "mouse");
    return true;
  }
  if (m.action === "drag" && state.dragId) {
    const control = state.deviceHits.find((h) => h.id === state.dragId);
    if (control) applySlider(state, state.dragId, m.x, m.y, control.rect);
    return true;
  }
  if (m.action === "release") {
    state.dragId = null;
    for (const [pad, by] of [...state.held]) if (by === "mouse") releaseHeld(state, pad);
    return true;
  }
  return true;
}
// ---------------------------------------------------------------------------
// MPC Sample chassis (device.ts): view model, compact LCD contents, clicks
// ---------------------------------------------------------------------------

export function insideRect(x: number, y: number, r: Rect): boolean {
  return x >= r.x && x < r.x + r.columns && y >= r.y && y < r.y + r.rows;
}
