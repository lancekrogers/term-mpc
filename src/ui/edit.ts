import { defaultPad, AUTO_PARAMS, libraryId, BAR_STEPS, readProject, saveProject, setBars, stepBars, type Pad } from "../model.ts";
import { type Sample } from "../wav.ts";
import { SMOKE, STATE_PATH, link } from "./ctx.ts";
import { BANK_NAMES, COLS, KEY_VELOCITY, ROWS, SEQS, type State, addEvent, clamp, clampI, curSequence, globalPad, padAt, padName, patternLen, removeEvents, sampleOf, stepOn } from "./state.ts";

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

/** Arrow keys over the pads: up is toward pads 13-16 (the top row). */
export function moveCursor(state: State, up: number, right: number): void {
  const r = (Math.floor(state.cursor / COLS) + up + ROWS) % ROWS;
  const c = ((state.cursor % COLS) + right + COLS) % COLS;
  state.cursor = r * COLS + c;
  const sample = sampleOf(state, state.cursor);
  state.status = `pad ${padName(state, state.cursor)}  ${sample?.name ?? ""}`;
}

export function switchSeq(state: State, seq: number): void {
  const next = clampI(seq, SEQS - 1);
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

export function clearPadPattern(state: State): void {
  pushUndo(state);
  const pad = globalPad(state, state.cursor);
  const seq = curSequence(state);
  seq.events = seq.events.filter((e) => e.pad !== pad);
  state.status = `SEQ ${state.curSeq + 1} pad ${padName(state, state.cursor)} cleared`;
}

export function clearSequence(state: State): void {
  pushUndo(state);
  curSequence(state).events = [];
  state.status = `SEQ ${state.curSeq + 1} cleared`;
}

export function resetPad(state: State): void {
  pushUndo(state);
  const pad = padAt(state, state.cursor);
  Object.assign(pad, { ...defaultPad(), sample: pad.sample, mute: pad.mute, noteOn: pad.noteOn, reverse: pad.reverse });
  state.status = `pad ${padName(state, state.cursor)} reset`;
}

export function toggleMute(state: State): void {
  const pad = padAt(state, state.cursor);
  pad.mute = !pad.mute;
  state.status = `pad ${padName(state, state.cursor)} ${pad.mute ? "muted" : "unmuted"}`;
}

/** NOTE ON: the pad sounds only while its key is held. */
export function toggleNoteOn(state: State): void {
  const pad = padAt(state, state.cursor);
  pad.noteOn = !pad.noteOn;
  const name = padName(state, state.cursor);
  state.status = pad.noteOn ? `pad ${name} note on — hold the key to sound` : `pad ${name} note on off (one-shot)`;
}

/** REVERSE: the pad plays its trimmed segment backwards. */
export function toggleReverse(state: State): void {
  const pad = padAt(state, state.cursor);
  pad.reverse = !pad.reverse;
  state.status = `pad ${padName(state, state.cursor)} reverse ${pad.reverse ? "on" : "off"}`;
}

/** 16 LEVELS: copy the selected pad across the grid with a ramp (K1 picks it). */
export function toggleSixteen(state: State): void {
  const six = state.project.sixteenLevels;
  if (six.on) {
    six.on = false;
    state.status = "16 LEVELS off — back to the kit";
    return;
  }
  six.on = true;
  six.pad = globalPad(state, state.cursor);
  state.status = `16 LEVELS: ${sampleOf(state, state.cursor)?.name ?? "sample"} across pads (K1 = type)`;
}

export function cyclePadSample(state: State): void {
  const lib = state.project.library;
  if (lib.length < 2) return;
  pushUndo(state);
  const pad = padAt(state, state.cursor);
  const at = lib.findIndex((e) => e.id === pad.sample);
  pad.sample = lib[(at + 1) % lib.length].id;
  state.status = `pad ${padName(state, state.cursor)} → ${sampleOf(state, state.cursor)?.name ?? pad.sample}`;
}

export function cyclePatternLen(state: State): void {
  const seq = curSequence(state);
  setLength(state, seq.bars >= BAR_STEPS[BAR_STEPS.length - 1] ? 1 : stepBars(seq.bars, 1));
}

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

export function cycleSwing(state: State): void {
  const p = state.project;
  p.rtSwing = p.rtSwing >= 70 ? 50 : p.rtSwing + 10;
  state.status = `swing ${p.rtSwing}%`;
}

export function setBpm(state: State, bpm: number): void {
  const p = state.project;
  p.bpm = clamp(Math.round(bpm), 40, 240);
  curSequence(state).bpm = p.bpm;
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
  setBpm(state, 60000 / avg);
  state.status = `tap tempo: ${state.project.bpm} BPM`;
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
  state.curSeq = clampI(state.curSeq, SEQS - 1);
  state.stepCursor = Math.min(state.stepCursor, patternLen(state) - 1);
  return true;
}
