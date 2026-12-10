// Sequence, song and project edits (pure: they return new objects and leave
// their inputs alone), plus the undo/redo history. Shared by the UI and tests.
import {
  defaultSequence,
  divisionTicks,
  MAX_SEQUENCE_BARS,
  PAD_COUNT,
  SEQUENCE_COUNT,
  ticksPerBar,
  type AutoParam,
  type Division,
  type NoteEvent,
  type Pad,
  type Project,
  type Sequence,
} from "./model.ts";

/** Bars a sequence can be set to by hand; Song export may make longer ones. */
export const MAX_BARS = 128;
/** K1 steps through these; SHIFT+K1 reaches any length in between. */
export const BAR_STEPS = [1, 2, 4, 8, 16, 32, 64, 128];

type TimeSig = [number, number];
const byTick = (a: { tick: number }, b: { tick: number }) => a.tick - b.tick;
const mod = (v: number, n: number) => ((v % n) + n) % n;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function withEvents(seq: Sequence, events: NoteEvent[], automation = seq.automation, bars = seq.bars): Sequence {
  return { bars, bpm: seq.bpm, events: events.sort(byTick), automation: automation.slice().sort(byTick) };
}

export function sequenceLength(seq: Sequence, timeSig: TimeSig): number {
  return seq.bars * ticksPerBar(timeSig);
}

export function isEmptySequence(seq: Sequence): boolean {
  return seq.events.length === 0 && seq.automation.length === 0;
}

/** K1 length: 1-128 bars. Events past the new end are kept (they just do not play). Longer song-made sequences are not editable. */
export function setBars(seq: Sequence, bars: number): Sequence {
  if (seq.bars > MAX_BARS) return seq;
  return { ...seq, bars: clamp(Math.round(bars), 1, MAX_BARS) };
}

/** The next K1 step up or down (1, 2, 4, … 128). */
export function stepBars(bars: number, dir: number): number {
  if (dir > 0) return BAR_STEPS.find((b) => b > bars) ?? MAX_BARS;
  return [...BAR_STEPS].reverse().find((b) => b < bars) ?? 1;
}

/** SHIFT+PAD 2 Half Seq: the length is cut in half and what was past the new end goes. */
export function halfSeq(seq: Sequence, timeSig: TimeSig): Sequence {
  if (seq.bars <= 1) return seq;
  const bars = Math.max(1, Math.floor(seq.bars / 2));
  const end = bars * ticksPerBar(timeSig);
  return withEvents(
    seq,
    seq.events.filter((e) => e.tick < end).map((e) => ({ ...e })),
    seq.automation.filter((a) => a.tick < end),
    bars,
  );
}

/** SHIFT+PAD 3 Double Seq: twice the length, the events repeated in the second half. */
export function doubleSeq(seq: Sequence, timeSig: TimeSig): Sequence {
  if (seq.bars * 2 > MAX_BARS) return seq;
  const len = sequenceLength(seq, timeSig);
  const events = seq.events.filter((e) => e.tick < len);
  const automation = seq.automation.filter((a) => a.tick < len);
  return withEvents(
    seq,
    [...events.map((e) => ({ ...e })), ...events.map((e) => ({ ...e, tick: e.tick + len }))],
    [...automation, ...automation.map((a) => ({ ...a, tick: a.tick + len }))],
    seq.bars * 2,
  );
}

/**
 * SHIFT+PAD 6 Half Speed: every tick and duration doubles, and so does the
 * length. Past 128 bars the result is like a song export (its length is fixed);
 * past the longest sequence nothing changes.
 */
export function halfSpeed(seq: Sequence, timeSig: TimeSig): Sequence {
  const bars = seq.bars * 2;
  if (bars > MAX_SEQUENCE_BARS) return seq;
  const max = Math.max(bars, MAX_BARS) * ticksPerBar(timeSig);
  return withEvents(
    seq,
    seq.events.filter((e) => e.tick * 2 < max).map((e) => ({ ...e, tick: e.tick * 2, dur: e.dur * 2 })),
    seq.automation.filter((a) => a.tick * 2 < max).map((a) => ({ ...a, tick: a.tick * 2 })),
    bars,
  );
}

/** SHIFT+PAD 7 Double Speed: every tick and duration halves, and so does the length (at least one bar). */
export function doubleSpeed(seq: Sequence, _timeSig: TimeSig): Sequence {
  return withEvents(
    seq,
    seq.events.map((e) => ({ ...e, tick: Math.round(e.tick / 2), dur: Math.max(1, Math.round(e.dur / 2)) })),
    seq.automation.map((a) => ({ ...a, tick: Math.round(a.tick / 2) })),
    Math.max(1, Math.floor(seq.bars / 2)),
  );
}

/**
 * Time Correct: the selected pads' events (null = all pads) snap to the
 * nearest Q, every second division moves by Swing (50-75 %), then all move by
 * Shift ticks. Results wrap inside the sequence; events past its end stay.
 */
export function timeCorrect(
  seq: Sequence,
  pads: Iterable<number> | null,
  q: Division,
  shift: number,
  swing: number,
  timeSig: TimeSig,
): Sequence {
  const only = pads === null ? null : new Set(pads);
  const len = sequenceLength(seq, timeSig);
  const grid = divisionTicks(q);
  const swingTicks = q.endsWith("T") ? 0 : Math.round(((clamp(swing, 50, 75) - 50) / 50) * grid);
  const events = seq.events.map((e) => {
    if (e.tick >= len || (only && !only.has(e.pad))) return { ...e };
    const k = Math.round(e.tick / grid);
    const tick = mod(k * grid + (k % 2 === 1 ? swingTicks : 0) + Math.round(shift), len);
    return { ...e, tick };
  });
  return withEvents(seq, events);
}

/** ERASE + pad: every event of the pad. */
export function erasePad(seq: Sequence, pad: number): Sequence {
  return withEvents(seq, seq.events.filter((e) => e.pad !== pad));
}

/** Events in [from, to), of one pad or of all. */
export function eraseRange(seq: Sequence, from: number, to: number, pad?: number): Sequence {
  return withEvents(seq, seq.events.filter((e) => e.tick < from || e.tick >= to || (pad !== undefined && e.pad !== pad)));
}

/** ERASE + sequence pad in Sequence Mode: events and automation go; length and tempo stay. */
export function eraseSequence(seq: Sequence): Sequence {
  return { ...seq, events: [], automation: [] };
}

/** ERASE + a knob/fader (after the B3 confirm): one parameter's automation on one pad. */
export function eraseAutomation(seq: Sequence, pad: number, param: AutoParam): Sequence {
  return { ...seq, automation: seq.automation.filter((a) => a.pad !== pad || a.param !== param) };
}

/** SHIFT+COPY in Sequence Mode: the sequence onto each target slot. */
export function copySequence(project: Project, from: number, to: number[]): Project {
  const src = project.sequences[from];
  if (!src) return project;
  const sequences = project.sequences.slice();
  for (const t of to) if (t !== from && t >= 0 && t < SEQUENCE_COUNT) sequences[t] = structuredClone(src);
  return { ...project, sequences };
}

/** SHIFT+COPY in Sample Mode: the pad (sample and every setting) onto each target pad. */
export function copyPad(project: Project, from: number, to: number[]): Project {
  const src = project.pads[from];
  if (!src) return project;
  const pads = project.pads.slice();
  for (const t of to) if (t !== from && t >= 0 && t < PAD_COUNT) pads[t] = structuredClone(src) as Pad;
  return { ...project, pads };
}

// ---- Step Edit ----

/** Steps of length Q in the sequence. */
export function stepCount(seq: Sequence, q: Division, timeSig: TimeSig): number {
  return Math.max(1, Math.ceil(sequenceLength(seq, timeSig) / divisionTicks(q)));
}

/** Indices (into `seq.events`) of the events on step `step` at Q, i.e. ticks in [step·Q, (step+1)·Q). */
export function eventsAtStep(seq: Sequence, step: number, q: Division): number[] {
  const grid = divisionTicks(q);
  const lo = step * grid;
  const out: number[] = [];
  seq.events.forEach((e, i) => {
    if (e.tick >= lo && e.tick < lo + grid) out.push(i);
  });
  return out;
}

/** Fader in Step Edit: moves one event by `delta` ticks (wrapping). Returns the event's new index. */
export function nudge(seq: Sequence, index: number, delta: number, timeSig: TimeSig): { seq: Sequence; index: number } {
  const target = seq.events[index];
  if (!target) return { seq, index };
  const moved = { ...target, tick: mod(target.tick + Math.round(delta), sequenceLength(seq, timeSig)) };
  const events = seq.events.map((e) => (e === target ? moved : { ...e }));
  const next = withEvents(seq, events);
  return { seq: next, index: next.events.indexOf(moved) };
}

/** K3 in Step Edit: velocity 1-127. */
export function setVelocity(seq: Sequence, index: number, vel: number): Sequence {
  if (!seq.events[index]) return seq;
  return { ...seq, events: seq.events.map((e, i) => (i === index ? { ...e, vel: clamp(Math.round(vel), 1, 127) } : e)) };
}

/** B3 in Step Edit: erase the selected event. */
export function removeEvent(seq: Sequence, index: number): Sequence {
  if (!seq.events[index]) return seq;
  return { ...seq, events: seq.events.filter((_, i) => i !== index) };
}

// ---- Song ----

/** B3 in Song Mode: the sequence goes after the highlighted entry (first if the song is empty). */
export function songInsert(song: number[], cursor: number, seq: number): { song: number[]; cursor: number } {
  const at = song.length === 0 ? 0 : clamp(cursor + 1, 0, song.length);
  const next = song.slice();
  next.splice(at, 0, seq);
  return { song: next, cursor: at };
}

/** B2 in Song Mode: removes the highlighted entry. */
export function songRemove(song: number[], cursor: number): { song: number[]; cursor: number } {
  if (song.length === 0) return { song, cursor: 0 };
  const next = song.slice();
  next.splice(clamp(cursor, 0, song.length - 1), 1);
  return { song: next, cursor: clamp(cursor, 0, Math.max(0, next.length - 1)) };
}

/** First sequence slot with no events or automation, or -1. */
export function nextFreeSequence(project: Project, after = -1, skip: readonly number[] = []): number {
  for (let i = 0; i < project.sequences.length; i++) {
    if (i !== after && !skip.includes(i) && isEmptySequence(project.sequences[i])) return i;
  }
  return -1;
}

/**
 * Song export to a sequence: the song's sequences one after another in the
 * next free slot, at the first entry's tempo. Over 128 bars it cannot have its
 * length edited. Null when the song is empty or there is no free slot.
 */
export function songToSequence(project: Project): { project: Project; index: number } | null {
  if (project.song.length === 0) return null;
  const index = nextFreeSequence(project, -1, project.song);
  if (index < 0) return null;
  const tpb = ticksPerBar(project.timeSig);
  const out: Sequence = { ...defaultSequence(project.sequences[project.song[0]]?.bpm ?? project.bpm), bars: 0 };
  for (const s of project.song) {
    const seq = project.sequences[s];
    if (!seq) continue;
    const offset = out.bars * tpb;
    const len = seq.bars * tpb;
    for (const e of seq.events) if (e.tick < len) out.events.push({ ...e, tick: e.tick + offset });
    for (const a of seq.automation) if (a.tick < len) out.automation.push({ ...a, tick: a.tick + offset });
    out.bars += seq.bars;
  }
  out.bars = clamp(out.bars, 1, MAX_SEQUENCE_BARS);
  out.events.sort(byTick);
  out.automation.sort(byTick);
  const sequences = project.sequences.slice();
  sequences[index] = out;
  return { project: { ...project, sequences }, index };
}

// ---- Undo / redo ----

/**
 * Whole-project snapshots. Slice edits are not undoable (guide): a restored
 * snapshot keeps the current chop settings of every pad. Recording takes one
 * snapshot when it is armed, so one undo removes everything recorded since.
 */
export class History {
  private undoStack: Project[] = [];
  private redoStack: Project[] = [];
  private readonly limit: number;

  constructor(limit = 64) {
    this.limit = limit;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Call before an undoable edit, with the project as it is before the edit. */
  push(project: Project): void {
    this.undoStack.push(structuredClone(project));
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }

  /** The project to show after undo, or null when there is nothing to undo. */
  undo(current: Project): Project | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push(structuredClone(current));
    return keepChops(prev, current);
  }

  redo(current: Project): Project | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(structuredClone(current));
    return keepChops(next, current);
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}

function keepChops(restored: Project, current: Project): Project {
  restored.pads.forEach((pad, i) => {
    const now = current.pads[i];
    if (now) pad.chop = structuredClone(now.chop);
  });
  return restored;
}
