import { type Frame } from "tui";
import { PADS_PER_BANK } from "../model.ts";
import { TICK_PATH, link } from "./ctx.ts";
import { pushUndo } from "./edit.ts";
import { DOUBLE_STOP_MS, KEY_VELOCITY, PADS, STEP_TICKS, type State, clampI, globalPad, padName, patternLen, sampleOf } from "./state.ts";

// ---------------------------------------------------------------------------
// Playback / transport
// ---------------------------------------------------------------------------

/** Sends a hit to the engine and flashes the pad if it is in view. */
export function trigger(state: State, pad: number, vel: number, slice?: number): void {
  link.padDown(state.project, pad, vel, slice);
  const local = pad - state.bank * PADS_PER_BANK;
  if (local >= 0 && local < PADS) {
    state.flash[local].set(1);
    state.flash[local].to(0);
  }
}

/**
 * Plays a pad of the current bank. `heldKey` is the key (or "mouse") holding
 * it down, so Note On pads are released when it is let go.
 */
export function fire(state: State, local: number, select: boolean, heldKey: string | null = null, vel = KEY_VELOCITY): void {
  if (select) state.cursor = local;
  const sample = sampleOf(state, local);
  if (!sample) return;
  const pad = globalPad(state, local);
  trigger(state, pad, vel);
  if (heldKey) state.held.set(pad, heldKey);
  state.status = `▸ pad ${padName(state, local)}  ${sample.name}`;
}

export function releaseHeld(state: State, pad: number): void {
  if (!state.held.delete(pad)) return;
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
  link.padDown(state.project, pad, vel, local);
  if (heldKey) state.held.set(pad, heldKey);
  state.status = `▸ slice ${local + 1}/${count}  (${sample.name})`;
}

export function playClick(accent: boolean): void {
  link.preview("__metronome", TICK_PATH, accent ? 0 : -5);
}

export function syncTransport(state: State, frame: Frame): void {
  if (state.playing || state.seqRecord) frame.animate();
  mirrorTransport(state);
}

/** Mirrors the engine's transport into the screen state whenever a new status arrives. */
export function mirrorTransport(state: State): void {
  const st = link.status;
  // A status that predates the last transport command would undo what the key just did.
  if (!st || st.frame === state.statusFrame || !link.transportSettled) return;
  state.statusFrame = st.frame;
  state.playing = st.playing;
  state.seqRecord = st.recording || st.armed || st.countIn;
  state.step = st.playing ? Math.floor(st.tick / STEP_TICKS) : -1;
  state.playChain = st.playing && st.songPos >= 0;
  if (st.playing) {
    state.songPos = Math.max(0, st.songPos);
    if (state.curSeq !== st.sequence) {
      state.curSeq = st.sequence;
      state.stepCursor = Math.min(state.stepCursor, patternLen(state) - 1);
    }
  }
}

/** PLAY / STOP. With SHIFT: CONTINUE from the playhead, or the song from the highlighted entry. */
export function togglePlay(state: State): void {
  if (state.playing) {
    stopTransport(state);
    return;
  }
  const shifted = state.shift;
  state.shift = false;
  if (state.mode === "song") {
    const song = state.project.song;
    if (song.length === 0) {
      state.status = "song is empty — enter adds a sequence";
      return;
    }
    state.songPos = shifted ? clampI(state.songCursor, song.length - 1) : 0;
    state.curSeq = song[state.songPos];
    state.playChain = true;
    link.playSong(state.songPos);
  } else {
    state.playChain = false;
    link.play(shifted);
  }
  state.playing = true;
  state.status = state.playChain ? "▶ song" : `▶ SEQ ${state.curSeq + 1}${shifted ? " (continue)" : ""}`;
}

/** STOP; pressed twice quickly it also stops all audio. */
export function stopTransport(state: State): void {
  const now = Date.now();
  const double = !state.playing && now - state.lastStop < DOUBLE_STOP_MS;
  state.lastStop = now;
  link.stop(double);
  state.playing = false;
  state.seqRecord = false;
  state.step = -1;
  state.status = double ? "■ stop — all audio off" : "■ stop";
}

/** SEQ RECORD arms (PLAY then records) or punches in/out while playing; SHIFT recalls the last loop. */
export function toggleSeqRecord(state: State): void {
  if (state.shift) {
    state.shift = false;
    pushUndo(state);
    link.recall();
    state.status = "recall: last loop's hits added";
    return;
  }
  if (state.seqRecord) {
    link.record(false);
    state.seqRecord = false;
    state.status = state.playing ? "record off — still playing" : "record disarmed";
    return;
  }
  pushUndo(state); // one snapshot covers the whole take
  link.record(true);
  state.seqRecord = true;
  state.status = state.playing ? "● recording" : "● armed — space starts recording";
}

/** NOTE REPEAT: held pads repeat at 1/16 (the full division choice arrives with the new screens). */
export function toggleNoteRepeat(state: State): void {
  state.noteRepeat = !state.noteRepeat;
  link.noteRepeat(state.noteRepeat, "1/16");
  state.status = `note repeat ${state.noteRepeat ? "on (1/16) — hold a pad" : "off"}`;
}
