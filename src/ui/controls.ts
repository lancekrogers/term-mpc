// From a control id to what it does: SHIFT and the other held buttons are
// resolved here, so keys, clicks and the wheel all behave the same.
import { ACTIONS, minusPlus, type ActionCtx } from "./actions.ts";
import { BY_ID, type ActionName, type Binding } from "./bindings.ts";
import { erasePadAction, faderMove, finishCopy, jumpBank, mainVolumeMove, toggleCopyTarget, toggleMute } from "./edit.ts";
import { armed, consume, isRepeat, pressMod } from "./modifiers.ts";
import { removeSlice } from "./screens/chop.ts";
import { currentScreen } from "./screens/index.ts";
import { askEraseAutomation, confirmButtons, faderParam, knobParam, nudgeTempo } from "./screens/seqtools.ts";
import { askErasePadEvents } from "./screens/stepedit.ts";
import { knobFxKnob } from "./screens/knobfx.ts";
import type { ButtonDef, KnobDef } from "./screens/types.ts";
import { KEY_VELOCITY, type State, padName, sampleOf } from "./state.ts";
import { fire, repeatDivisions, setRepeatDivision } from "./transport.ts";
import { takeover } from "./takeover.ts";
import { faderView } from "./edit.ts";
import { explainControl, toggleExplain } from "./explain.ts";
import { does, padRole } from "./live.ts";

export interface PressOpts {
  /** The key's own SHIFT variant was used (e.g. "Z"). */
  shift?: boolean;
  /** Key base (or "mouse") holding the control down. */
  by?: string | null;
  vel?: number;
}

function run(state: State, b: Binding, action: ActionName, ctx: ActionCtx): void {
  state.lastControl = { id: b.id, action, shifted: ctx.shift };
  ACTIONS[action](state, ctx);
}

function takeShift(state: State, explicit: boolean): boolean {
  const on = armed(state, "shift");
  if (on) consume(state, "shift");
  return explicit || on;
}

export function pressControl(state: State, id: string, o: PressOpts = {}): void {
  const b = BY_ID.get(id);
  if (!b) return;
  if (state.explain.on && b.id !== "explain" && b.id !== "quit") {
    if (b.id === "back") toggleExplain(state, false);
    else explainControl(state, b.id, "press");
    return;
  }
  const by = o.by ?? null;
  if (b.modifier === "shift") {
    if (isRepeat(state, "shift", by)) return;
    pressMod(state, "shift", by);
    run(state, b, "shift", { arg: 0, dir: 0, shift: false, by });
    return;
  }
  const shift = takeShift(state, !!o.shift);
  if (b.group === "pad") {
    padPress(state, b, shift, by, o.vel ?? KEY_VELOCITY);
    return;
  }
  const useShift = shift && !!b.shiftAction;
  const ctx: ActionCtx = { arg: b.arg ?? 0, dir: 0, shift: useShift, by };
  if (b.id === "erase" && state.copy && !useShift) {
    state.lastControl = { id: b.id, action: "copy", shifted: false };
    finishCopy(state);
    return;
  }
  if (does(state, b.id, useShift, "press") === null) {
    state.status = `${useShift ? "SHIFT+" : ""}${b.label} does nothing on ${currentScreen(state).title}`;
    return;
  }
  if (b.modifier && !useShift) {
    if (isRepeat(state, b.modifier, by)) return;
    pressMod(state, b.modifier, by);
  }
  const action = useShift ? b.shiftAction : b.action;
  if (!action) return;
  state.lastControl = { id: b.id, action, shifted: useShift };
  switch (action) {
    case "button":
      pressButton(state, ctx.arg, useShift);
      return;
    case "push":
      if (state.copy) finishCopy(state);
      else {
        const push = currentScreen(state).push;
        if (push) push.press(state, useShift);
        else state.status = `the encoder does nothing on ${currentScreen(state).title}`;
      }
      return;
    case "minus":
    case "plus":
      minusPlus(state, action === "plus" ? 1 : -1, (dir) => nudgeKnob(state, dir));
      return;
  }
  run(state, b, action, ctx);
}

export interface TurnOpts {
  shift?: boolean;
  /** Absolute 0..1 position from a drag. */
  to?: number;
  /** The pointer is moving with the button down. */
  drag?: boolean;
}

export function turnControl(state: State, id: string, dir: number, o: TurnOpts = {}): void {
  const b = BY_ID.get(id);
  if (!b?.turnAction) return;
  if (state.explain.on) {
    explainControl(state, b.id, "turn");
    return;
  }
  const shift = takeShift(state, !!o.shift);
  if (does(state, b.id, shift, "turn") === null) {
    state.status = `${shift ? "SHIFT+" : ""}${b.label} does nothing on ${currentScreen(state).title}`;
    return;
  }
  state.lastControl = { id: b.id, action: b.turnAction, shifted: shift };
  switch (b.turnAction) {
    case "knob":
      turnKnob(state, b.arg ?? 0, dir, shift, o);
      return;
    case "fader": {
      if (armed(state, "erase")) {
        consume(state, "erase");
        askEraseAutomation(state, faderParam(state));
        return;
      }
      const own = currentScreen(state).fader;
      if (own) {
        if (o.to === undefined) own(state, dir, shift);
        else if (!o.drag) own(state, o.to >= 0.5 ? 1 : -1, shift);
        return;
      }
      if (o.to === undefined) faderMove(state, dir);
      else if (!takeover(state, "fader", faderView(state).value, o.to, (v) => (faderMove(state, dir, v), faderView(state).value)))
        state.status = `FADER: move it to ${Math.round(faderView(state).value * 100)}% to pick up ${faderView(state).label}`;
      return;
    }
    case "mainVolume":
      mainVolumeMove(state, dir, o.to);
      return;
    case "arrows": {
      const list = currentScreen(state).list?.(state);
      if (list && !state.noteRepeat) list.move(-dir);
      else minusPlus(state, dir, (d) => nudgeKnob(state, d));
      return;
    }
    case "encoder": {
      if (dir === 0) return;
      if (armed(state, "tapTempo")) {
        consume(state, "tapTempo");
        nudgeTempo(state, dir);
        return;
      }
      const enc = currentScreen(state).encoder;
      if (enc) enc.turn(state, dir, shift);
      else state.status = `the encoder does nothing on ${currentScreen(state).title}`;
      return;
    }
  }
}

/** The knob K1-K3 on this screen (SHIFT's, when there is one). */
export function knobFor(state: State, index: number, shift: boolean): KnobDef | null {
  const fx = knobFxKnob(state, index, shift);
  if (fx !== undefined) return fx;
  const screen = currentScreen(state);
  if (shift) {
    const k = screen.shiftKnobs?.(state)[index];
    if (k) return k;
  }
  return screen.knobs?.(state)[index] ?? null;
}

export function buttonFor(state: State, index: number, shift: boolean): ButtonDef | null {
  if (state.seqUi.confirm) return confirmButtons(state)[index];
  if (state.noteRepeat) {
    const division = repeatDivisions(state, shift)[index];
    return { label: division, press: () => setRepeatDivision(state, division), active: state.nrDivision === division };
  }
  const screen = currentScreen(state);
  return (shift ? screen.shiftButtons?.(state) : screen.buttons?.(state))?.[index] ?? null;
}

function pressButton(state: State, index: number, shift: boolean): void {
  const def = buttonFor(state, index, shift);
  if (def) def.press();
  else state.status = `${shift ? "SHIFT+" : ""}B${index + 1} does nothing on ${currentScreen(state).title}`;
}

function turnKnob(state: State, index: number, dir: number, shift: boolean, o: TurnOpts): void {
  if (armed(state, "erase")) {
    consume(state, "erase");
    const k = knobFor(state, index, shift);
    askEraseAutomation(state, k ? knobParam(state, k.apply, dir) : null);
    return;
  }
  const knob = knobFor(state, index, shift);
  if (!knob) {
    state.status = `K${index + 1} does nothing on ${currentScreen(state).title}`;
    return;
  }
  state.knobSel = index;
  if (o.to === undefined) {
    knob.apply(dir);
    return;
  }
  const set = knob.set;
  if (set) {
    const id = `k${index + 1}`;
    if (!takeover(state, id, knob.meter, o.to, (v) => (set(v), knobFor(state, index, shift)?.meter ?? v))) {
      state.status = `K${index + 1} ${knob.label}: move to ${Math.round(knob.meter * 100)}% to pick it up`;
      return;
    }
  } else if (!o.drag) knob.apply(o.to >= knob.meter ? 1 : -1);
  const fresh = knobFor(state, index, shift);
  state.status = `K${index + 1} ${fresh?.label ?? knob.label} ${fresh?.display ?? ""}`;
}

/** The pad shows something other than its sample here (a sequence, an effect, a pick). */
function showsOther(state: State, local: number): boolean {
  if (state.mode === "seq") return false;
  const look = currentScreen(state).padLook?.(state, local);
  return !!look && !look.tags;
}

function nudgeKnob(state: State, dir: number): boolean {
  const knob = knobFor(state, state.knobSel, false);
  if (!knob) return false;
  knob.apply(dir);
  return true;
}

/**
 * A pad: SHIFT runs the printed function; COPY, ERASE, PAD BANK, SAMPLE and
 * MUTE take the press next; then the screen; else it plays.
 */
function padPress(state: State, b: Binding, shift: boolean, by: string | null, vel: number): void {
  const local = b.arg ?? 0;
  const mark = (action: string) => (state.lastControl = { id: b.id, action, shifted: false });
  if (shift && b.shiftAction) {
    run(state, b, b.shiftAction, { arg: local, dir: 0, shift: true, by });
    return;
  }
  if (state.copy) {
    mark("copy");
    toggleCopyTarget(state, local);
    return;
  }
  if (armed(state, "erase")) {
    mark("erase");
    const held = state.mods.erase.down !== null && state.releases;
    consume(state, "erase");
    if (state.mode === "chop") removeSlice(state, local);
    else if (state.mode === "stepedit") askErasePadEvents(state, local);
    else if (showsOther(state, local)) state.status = `ERASE + pad does nothing on ${currentScreen(state).title}`;
    else erasePadAction(state, local, held, by);
    return;
  }
  if (armed(state, "padBank") && local < 8) {
    mark("bankJump");
    consume(state, "padBank");
    jumpBank(state, local);
    return;
  }
  if (armed(state, "sample")) {
    mark("select");
    consume(state, "sample");
    state.cursor = local;
    state.status = `pad ${padName(state, local)} selected  ${sampleOf(state, local)?.name ?? ""}`;
    return;
  }
  if (armed(state, "mute")) {
    mark("mute");
    consume(state, "mute");
    toggleMute(state, local);
    return;
  }
  if (padRole(state, local) === null) {
    state.status = `pads do nothing on ${currentScreen(state).title}`;
    return;
  }
  if (state.noteRepeat) consume(state, "noteRepeat");
  mark("pad");
  if (currentScreen(state).pad?.(state, local, { vel, heldKey: by })) return;
  fire(state, local, true, by, vel);
}
