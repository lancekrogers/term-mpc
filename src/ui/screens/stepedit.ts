// Step Edit (SHIFT+SEQ): the encoder walks the sequence in steps of Q; the
// events on the step are listed, -/+ or a pad picks one, the fader nudges
// it, K3 sets its velocity and B3 erases it.
import { text, type Frame, type Rect } from "tui";
import { divisionTicks, erasePad, eventsAtStep, nudge, removeEvent, sequenceLength, setVelocity, stepCount } from "../../model.ts";
import { link } from "../ctx.ts";
import { pushUndo } from "../edit.ts";
import { C, type State, colorOf, curSequence, globalPad, padName } from "../state.ts";
import { boxFor } from "./sample.ts";
import {
  ask,
  confirmButtons,
  drawOverlays,
  flowChips,
  formatTick,
  lengthKnob,
  nudgeTempo,
  padLabel,
  qKnob,
  tempoEncoder,
  tempoText,
  timeSigKnob,
  toggleBpmFine,
  toggleBpmWindow,
} from "./seqtools.ts";
import type { KnobDef, Screen } from "./types.ts";

/** Ticks one fader detent moves the event (one with SHIFT). */
const NUDGE_TICKS = 10;

function grid(state: State): number {
  return divisionTicks(state.project.q);
}

/** The step under the cursor, kept inside the sequence. */
export function currentStep(state: State): number {
  const seq = curSequence(state);
  return Math.floor(state.seqUi.stepTick / grid(state)) % stepCount(seq, state.project.q, state.project.timeSig);
}

/** Indices of the events on the cursor's step. */
export function stepEvents(state: State): number[] {
  return eventsAtStep(curSequence(state), currentStep(state), state.project.q);
}

/** The selected event's index, or -1; falls back to the step's first event. */
export function selected(state: State): number {
  const list = stepEvents(state);
  const ui = state.seqUi;
  if (!list.includes(ui.sel)) ui.sel = list[0] ?? -1;
  return ui.sel;
}

function moveStep(state: State, dir: number): void {
  const seq = curSequence(state);
  const count = stepCount(seq, state.project.q, state.project.timeSig);
  const step = (currentStep(state) + dir + count) % count;
  state.seqUi.stepTick = step * grid(state);
  state.seqUi.sel = -1;
  const n = stepEvents(state).length;
  state.status = `step ${step + 1}/${count} · ${formatTick(state, state.seqUi.stepTick)} · ${n} event${n === 1 ? "" : "s"}`;
}

function pick(state: State, dir: number): void {
  const list = stepEvents(state);
  if (list.length === 0) {
    state.status = "no events on this step";
    return;
  }
  const at = list.indexOf(selected(state));
  state.seqUi.sel = list[(at + dir + list.length) % list.length];
  describe(state);
}

function describe(state: State): void {
  const e = curSequence(state).events[state.seqUi.sel];
  if (e) state.status = `${padLabel(e.pad)} vel ${e.vel} at ${formatTick(state, e.tick)}`;
}

/** The fader: the selected event moves earlier or later; the cursor follows it. */
export function nudgeSelected(state: State, dir: number, fine: boolean): void {
  const index = selected(state);
  if (index < 0) {
    state.status = "no event selected to nudge";
    return;
  }
  pushUndo(state);
  const r = nudge(curSequence(state), index, dir * (fine ? 1 : NUDGE_TICKS), state.project.timeSig);
  state.project.sequences[state.curSeq] = r.seq;
  const tick = r.seq.events[r.index].tick;
  state.seqUi.stepTick = Math.floor(tick / grid(state)) * grid(state);
  state.seqUi.sel = r.index;
  describe(state);
}

function velocityKnob(state: State, step: number): KnobDef {
  const e = curSequence(state).events[selected(state)];
  return {
    label: step === 1 ? "VELOCITY ±1" : "VELOCITY",
    display: e ? String(e.vel) : "—",
    meter: e ? e.vel / 127 : 0,
    apply: (d) => {
      const index = selected(state);
      if (index < 0) {
        state.status = "no event selected";
        return;
      }
      pushUndo(state);
      const seq = setVelocity(curSequence(state), index, curSequence(state).events[index].vel + d * step);
      state.project.sequences[state.curSeq] = seq;
      describe(state);
    },
  };
}

function eraseSelected(state: State): void {
  const index = selected(state);
  if (index < 0) {
    state.status = "no event selected to erase";
    return;
  }
  const e = curSequence(state).events[index];
  pushUndo(state);
  state.project.sequences[state.curSeq] = removeEvent(curSequence(state), index);
  state.seqUi.sel = -1;
  state.status = `erased ${padLabel(e.pad)} at ${formatTick(state, e.tick)}`;
}

/** ERASE + pad on Step Edit: every event of the pad, after B3 Do It. */
export function askErasePadEvents(state: State, local: number): void {
  const pad = globalPad(state, local);
  const index = state.curSeq;
  const count = curSequence(state).events.filter((e) => e.pad === pad).length;
  if (count === 0) {
    state.status = `pad ${padName(state, local)} has no events in SEQ ${index + 1}`;
    return;
  }
  ask(state, `ERASE ${count} event${count === 1 ? "" : "s"} of pad ${padName(state, local)}`, () => {
    pushUndo(state);
    state.project.sequences[index] = erasePad(state.project.sequences[index], pad);
    state.seqUi.sel = -1;
    state.status = `pad ${padName(state, local)} events erased from SEQ ${index + 1}`;
  });
}

/** Keeps the cursor on the same place when Q changes. */
function snapStep(state: State): void {
  state.seqUi.stepTick = Math.floor(state.seqUi.stepTick / grid(state)) * grid(state);
}

export const stepEditScreen: Screen = {
  id: "stepedit",
  title: "STEP EDIT",
  draw: (state, frame, rect) => drawStepEdit(state, frame, rect),
  knobs: (state) => [lengthKnob(state, false), qKnob(state, () => snapStep(state)), velocityKnob(state, 5)],
  shiftKnobs: (state) => [lengthKnob(state, true), timeSigKnob(state), velocityKnob(state, 1)],
  buttons: (state) =>
    state.seqUi.confirm
      ? confirmButtons(state)
      : [{ label: "BPM", press: () => toggleBpmWindow(state), active: state.seqUi.bpmWindow }, null, { label: "ERASE EVT", press: () => eraseSelected(state) }],
  encoder: { label: "step", turn: (state, dir) => (tempoEncoder(state) ? nudgeTempo(state, dir) : moveStep(state, dir)) },
  push: { label: "BPM whole/dec", press: (state) => (state.seqUi.bpmWindow ? toggleBpmFine(state) : pick(state, 1)) },
  minusPlus: { label: "event", press: (state, dir) => (state.seqUi.bpmWindow ? nudgeTempo(state, dir) : pick(state, dir)) },
  fader: (state, dir, shift) => nudgeSelected(state, dir, shift),
  faderRole: "nudge the event's timing",
  padRole: () => "pick that pad's event on this step (or play it)",
  pad: (state, local) => {
    const pad = globalPad(state, local);
    const seq = curSequence(state);
    const hit = stepEvents(state).find((i) => seq.events[i].pad === pad);
    if (hit === undefined) return false;
    state.seqUi.sel = hit;
    describe(state);
    return true;
  },
  enter: (state) => {
    snapStep(state);
    state.seqUi.sel = -1;
    state.status = `STEP EDIT SEQ ${state.curSeq + 1} · ←→ step · -/+ event · fader nudges · K3 velocity`;
  },
  leave: (state) => {
    state.seqUi.bpmWindow = false;
    state.seqUi.bpmFine = false;
    state.seqUi.confirm = null;
  },
};

export function drawStepEdit(state: State, frame: Frame, rect: Rect): void {
  const inside = boxFor(state, frame, rect, `STEP EDIT · SEQ ${state.curSeq + 1}`);
  if (inside.rows < 2 || inside.columns < 20) return;
  const p = state.project;
  const seq = curSequence(state);
  const count = stepCount(seq, p.q, p.timeSig);
  const step = currentStep(state);
  const bold = { fg: C.text, bold: true };
  const head = [`STEP ${step + 1}/${count}`, formatTick(state, step * grid(state)), `Q ${p.q}`, `LEN ${seq.bars}`, `♩${tempoText(state)}`];
  let y = inside.y + flowChips(frame, inside, inside.y, head.map((t) => ({ text: t, style: bold })), 2);
  if (inside.rows > 4) {
    drawStepStrip(state, frame, { x: inside.x, y, columns: inside.columns, rows: 1 }, step, count);
    y++;
  }
  const list = stepEvents(state);
  const sel = selected(state);
  if (list.length === 0) text(frame, inside.x, y, "no events on this step — ←→ moves", { fg: C.faint }, inside);
  const room = inside.y + inside.rows - y;
  const first = Math.max(0, Math.min(list.indexOf(sel) - room + 1, list.length - room));
  for (let row = 0; row < room && first + row < list.length; row++) {
    const index = list[first + row];
    const e = seq.events[index];
    const on = index === sel;
    const sample = link.sample(p, p.pads[e.pad]?.sample ?? null);
    const name = (sample?.name.replace(/\.[a-z0-9]+$/i, "") ?? "—").toUpperCase().slice(0, 8).padEnd(8);
    const wide = inside.columns >= 50;
    const line = `${on ? "▸" : " "} ${padLabel(e.pad)} ${wide ? name : name.slice(0, 5)} ${wide ? "vel " : "v"}${String(e.vel).padStart(3)} ${formatTick(state, e.tick)}${wide ? `  dur ${e.dur}` : ""}`;
    text(frame, inside.x, y + row, line, on ? { fg: "#000000", bg: colorOf(sample), bold: true } : { fg: C.text }, inside);
  }
  drawOverlays(state, frame, inside);
}

/** One cell per step (scaled down when there are more steps than columns); the cursor and steps with events marked. */
function drawStepStrip(state: State, frame: Frame, r: Rect, step: number, count: number): void {
  const seq = curSequence(state);
  const g = grid(state);
  const len = sequenceLength(seq, state.project.timeSig);
  const cols = Math.min(count, r.columns);
  const per = count / cols;
  const filled = new Set(seq.events.filter((e) => e.tick < len).map((e) => Math.floor(e.tick / g)));
  for (let c = 0; c < cols; c++) {
    const from = Math.floor(c * per);
    const to = Math.max(from + 1, Math.floor((c + 1) * per));
    let has = false;
    for (let s = from; s < to && !has; s++) has = filled.has(s);
    const cur = step >= from && step < to;
    text(frame, r.x + c, r.y, has ? "▪" : "·", cur ? { fg: "#000000", bg: C.accent, bold: true } : { fg: has ? C.text : C.faint }, r);
  }
}
