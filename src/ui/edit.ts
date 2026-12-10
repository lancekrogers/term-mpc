import {
  AUTO_PARAMS,
  copyPad,
  copySequence,
  doubleSeq,
  doubleSpeed,
  eraseSequence,
  erasePad,
  halfSeq,
  halfSpeed,
  libraryId,
  readProject,
  saveProject,
  setBars,
  stepBars,
  type Pad,
  type Sequence,
} from "../model.ts";
import { type Sample } from "../wav.ts";
import { SMOKE, STATE_PATH, link } from "./ctx.ts";
import { editPad } from "./screens/sample-state.ts";
import {
  BANK_NAMES,
  KEY_VELOCITY,
  type State,
  addEvent,
  clamp,
  clampI,
  curSequence,
  dbFromMeter,
  dbMeter,
  dbText,
  globalPad,
  padAt,
  padName,
  patternLen,
  removeEvents,
  sampleOf,
  stepDb,
  stepOn,
} from "./state.ts";

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export function pushUndo(state: State): void {
  state.history.push(state.project);
}

export function doUndo(state: State): void {
  const prev = state.history.undo(state.project);
  if (!prev) {
    state.status = "nothing to undo";
    return;
  }
  state.project = prev;
  state.status = "undo";
}

export function doRedo(state: State): void {
  const next = state.history.redo(state.project);
  if (!next) {
    state.status = "nothing to redo";
    return;
  }
  state.project = next;
  state.status = "redo";
}

/** Records knob/fader moves on the selected pad as automation (the engine ignores them unless recording). */
export function automateChanges(state: State, pad: number, before: Pad): void {
  const now = state.project.pads[pad];
  if (!now || !state.seqRecord) return;
  for (const param of AUTO_PARAMS) {
    const field = param === "volume" ? "volumeDb" : param;
    const value = now[field] as number;
    if (value !== before[field] && Number.isFinite(value)) link.automate(pad, param, value);
  }
}

/** Steps the selected pad through the bank, in hardware order. */
export function moveCursor(state: State, dir: number): void {
  state.cursor = (state.cursor + dir + 16) % 16;
  const sample = sampleOf(state, state.cursor);
  state.status = `pad ${padName(state, state.cursor)}  ${sample?.name ?? ""}`;
}

export function switchSeq(state: State, seq: number): void {
  const next = clampI(seq, state.project.sequences.length - 1);
  if (state.playing && state.playChain) {
    state.status = "the song is playing — stop it to pick a sequence";
    return;
  }
  link.selectSequence(next);
  if (state.playing) {
    state.status = `SEQ ${next + 1} queued — plays after SEQ ${state.curSeq + 1}`;
    return;
  }
  state.curSeq = next;
  state.stepCursor = Math.min(state.stepCursor, patternLen(state) - 1);
  state.status = `SEQ ${state.curSeq + 1}`;
}

/** PAD BANK: next bank, or the previous one with SHIFT. */
export function switchBank(state: State, dir: number): void {
  state.bank = (state.bank + dir + BANK_NAMES.length) % BANK_NAMES.length;
  state.status = `pad bank ${BANK_NAMES[state.bank]}`;
}

export function jumpBank(state: State, bank: number): void {
  state.bank = clampI(bank, BANK_NAMES.length - 1);
  state.status = `pad bank ${BANK_NAMES[state.bank]}`;
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

/** Brings the engine up to date with the project after an edit. */
export function syncEngine(state: State): void {
  link.sync(state.project);
}

/** Puts a file on a pad, adding it to the project library if it is new. */
export function assignFile(state: State, pad: number, path: string, display?: Sample): void {
  const lib = state.project.library;
  let entry = lib.find((e) => e.path === path);
  if (!entry) {
    entry = { id: libraryId(path, new Set(lib.map((e) => e.id))), path };
    lib.push(entry);
  } else {
    link.forget(entry.id);
  }
  if (display) link.display.set(entry.id, display);
  state.project.pads[pad].sample = entry.id;
}

export function toggleStep(state: State): void {
  pushUndo(state);
  const pad = globalPad(state, state.cursor);
  const next = !stepOn(state, state.curSeq, pad, state.stepCursor);
  if (next) addEvent(state, pad, state.stepCursor, KEY_VELOCITY);
  else removeEvents(state, pad, state.stepCursor);
  state.status = `SEQ ${state.curSeq + 1} pad ${padName(state, state.cursor)} step ${state.stepCursor + 1}: ${next ? "on" : "off"}`;
}

export function moveStep(state: State, delta: number): void {
  const len = patternLen(state);
  state.stepCursor = (state.stepCursor + delta + len) % len;
  state.status = `step ${state.stepCursor + 1}/${len}`;
}

export function toggleMute(state: State, local = state.cursor): void {
  const pad = padAt(state, local);
  pad.mute = !pad.mute;
  state.status = `pad ${padName(state, local)} ${pad.mute ? "muted" : "unmuted"}`;
}

export function unmuteAll(state: State): void {
  for (const pad of state.project.pads) pad.mute = false;
  state.status = "all pads unmuted";
}

/** NOTE ON: the pad sounds only while its key is held. */
export function toggleNoteOn(state: State): void {
  const pad = editPad(state);
  pad.noteOn = !pad.noteOn;
  const name = padName(state, state.cursor);
  state.status = pad.noteOn ? `pad ${name} note on — hold the key to sound` : `pad ${name} note on off (one-shot)`;
}

/** REVERSE: the pad plays its trimmed segment backwards. */
export function toggleReverse(state: State): void {
  const pad = editPad(state);
  pad.reverse = !pad.reverse;
  state.status = `pad ${padName(state, state.cursor)} reverse ${pad.reverse ? "on" : "off"}`;
}

export function toggleLoop(state: State): void {
  const pad = editPad(state);
  pad.loop = !pad.loop;
  state.status = `pad ${padName(state, state.cursor)} loop ${pad.loop ? "on — tap again to stop it" : "off"}`;
}

export function toggleLoopLock(state: State): void {
  const pad = padAt(state, state.cursor);
  pad.loopLock = !pad.loopLock;
  state.status = `pad ${padName(state, state.cursor)} loop lock ${pad.loopLock ? "on" : "off"}`;
}

/** 16 LEVELS: copy the selected pad across the grid with a ramp (SHIFT picks the type). */
export function toggleSixteen(state: State): void {
  const six = state.project.sixteenLevels;
  if (six.on) {
    six.on = false;
    state.status = "16 LEVELS off — back to the kit";
    return;
  }
  six.on = true;
  six.pad = globalPad(state, state.cursor);
  state.status = `16 LEVELS ${six.type}: ${sampleOf(state, state.cursor)?.name ?? "sample"} across pads`;
}

const SIXTEEN_TYPES = ["velocity", "filter", "tune"] as const;
export function cycleSixteenType(state: State, dir = 1): void {
  const six = state.project.sixteenLevels;
  const at = SIXTEEN_TYPES.indexOf(six.type);
  six.type = SIXTEEN_TYPES[(at + dir + SIXTEEN_TYPES.length) % SIXTEEN_TYPES.length];
  state.status = `16 levels type: ${six.type}`;
}

export function toggleFullLevel(state: State): void {
  const p = state.project;
  p.fullLevel = !p.fullLevel;
  state.status = `full level ${p.fullLevel ? "on — every hit at 127" : "off"}`;
}

export function toggleCountIn(state: State): void {
  const p = state.project;
  p.countIn = !p.countIn;
  state.status = `count-in ${p.countIn ? "on (one bar)" : "off"}`;
}

export function toggleRecQuantize(state: State): void {
  const p = state.project;
  p.recQuantize = !p.recQuantize;
  state.status = `rec quantize ${p.recQuantize ? `on (${p.q})` : "off"}`;
}

export function cycleMetronome(state: State): void {
  const p = state.project;
  p.metronome = p.metronome === "off" ? "on" : p.metronome === "on" ? "record" : "off";
  state.status = `metronome ${p.metronome}`;
}

/** SHIFT+PAD 2/3/6/7: half/double the current sequence's length or speed. */
export function transformSeq(state: State, name: string, edit: (seq: Sequence, timeSig: [number, number]) => Sequence): void {
  const seq = curSequence(state);
  const next = edit(seq, state.project.timeSig);
  if (next === seq) {
    state.status = `${name}: SEQ ${state.curSeq + 1} can't change`;
    return;
  }
  pushUndo(state);
  state.project.sequences[state.curSeq] = next;
  state.stepCursor = Math.min(state.stepCursor, patternLen(state) - 1);
  state.status = `${name}: SEQ ${state.curSeq + 1} is ${next.bars} bar${next.bars === 1 ? "" : "s"}`;
}
export const SEQ_EDITS = { halfSeq, doubleSeq, halfSpeed, doubleSpeed };

export function setLength(state: State, bars: number): void {
  const seq = curSequence(state);
  const next = setBars(seq, bars);
  if (next === seq) {
    state.status = `SEQ ${state.curSeq + 1} is ${seq.bars} bars (from a song) — its length is fixed`;
    return;
  }
  state.project.sequences[state.curSeq] = next;
  state.stepCursor = Math.min(state.stepCursor, patternLen(state) - 1);
  state.status = `length ${next.bars} bar${next.bars === 1 ? "" : "s"}`;
}
export { stepBars };

/** Sets the tempo SEQ/GBL points at: the current sequence's own, or the project's. */
export function setBpm(state: State, bpm: number): number {
  const p = state.project;
  const v = clamp(Math.round(bpm * 10) / 10, 30, 300);
  if (p.bpmMode === "seq") curSequence(state).bpm = v;
  else p.bpm = v;
  return v;
}

export function tapTempo(state: State): void {
  const now = Date.now();
  state.taps = [...state.taps.filter((t) => now - t < 4000), now];
  if (state.taps.length < 2) {
    state.status = "tap tempo: keep tapping";
    return;
  }
  const gaps: number[] = [];
  for (let i = 1; i < state.taps.length; i++) gaps.push(state.taps[i] - state.taps[i - 1]);
  const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  if (avg < 1) {
    state.status = "tap tempo: too fast";
    return;
  }
  state.status = `tap tempo: ${setBpm(state, 60000 / avg).toFixed(1)} BPM`;
}

// ---------------------------------------------------------------------------
// ERASE and COPY
// ---------------------------------------------------------------------------

/**
 * ERASE + pad. Sequence Mode erases the sequence the pad stands for; while
 * playing, a held ERASE erases the pad's events as the playhead passes them
 * and an armed one erases all of them; otherwise the pad's sample goes.
 */
export function erasePadAction(state: State, local: number, held: boolean, heldKey: string | null): void {
  const pad = globalPad(state, local);
  if (state.mode === "seq" && !state.seqUi.sampleSeq && !state.seqRecord) {
    const seq = state.project.sequences[pad];
    if (!seq) return;
    pushUndo(state);
    state.project.sequences[pad] = eraseSequence(seq);
    state.status = `SEQ ${pad + 1} erased`;
    return;
  }
  if (state.playing || state.seqRecord) {
    if (state.playing && held && heldKey) {
      link.eraseHold(pad, true);
      state.erasing.add(pad);
      state.held.set(pad, heldKey);
      state.status = `erasing pad ${padName(state, local)} as the playhead passes`;
      return;
    }
    pushUndo(state);
    state.project.sequences[state.curSeq] = erasePad(curSequence(state), pad);
    state.status = `pad ${padName(state, local)} events erased from SEQ ${state.curSeq + 1}`;
    return;
  }
  const p = state.project.pads[pad];
  if (!p.sample) {
    state.status = `pad ${padName(state, local)} is already empty`;
    return;
  }
  pushUndo(state);
  p.sample = null;
  state.status = `pad ${padName(state, local)} sample erased`;
}

/** SHIFT+ERASE: the selected pad (or the current sequence in Sequence Mode) is the source. */
export function startCopy(state: State): void {
  const seq = state.mode === "seq" && !state.seqUi.sampleSeq;
  state.copy = { kind: seq ? "seq" : "pad", from: seq ? state.curSeq : globalPad(state, state.cursor), to: [] };
  state.status = `COPY ${seq ? `SEQ ${state.curSeq + 1}` : `pad ${padName(state, state.cursor)}`}: tap pads, then ERASE to copy (esc cancels)`;
}

export function toggleCopyTarget(state: State, local: number): void {
  const copy = state.copy;
  if (!copy) return;
  const target = globalPad(state, local);
  const at = copy.to.indexOf(target);
  if (at >= 0) copy.to.splice(at, 1);
  else copy.to.push(target);
  state.status = `COPY to ${copy.to.length} ${copy.kind === "seq" ? "sequence" : "pad"}${copy.to.length === 1 ? "" : "s"} — ERASE copies`;
}

export function finishCopy(state: State): void {
  const copy = state.copy;
  state.copy = null;
  if (!copy || copy.to.length === 0) {
    state.status = "copy cancelled";
    return;
  }
  pushUndo(state);
  state.project = copy.kind === "seq" ? copySequence(state.project, copy.from, copy.to) : copyPad(state.project, copy.from, copy.to);
  state.status = `copied to ${copy.to.length} ${copy.kind === "seq" ? "sequence" : "pad"}${copy.to.length === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------------------
// Fader and MAIN VOLUME
// ---------------------------------------------------------------------------

interface FaderParam {
  label: string;
  get: (s: State) => number;
  /** Sets from a 0..1 position. */
  set: (s: State, v: number) => void;
  step: (s: State, dir: number) => void;
  show: (s: State) => string;
}
const pad = (s: State) => padAt(s, s.cursor);
const ramp = (field: "ampAttack" | "ampDecay" | "cutoff", label: string): FaderParam => ({
  label,
  get: (s) => pad(s)[field] / 127,
  set: (s, v) => (pad(s)[field] = Math.round(clamp(v, 0, 1) * 127)),
  step: (s, d) => (pad(s)[field] = clamp(pad(s)[field] + d * 4, 0, 127)),
  show: (s) => String(pad(s)[field]),
});
const FADER: Record<State["project"]["fader"], FaderParam> = {
  padVolume: {
    label: "PAD VOL",
    get: (s) => dbMeter(pad(s).volumeDb),
    set: (s, v) => (pad(s).volumeDb = dbFromMeter(v)),
    step: (s, d) => (pad(s).volumeDb = stepDb(pad(s).volumeDb, d)),
    show: (s) => dbText(pad(s).volumeDb),
  },
  pan: {
    label: "PAN",
    get: (s) => (pad(s).pan + 50) / 100,
    set: (s, v) => (pad(s).pan = Math.round(clamp(v, 0, 1) * 100 - 50)),
    step: (s, d) => (pad(s).pan = clamp(pad(s).pan + d * 5, -50, 50)),
    show: (s) => String(pad(s).pan),
  },
  tune: {
    label: "TUNE",
    get: (s) => (pad(s).semi + 24) / 48,
    set: (s, v) => (pad(s).semi = Math.round(clamp(v, 0, 1) * 48 - 24)),
    step: (s, d) => (pad(s).semi = clamp(pad(s).semi + d, -24, 24)),
    show: (s) => `${pad(s).semi}st`,
  },
  ampAttack: ramp("ampAttack", "ATTACK"),
  ampDecay: ramp("ampDecay", "DECAY"),
  cutoff: ramp("cutoff", "CUTOFF"),
  kitVolume: {
    label: "KIT VOL",
    get: (s) => dbMeter(s.project.kitVolumeDb),
    set: (s, v) => (s.project.kitVolumeDb = dbFromMeter(v)),
    step: (s, d) => (s.project.kitVolumeDb = stepDb(s.project.kitVolumeDb, d)),
    show: (s) => dbText(s.project.kitVolumeDb),
  },
};

export function faderView(state: State): { label: string; value: number; display: string; on: boolean } {
  const f = FADER[state.project.fader];
  return { label: f.label, value: f.get(state), display: f.show(state), on: state.project.faderOn };
}

export function faderMove(state: State, dir: number, to?: number): void {
  if (!state.project.faderOn) {
    state.status = "the fader is off (SHIFT+PAD 9)";
    return;
  }
  const f = FADER[state.project.fader];
  if (to === undefined) f.step(state, dir);
  else f.set(state, to);
  state.status = `fader ${f.label} ${f.show(state)}`;
}

export function mainVolumeMove(state: State, dir: number, to?: number): void {
  const p = state.project;
  p.mainVolume = clamp(to ?? Math.round((p.mainVolume + dir * 0.05) * 100) / 100, 0, 1);
  state.status = `main volume ${Math.round(p.mainVolume * 100)}%`;
}

// ---------------------------------------------------------------------------
// Save / load
// ---------------------------------------------------------------------------

export function saveState(state: State): void {
  if (SMOKE) return;
  try {
    saveProject(STATE_PATH, state.project, {
      introSeen: state.introSeen,
      inputIndex: state.inputIndex,
      inputName: state.inputName,
    });
  } catch {
    /* ignore */
  }
}

/** Loads state.json (any version) into the state. Returns whether a file was read. */
export function loadState(state: State): boolean {
  const { project, extra, loaded } = readProject(STATE_PATH);
  if (!loaded) return false;
  state.project = project;
  link.reset();
  if (typeof extra.inputIndex === "number") state.inputIndex = extra.inputIndex;
  if (typeof extra.inputName === "string") state.inputName = extra.inputName;
  if (extra.introSeen === true) state.introSeen = true;
  state.curSeq = clampI(state.curSeq, state.project.sequences.length - 1);
  state.stepCursor = Math.min(state.stepCursor, patternLen(state) - 1);
  return true;
}
