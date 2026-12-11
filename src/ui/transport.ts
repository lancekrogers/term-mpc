import { type Frame } from "tui";
import { PADS_PER_BANK, type Division } from "../model.ts";
import { TICK_PATH, link } from "./ctx.ts";
import { pushUndo } from "./edit.ts";
import { DOUBLE_STOP_MS, KEY_VELOCITY, PADS, STEP_TICKS, type State, clampI, globalPad, padName, sampleOf } from "./state.ts";

// ---------------------------------------------------------------------------
// Playback / transport
// ---------------------------------------------------------------------------

/** Sends a hit to the engine and flashes the pad if it is in view. */
export function trigger(state: State, pad: number, vel: number, slice?: number): void {
  state.lastVel = vel;
  link.padDown(state.project, pad, vel, slice);
  const local = pad - state.bank * PADS_PER_BANK;
  if (local >= 0 && local < PADS) {
    state.flash[local].set(1);
    state.flash[local].to(0);
  }
}

const ARMED_STATUS = "● armed, not recording yet — space starts";
const COUNT_IN_STATUS = "count-in — recording starts on the next bar";

/** Why a pad hit is not being recorded right now (armed, or counting in), or null. */
function notRecordingYet(state: State): string | null {
  if (!state.seqRecord) return null;
  if (state.counting) return COUNT_IN_STATUS;
  return state.playing ? null : ARMED_STATUS;
}

/**
 * Plays a pad of the current bank. `heldKey` is the key (or "mouse") holding
 * it down, so Note On pads are released when it is let go.
 */
export function fire(state: State, local: number, select: boolean, heldKey: string | null = null, vel = KEY_VELOCITY): void {
  if (select) state.cursor = local;
  const sample = sampleOf(state, local);
  if (!sample) {
    state.status = `pad ${padName(state, local)} is empty — SAMPLE SELECT (;) loads a sound onto it`;
    return;
  }
  const pad = globalPad(state, local);
  trigger(state, pad, vel);
  if (heldKey) state.held.set(pad, heldKey);
  state.status = notRecordingYet(state) ?? `▸ pad ${padName(state, local)}  ${sample.name}`;
}

export function releaseHeld(state: State, pad: number): void {
  if (!state.held.delete(pad)) return;
  if (state.erasing.delete(pad)) {
    link.eraseHold(pad, false);
    return;
  }
  link.padUp(pad);
}

/** CHOP mode: pads trigger slices of the source sample. */
export function fireSlice(state: State, local: number, heldKey: string | null = null, vel = KEY_VELOCITY): void {
  const count = state.slices.length - 1;
  const source = state.chopSource;
  if (count < 1 || local >= count) {
    fire(state, local, true, heldKey, vel); // beyond the last slice: play the whole sample
    return;
  }
  state.cursor = local;
  const sample = sampleOf(state, source);
  if (!sample) return;
  state.flash[local].set(1);
  state.flash[local].to(0);
  const pad = globalPad(state, source);
  state.lastVel = vel;
  link.padDown(state.project, pad, vel, local);
  if (heldKey) state.held.set(pad, heldKey);
  state.status = notRecordingYet(state) ?? `▸ slice ${local + 1}/${count}  (${sample.name})`;
}

export function playClick(accent: boolean): void {
  link.preview("__metronome", TICK_PATH, accent ? 0 : -5);
}

export function syncTransport(state: State, frame: Frame): void {
  if (state.playing || state.seqRecord) frame.animate();
  const wasRecording = state.seqRecord;
  mirrorTransport(state);
  if (wasRecording && !state.seqRecord && state.take && state.take.endedAt === null) endTake(state, state.status);
  settleTake(state);
}

// ---------------------------------------------------------------------------
// The status line after a take: how many notes went into which sequence.
// ---------------------------------------------------------------------------

const TAKE_SETTLE_MS = 1000;

function eventCounts(state: State): number[] {
  return state.project.sequences.map((s) => s.events.length);
}

export function takeReport(state: State): string {
  const take = state.take;
  if (!take) return "";
  const now = eventCounts(state);
  const into = now.map((n, i) => [i, n - (take.before[i] ?? 0)]).filter(([, d]) => d > 0);
  const added = into.reduce((sum, [, d]) => sum + d, 0);
  if (added === 0) return "nothing recorded — tap pads while ● REC shows";
  const seqs = into.map(([i]) => i);
  const where = seqs.length === 1 ? `SEQ ${seqs[0] + 1} (${now[seqs[0]]} in it)` : `SEQ ${seqs.map((i) => i + 1).join(", ")}`;
  return `${added} note${added === 1 ? "" : "s"} recorded into ${where}${take.again ? " · re-arm SEQ REC" : ""}`;
}

/** The take is over: the status gets its count now, and again as late notes arrive. */
function endTake(state: State, lead: string, again = false): void {
  const take = state.take;
  if (!take) return;
  take.again = again;
  take.endedAt = state.clock();
  take.lead = lead;
  take.shown = `${lead} · ${takeReport(state)}`;
  state.status = take.shown;
}

/** Notes reach the project from the engine a moment after the key: keep the count current until they settle. */
function settleTake(state: State): void {
  const take = state.take;
  if (!take || take.endedAt === null) return;
  if (state.status !== take.shown || state.clock() - take.endedAt > TAKE_SETTLE_MS) {
    state.take = null;
    return;
  }
  const shown = `${take.lead} · ${takeReport(state)}`;
  if (shown !== take.shown) state.status = take.shown = shown;
}

/** Mirrors the engine's transport into the screen state whenever a new status arrives. */
export function mirrorTransport(state: State): void {
  const st = link.status;
  // A status that predates the last transport command would undo what the key just did.
  if (!st || st.frame === state.statusFrame || !link.transportSettled) return;
  state.statusFrame = st.frame;
  const wasCounting = state.counting;
  state.playing = st.playing;
  state.seqRecord = st.recording || st.armed || st.countIn;
  state.counting = st.countIn;
  if (wasCounting && !st.countIn && st.recording && state.status === COUNT_IN_STATUS) state.status = "● recording";
  state.step = st.playing ? Math.floor(st.tick / STEP_TICKS) : -1;
  state.playChain = st.playing && st.songPos >= 0;
  if (st.playing) {
    state.songPos = Math.max(0, st.songPos);
    state.curSeq = st.sequence;
  }
}

/** PLAY from the start; CONTINUE from the playhead; in SONG, the song from the top or the highlighted entry. */
export function play(state: State, cont: boolean): void {
  if (state.playing) {
    state.status = "playing — STOP (.) stops";
    return;
  }
  if (state.mode === "song") {
    const song = state.project.song;
    if (song.length === 0) {
      state.status = "song is empty — B3 inserts a sequence";
      return;
    }
    state.songPos = cont ? clampI(state.songCursor, song.length - 1) : 0;
    state.curSeq = song[state.songPos];
    state.playChain = true;
    link.playSong(state.songPos);
  } else {
    state.playChain = false;
    link.play(cont);
  }
  state.playing = true;
  state.counting = state.seqRecord && state.project.countIn;
  state.status = state.counting ? COUNT_IN_STATUS : state.playChain ? "▶ song" : `▶ SEQ ${state.curSeq + 1}${cont ? " (continue)" : ""}`;
}

/** The space bar: PLAY, or STOP while playing. */
export function playStop(state: State): void {
  if (state.playing) stopTransport(state);
  else play(state, false);
}

/** STOP; pressed twice quickly it also stops all audio. */
export function stopTransport(state: State): void {
  const now = Date.now();
  const double = !state.playing && now - state.lastStop < DOUBLE_STOP_MS;
  const recording = state.seqRecord;
  state.lastStop = now;
  link.stop(double);
  state.playing = false;
  state.seqRecord = false;
  state.counting = false;
  state.step = -1;
  state.status = double ? "■ stop — all audio off" : "■ stop";
  if (recording) endTake(state, state.status, !double);
}

/** SEQ RECORD arms (PLAY then records) or punches in/out while playing. */
export function toggleSeqRecord(state: State): void {
  if (state.seqRecord) {
    link.record(false);
    state.seqRecord = false;
    state.counting = false;
    state.status = state.playing ? "record off — still playing" : "record disarmed";
    if (state.playing) endTake(state, state.status);
    else state.take = null;
    return;
  }
  pushUndo(state); // one snapshot covers the whole take
  state.take = { before: eventCounts(state), endedAt: null, lead: "", shown: "", again: false };
  link.record(true);
  state.seqRecord = true;
  state.status = state.playing ? "● recording" : ARMED_STATUS;
}

/** SHIFT+SEQ RECORD: the pad hits of the last loop become events. */
export function seqRecall(state: State): void {
  pushUndo(state);
  link.recall();
  state.status = "recall: last loop's hits added";
}

const STRAIGHT: Division[] = ["1/4", "1/8", "1/16", "1/32"];

/** The divisions B1-B3 offer while NOTE REPEAT is on: three straight ones, or their triplets. */
export function repeatDivisions(state: State, triplet: boolean): Division[] {
  const window = STRAIGHT.slice(state.nrWindow, state.nrWindow + 3);
  return triplet ? window.map((d) => `${d}T` as Division) : window;
}

export function setNoteRepeat(state: State, on: boolean): void {
  state.noteRepeat = on;
  link.noteRepeat(on, state.nrDivision);
  state.status = `note repeat ${on ? `on (${state.nrDivision}) — hold a pad · B1-B3 division` : "off"}`;
}

export function setRepeatDivision(state: State, division: Division): void {
  state.nrDivision = division;
  if (state.noteRepeat) link.noteRepeat(true, division);
  state.status = `note repeat ${division}`;
}

/** -/+ while NOTE REPEAT is on: slides the B1-B3 window between 1/4..1/16 and 1/8..1/32. */
export function shiftRepeatWindow(state: State, dir: number): void {
  state.nrWindow = clampI(state.nrWindow + dir, STRAIGHT.length - 3);
  state.status = `B1-B3: ${repeatDivisions(state, false).join(" ")}`;
}

/** The L/R meters follow the engine's status; redraws while there is signal. */
export function watchMeters(state: State, redraw: () => void): void {
  link.host?.onStatus((st) => {
    const was = state.meters.l + state.meters.r + state.meters.input;
    state.meters = { l: st.peakL, r: st.peakR, input: st.inputPeak };
    if (was > 0.0005 || st.peakL + st.peakR + st.inputPeak > 0.0005) redraw();
  });
}
