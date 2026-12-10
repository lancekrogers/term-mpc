// Takeover for mouse drags of K1-K3 and the fader. The pointer stands in for
// the hardware control's position; a parameter that was changed some other
// way (keys, a page change, another pad) no longer sits where the control
// was left, and the takeover mode decides how the two meet again.
import type { Takeover } from "../model.ts";
import type { State } from "./state.ts";

const NEAR = 0.02;

/** The takeover mode in force for a control. */
export function takeoverMode(state: State, id: string): Takeover {
  const t = state.project.takeover;
  if (id === "fader") return t.fader;
  return state.project.knobFx.on ? t.knobFx : t.params;
}

/** Whether the control has lost the parameter: never touched counts as holding it. */
function lost(state: State, id: string, param: number): boolean {
  const t = state.fx.touch[id];
  if (!t) return false;
  if (t.synced && Math.abs(param - t.val) < 1e-6) return false;
  return Math.abs(param - t.pos) > NEAR;
}

/**
 * The pointer moved control `id` to `to` (0..1) while its parameter is at
 * `param`. Calls `apply` with the new value, or not at all while Pickup has
 * not reached the parameter. `apply` returns the value as stored (choices snap).
 */
export function takeover(state: State, id: string, param: number, to: number, apply: (v: number) => number): boolean {
  const mode = takeoverMode(state, id);
  const t = state.fx.touch[id];
  let v: number | null = to;
  if (t && mode !== "instant" && lost(state, id, param)) {
    if (mode === "pickup") {
      const lo = Math.min(t.pos, to) - NEAR;
      const hi = Math.max(t.pos, to) + NEAR;
      v = param >= lo && param <= hi ? to : null;
    } else if (to > t.pos) v = param + ((to - t.pos) * (1 - param)) / Math.max(1e-6, 1 - t.pos);
    else if (to < t.pos) v = param - ((t.pos - to) * param) / Math.max(1e-6, t.pos);
    else v = param;
  }
  if (v === null) {
    if (t) t.pos = to;
    return false;
  }
  const stored = apply(Math.min(1, Math.max(0, v)));
  state.fx.touch[id] = { pos: to, val: stored, synced: Math.abs(v - to) <= NEAR };
  return true;
}

/** "◀"/"▶" (▼/▲ for the fader) toward the parameter while the control has not picked it up; "" otherwise. */
export function takeoverArrow(state: State, id: string, param: number): string {
  if (!lost(state, id, param)) return "";
  const up = param > state.fx.touch[id].pos;
  return id === "fader" ? (up ? "▲" : "▼") : up ? "▶" : "◀";
}
