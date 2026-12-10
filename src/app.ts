// term-mpc: a terminal implementation of the Akai MPC Sample workflow.
//
// The interface mirrors the hardware (per the official MPC Sample User Guide):
//   F1 SAMPLE  - pads trigger, screen shows the pad's waveform, knobs trim it
//   F2 CHOP    - the selected pad's sample is sliced, the 16 pads become slices
//   F3 RECORD  - tap a pad to record audio into it from an input device
//   F4 SEQ     - 16 tracks x steps sequencer, sequences are the building blocks
//   F5 SONG    - a list of sequences; play the chain
//
// Pads are always visible and (except in RECORD mode) always playable. Pad 1
// is bottom-left, as on the hardware; there are 8 banks (A-H) of 16.
// Audio: the resident engine (src/engine) via link.ts; afplay only when no
// output sink can start.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import {
  center,
  createSpring,
  createTestApp,
  drawBox,
  drawMeter,
  matchesShortcut,
  paint,
  runApp,
  split,
  text,
  type Frame,
  type Key,
  type Rect,
  type Spring,
  type StyleInput,
} from "tui";
import { audioBackend, setAudioErrorHandler } from "./audio.ts";
import { drawDevice, type Control, type DeviceModel, type PadCell } from "./device.ts";
import { EngineLink } from "./link.ts";
import {
  cutoffHz,
  dbToGain,
  defaultPad,
  AUTO_PARAMS,
  libraryId,
  newProject,
  PADS_PER_BANK,
  BAR_STEPS,
  History,
  readProject,
  saveProject,
  setBars,
  songInsert as songInsertAt,
  songRemove as songRemoveAt,
  songToSequence,
  stepBars,
  ticksPerBar,
  type ChopType,
  type NoteEvent,
  type Pad,
  type Project,
} from "./model.ts";
import { listAudioDevices, startRecording, type AudioDevice, type Recording } from "./sampler.ts";
import { loadWav, type Sample } from "./wav.ts";

const SAMPLE_DIR = join(import.meta.dirname, "..", "samples");
const PROJECT_ROOT = join(import.meta.dirname, "..");
const RECORD_DIR = process.env.TERM_MPC_RECORD_DIR ?? join(PROJECT_ROOT, "recordings");
const STATE_PATH = process.env.TERM_MPC_STATE ?? join(PROJECT_ROOT, "state.json");
const SAMPLE_FILES = ["kick.wav", "snare.wav", "hihat.wav", "clap.wav"];
const TICK_PATH = join(SAMPLE_DIR, "tick.wav");
const SMOKE = process.env.TERM_MPC_SMOKE === "1";

const ROWS = 4;
const COLS = 4;
const PADS = ROWS * COLS;
const SEQS = 8;
/** A second STOP within this long stops all audio. */
const DOUBLE_STOP_MS = 400;
const STEP_TICKS = 240;
const REGION_COUNTS = [4, 8, 16];
const BANK_NAMES = "ABCDEFGH";
/** Index = pad number - 1: z x c v are pads 1-4 (bottom row), 1 2 3 4 pads 13-16. */
const PAD_KEYS = "zxcvasdfqwer1234";
const KEY_VELOCITY = 100;

const MODES = [
  { id: "sample", key: "f1", label: "SAMPLE" },
  { id: "chop", key: "f2", label: "CHOP" },
  { id: "record", key: "f3", label: "RECORD" },
  { id: "seq", key: "f4", label: "SEQ" },
  { id: "song", key: "f5", label: "SONG" },
] as const;
type Mode = (typeof MODES)[number]["id"];

const SAMPLE_COLORS: Record<string, number> = {
  "kick.wav": 9,
  "snare.wav": 11,
  "hihat.wav": 14,
  "clap.wav": 13,
  "tick.wav": 10,
};
const PALETTE = [9, 11, 14, 13, 10, 12, 6, 5];

const C = {
  bg: "default",
  panel: 0,
  line: 8,
  text: 7,
  muted: 8,
  faint: 8,
  accent: 11,
  play: 10,
  rec: 9,
  slice: 14,
  selected: 15,
} as const;

const link = new EngineLink({ root: PROJECT_ROOT, onChange: () => appRef?.redraw() });

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clampI = (v: number, hi: number) => Math.min(hi, Math.max(0, v));

interface HitRect extends Rect {
  pad?: number;
  mode?: Mode;
}

interface BrowseEntry {
  path: string;
  label: string;
  where: string;
}

interface State {
  mode: Mode;
  /** Selected pad in the current bank, 0 = pad 1 (bottom-left). In CHOP mode also the selected slice. */
  cursor: number;
  /** Current pad bank, 0..7 = A..H. */
  bank: number;
  project: Project;
  curSeq: number;
  stepCursor: number;
  // transport
  taps: number[];
  playing: boolean;
  playChain: boolean;
  /** Armed, counting in or recording. */
  seqRecord: boolean;
  /** 16th step under the playhead, -1 when stopped. */
  step: number;
  /** Engine frame of the last status mirrored into this state. */
  statusFrame: number;
  lastStop: number;
  noteRepeat: boolean;
  // chop
  chopSource: number;
  chopType: "regions" | "threshold";
  regions: number;
  threshold: number;
  /** Slice boundaries as fractions of the [start,end] window. */
  slices: number[];
  // record mode
  sampling: Recording | null;
  samplingStart: number;
  samplingTimer: ReturnType<typeof setTimeout> | null;
  recPad: number;
  inputIndex: number | null;
  inputName: string;
  devices: AudioDevice[];
  picking: boolean;
  pickMode: "record" | "choose";
  deviceCursor: number;
  loadingDevices: boolean;
  // song
  seqSel: number;
  songCursor: number;
  songPos: number;
  // ui
  knobPage: number;
  knobSel: number;
  help: boolean;
  status: string;
  history: History;
  flash: Spring[];
  padHits: HitRect[];
  modeHits: HitRect[];
  deviceHits: Control[];
  shift: boolean;
  muteMode: boolean;
  /** Slider control id being dragged with the mouse. */
  dragId: string | null;
  /** True while an input self-test is running. */
  testing: boolean;
  /** Pads held down by a key or the mouse (global index -> key), released on let-go. */
  held: Map<number, string>;
  // onboarding + diagnostics
  intro: boolean;
  introSeen: boolean;
  audioError: string | null;
  // sample browser
  browsing: boolean;
  browseFiles: BrowseEntry[];
  browseCursor: number;
}

/** The built-in kit for a first run: the four drums across bank A. */
function defaultProject(): Project {
  const p = newProject("Untitled");
  const taken = new Set<string>();
  for (const file of SAMPLE_FILES) p.library.push({ id: libraryId(file, taken), path: relative(PROJECT_ROOT, join(SAMPLE_DIR, file)) });
  for (let i = 0; i < PADS_PER_BANK; i++) p.pads[i].sample = p.library[i % p.library.length]?.id ?? null;
  return p;
}

function makeState(): State {
  return {
    mode: "sample",
    cursor: 0,
    bank: 0,
    project: defaultProject(),
    curSeq: 0,
    stepCursor: 0,
    taps: [],
    playing: false,
    playChain: false,
    seqRecord: false,
    step: -1,
    statusFrame: -1,
    lastStop: 0,
    noteRepeat: false,
    chopSource: 0,
    chopType: "regions",
    regions: 8,
    threshold: 0.4,
    slices: [0, 1],
    sampling: null,
    samplingStart: 0,
    samplingTimer: null,
    recPad: 0,
    inputIndex: envInputIndex(),
    inputName: "",
    devices: [],
    picking: false,
    pickMode: "choose",
    deviceCursor: 0,
    loadingDevices: false,
    seqSel: 0,
    songCursor: 0,
    songPos: 0,
    knobPage: 0,
    knobSel: 0,
    help: false,
    status: "F1-F5 switch modes · space play · ? help",
    history: new History(),
    flash: Array.from({ length: PADS }, () => createSpring(0, { stiffness: 320, damping: 26 })),
    padHits: [],
    modeHits: [],
    deviceHits: [],
    shift: false,
    muteMode: false,
    dragId: null,
    testing: false,
    held: new Map(),
    intro: false,
    introSeen: false,
    audioError: null,
    browsing: false,
    browseFiles: [],
    browseCursor: 0,
  };
}

function envInputIndex(): number | null {
  const spec = process.env.TERM_MPC_INPUT;
  if (!spec) return null;
  const match = /^:?(\d+)$/.exec(spec.trim());
  return match ? Number(match[1]) : null;
}

let appRef: { redraw: () => void; exit: (code?: number) => void } | null = null;
let backend = { afplay: true, ffmpeg: true };

/** Global pad index (0..127) of a pad in the current bank. */
function globalPad(state: State, local: number): number {
  return state.bank * PADS_PER_BANK + local;
}
function padAt(state: State, local: number): Pad {
  return state.project.pads[globalPad(state, local)];
}
/** "A1".."H16": bank letter and hardware pad number. */
function padName(state: State, local: number): string {
  return `${BANK_NAMES[state.bank]}${local + 1}`;
}
function sixteenOn(state: State): boolean {
  return state.project.sixteenLevels.on;
}

function sampleOf(state: State, local: number): Sample | undefined {
  // In 16 Levels every pad shows (and plays) the one source sample.
  const six = state.project.sixteenLevels;
  const pad = six.on ? state.project.pads[six.pad] : padAt(state, local);
  return link.sample(state.project, pad?.sample ?? null);
}

function colorOf(sample: Sample | undefined): number {
  if (!sample) return 8;
  if (SAMPLE_COLORS[sample.name]) return SAMPLE_COLORS[sample.name];
  let h = 0;
  for (let i = 0; i < sample.name.length; i++) h = (h * 31 + sample.name.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}
function dbText(db: number): string {
  return db === -Infinity ? "-INF" : `${db > 0 ? "+" : ""}${db.toFixed(1)}dB`;
}
/** 0..1 slider position for -INF, -74..+6 dB. */
function dbMeter(db: number): number {
  return db === -Infinity ? 0 : clamp((db + 74) / 80, 0, 1);
}
function dbFromMeter(v: number): number {
  return v <= 0.005 ? -Infinity : Math.round((-74 + v * 80) * 10) / 10;
}
function stepDb(db: number, dir: number): number {
  if (db === -Infinity) return dir > 0 ? -74 : -Infinity;
  const next = db + dir;
  return next < -74 ? -Infinity : Math.min(6, next);
}
function semiText(pad: Pad): string {
  return `${pad.semi > 0 ? "+" : ""}${pad.semi}st`;
}
function cutoffText(pad: Pad): string {
  return pad.filterType === "off" ? "open" : `${Math.round(cutoffHz(pad.cutoff))}`;
}

// ---------------------------------------------------------------------------
// Sequences: the engine's sequencer plays and records 960 PPQ events; these
// screens show them on a 16th-note grid.
// ---------------------------------------------------------------------------

function curSequence(state: State) {
  return state.project.sequences[state.curSeq];
}
/** Steps (16ths) in the current sequence. */
function patternLen(state: State): number {
  return Math.max(1, Math.floor((curSequence(state).bars * ticksPerBar(state.project.timeSig)) / STEP_TICKS));
}
function stepOn(state: State, seq: number, pad: number, step: number): boolean {
  const lo = step * STEP_TICKS;
  return state.project.sequences[seq].events.some((e) => e.pad === pad && e.tick >= lo && e.tick < lo + STEP_TICKS);
}
function addEvent(state: State, pad: number, step: number, vel: number): void {
  const seq = curSequence(state);
  const tick = step * STEP_TICKS;
  if (seq.events.some((e) => e.pad === pad && e.tick === tick)) return;
  const ev: NoteEvent = { tick, pad, vel, dur: STEP_TICKS };
  const at = seq.events.findIndex((e) => e.tick > tick);
  seq.events.splice(at < 0 ? seq.events.length : at, 0, ev);
}
function removeEvents(state: State, pad: number, step: number): void {
  const seq = curSequence(state);
  const lo = step * STEP_TICKS;
  seq.events = seq.events.filter((e) => !(e.pad === pad && e.tick >= lo && e.tick < lo + STEP_TICKS));
}
function padUsed(state: State, pad: number): boolean {
  const end = patternLen(state) * STEP_TICKS;
  return curSequence(state).events.some((e) => e.pad === pad && e.tick < end);
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

function pushUndo(state: State): void {
  state.history.push(state.project);
}

function doUndo(state: State): void {
  const prev = state.history.undo(state.project);
  if (!prev) {
    state.status = "nothing to undo";
    return;
  }
  state.project = prev;
  state.status = "undo";
}

function doRedo(state: State): void {
  const next = state.history.redo(state.project);
  if (!next) {
    state.status = "nothing to redo";
    return;
  }
  state.project = next;
  state.status = "redo";
}

// ---------------------------------------------------------------------------
// Playback / transport
// ---------------------------------------------------------------------------

/** Sends a hit to the engine and flashes the pad if it is in view. */
function trigger(state: State, pad: number, vel: number, slice?: number): void {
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
function fire(state: State, local: number, select: boolean, heldKey: string | null = null, vel = KEY_VELOCITY): void {
  if (select) state.cursor = local;
  const sample = sampleOf(state, local);
  if (!sample) return;
  const pad = globalPad(state, local);
  trigger(state, pad, vel);
  if (heldKey) state.held.set(pad, heldKey);
  state.status = `▸ pad ${padName(state, local)}  ${sample.name}`;
}

function releaseHeld(state: State, pad: number): void {
  if (!state.held.delete(pad)) return;
  link.padUp(pad);
}

/** CHOP mode: pads trigger slices of the source sample. */
function fireSlice(state: State, local: number, heldKey: string | null = null, vel = KEY_VELOCITY): void {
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

function playClick(accent: boolean): void {
  link.preview("__metronome", TICK_PATH, accent ? 0 : -5);
}

function syncTransport(state: State, frame: Frame): void {
  if (state.playing || state.seqRecord) frame.animate();
  mirrorTransport(state);
}

/** Mirrors the engine's transport into the screen state whenever a new status arrives. */
function mirrorTransport(state: State): void {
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
function togglePlay(state: State): void {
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
function stopTransport(state: State): void {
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
function toggleSeqRecord(state: State): void {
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
function toggleNoteRepeat(state: State): void {
  state.noteRepeat = !state.noteRepeat;
  link.noteRepeat(state.noteRepeat, "1/16");
  state.status = `note repeat ${state.noteRepeat ? "on (1/16) — hold a pad" : "off"}`;
}

/** Records knob/fader moves on the selected pad as automation (the engine ignores them unless recording). */
function automateChanges(state: State, pad: number, before: Pad): void {
  const now = state.project.pads[pad];
  if (!now || !state.seqRecord) return;
  for (const param of AUTO_PARAMS) {
    const field = param === "volume" ? "volumeDb" : param;
    const value = now[field] as number;
    if (value !== before[field] && Number.isFinite(value)) link.automate(pad, param, value);
  }
}

/** Arrow keys over the pads: up is toward pads 13-16 (the top row). */
function moveCursor(state: State, up: number, right: number): void {
  const r = (Math.floor(state.cursor / COLS) + up + ROWS) % ROWS;
  const c = ((state.cursor % COLS) + right + COLS) % COLS;
  state.cursor = r * COLS + c;
  const sample = sampleOf(state, state.cursor);
  state.status = `pad ${padName(state, state.cursor)}  ${sample?.name ?? ""}`;
}

function switchSeq(state: State, seq: number): void {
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
function switchBank(state: State, dir: number): void {
  state.bank = (state.bank + dir + BANK_NAMES.length) % BANK_NAMES.length;
  state.status = `pad bank ${BANK_NAMES[state.bank]}`;
}

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

function setMode(state: State, mode: Mode): void {
  if (state.mode === mode) return;
  state.project.sixteenLevels.on = false; // 16 Levels is a SAMPLE-mode pad behaviour
  if (state.mode === "record" && state.sampling) finishSample(state);
  state.mode = mode;
  state.knobPage = 0;
  state.knobSel = 0;
  if (mode === "chop") {
    state.chopSource = state.cursor;
    computeSlices(state);
    state.status = `chop: ${sampleOf(state, state.chopSource)?.name ?? "?"} → ${state.slices.length - 1} slices`;
  } else if (mode === "record") {
    state.status = "tap a pad to record into it";
  } else if (mode === "seq") {
    state.status = `SEQ ${state.curSeq + 1}`;
  } else if (mode === "song") {
    state.status = "arrows pick a sequence · enter adds it to the song";
  } else {
    state.status = "F2 chops this pad's sample · F3 records";
  }
}

// ---------------------------------------------------------------------------
// Chop
// ---------------------------------------------------------------------------

/** Mirrors the on-screen slices into the source pad so the engine plays them. */
function storeChop(state: State): void {
  const pad = padAt(state, state.chopSource);
  const type: ChopType = state.chopType === "threshold" ? "threshold" : (`regions${state.regions}` as ChopType);
  pad.chop = { on: true, type, threshold: Math.round(state.threshold * 100), points: state.slices.slice(0, -1) };
}

function computeSlices(state: State): void {
  computeSliceBounds(state);
  storeChop(state);
}

function computeSliceBounds(state: State): void {
  if (state.chopType === "regions") {
    state.slices = Array.from({ length: state.regions + 1 }, (_, i) => i / state.regions);
    return;
  }
  const sample = sampleOf(state, state.chopSource);
  if (!sample) {
    state.slices = [0, 1];
    return;
  }
  const src = padAt(state, state.chopSource);
  const base = src.start;
  const window = Math.max(0.05, src.end - base);
  const peaks = sample.peaks;
  const max = peaks.reduce((m, v) => (v > m ? v : m), 0) || 1;
  const thr = clamp(state.threshold, 0.05, 0.95);
  const cuts: number[] = [];
  for (let i = 1; i < peaks.length - 1; i++) {
    const abs = i / (peaks.length - 1);
    const f = (abs - base) / window;
    if (f <= 0.02 || f >= 0.98) continue;
    if (peaks[i] >= thr * max && peaks[i] >= peaks[i - 1] && peaks[i] >= peaks[i + 1]) {
      if (cuts.length === 0 || f - cuts[cuts.length - 1] > 0.03) cuts.push(f);
      if (cuts.length >= 15) break;
    }
  }
  state.slices = cuts.length > 0 ? [0, ...cuts, 1] : [0, 1];
  if (state.cursor > state.slices.length - 2) state.cursor = Math.max(0, state.slices.length - 2);
}

// ---------------------------------------------------------------------------
// Record (sample record mode)
// ---------------------------------------------------------------------------

function seqSeconds(state: State): number {
  return (patternLen(state) * 60) / state.project.bpm / 4;
}

function globalName(pad: number): string {
  return `${BANK_NAMES[Math.floor(pad / PADS_PER_BANK)]}${(pad % PADS_PER_BANK) + 1}`;
}

function openPicker(state: State, mode: "record" | "choose"): void {
  state.picking = true;
  state.pickMode = mode;
  const withSystem = (devices: AudioDevice[]): AudioDevice[] => [SYSTEM_ENTRY, ...devices];
  if (SMOKE) {
    state.devices = withSystem([
      { index: 0, name: "smoke device" },
      { index: 1, name: "BlackHole 16ch" },
    ]);
    state.deviceCursor = 0;
    state.loadingDevices = false;
    return;
  }
  state.devices = [];
  state.deviceCursor = 0;
  state.loadingDevices = true;
  listAudioDevices().then((devices) => {
    state.devices = withSystem(devices);
    state.loadingDevices = false;
    const at = state.devices.findIndex((d) => d.index === state.inputIndex);
    state.deviceCursor = at >= 0 ? at : 0;
    appRef?.redraw();
  });
}

function chooseDevice(state: State): void {
  const device = state.devices[state.deviceCursor];
  if (!device) return;
  state.picking = false;
  if (device.index === -1) {
    const target = pickSystemDevice(state.devices.filter((d) => d.index >= 0));
    if (!target) {
      state.status = "no system-audio device found — install BlackHole (free) or run eqMac, then press i";
      return;
    }
    state.inputIndex = target.index;
    state.inputName = target.name;
    state.status = `system audio ← ${target.name}  (i picks another)`;
    return;
  }
  state.inputIndex = device.index;
  state.inputName = device.name;
  state.status =
    state.pickMode === "record"
      ? `input: [${device.index}] ${device.name} — tap a pad to record`
      : `input: [${device.index}] ${device.name}`;
}

/** Devices that carry the computer's own output (virtual / loopback). */
const SYSTEM_AUDIO_HINTS = ["eqmac", "background music", "loopback", "blackhole", "soundflower", "system audio"];

function isSystemName(name: string): boolean {
  const n = (name ?? "").toLowerCase();
  return SYSTEM_AUDIO_HINTS.some((hint) => n.includes(hint));
}

function pickSystemDevice(devices: AudioDevice[]): AudioDevice | null {
  for (const hint of SYSTEM_AUDIO_HINTS) {
    const hit = devices.find((d) => d.name.toLowerCase().includes(hint));
    if (hit) return hit;
  }
  return null;
}

/** Shift+S would be ambiguous in a terminal (no modifier reports), so the
 * system-audio choice lives as the first row of the input picker instead. */
const SYSTEM_ENTRY: AudioDevice = { index: -1, name: "SYSTEM AUDIO (the computer's output)" };

function handlePickerKey(state: State, key: Key): boolean {
  const count = Math.max(1, state.devices.length);
  if (key.name === "escape") state.picking = false;
  else if (key.name === "up") state.deviceCursor = (state.deviceCursor + count - 1) % count;
  else if (key.name === "down") state.deviceCursor = (state.deviceCursor + 1) % count;
  else if (key.name === "enter") chooseDevice(state);
  return true;
}

function recordTap(state: State, local: number): void {
  const pad = globalPad(state, local);
  if (state.sampling) {
    if (state.recPad === pad) {
      finishSample(state);
      return;
    }
    finishSample(state, () => startSample(state, pad));
    return;
  }
  startSample(state, pad);
}

function startSample(state: State, pad: number): void {
  if (SMOKE) {
    state.status = "sampling disabled in smoke mode";
    return;
  }
  if (state.inputIndex === null) {
    openPicker(state, "record");
    return;
  }
  try {
    mkdirSync(RECORD_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
  pushUndo(state);
  const path = join(RECORD_DIR, `rec-${Date.now()}.wav`);
  const max = state.project.record.length === "seq" ? Math.min(30, Math.max(2, seqSeconds(state))) : 30;
  state.sampling = startRecording(path, state.inputIndex, max + 3);
  state.samplingStart = Date.now();
  state.recPad = pad;
  state.status = `● recording pad ${globalName(pad)} — tap it again to stop`;
  const rec = state.sampling;
  // Stop ourselves at the chosen length (ffmpeg's own cap is a safety net).
  state.samplingTimer = setTimeout(() => {
    if (state.sampling === rec) finishSample(state);
  }, max * 1000);
}

function finishSample(state: State, then?: () => void): void {
  if (state.samplingTimer) {
    clearTimeout(state.samplingTimer);
    state.samplingTimer = null;
  }
  const rec = state.sampling;
  if (!rec) {
    then?.();
    return;
  }
  const elapsed = (Date.now() - state.samplingStart) / 1000;
  const recPad = state.recPad;
  state.sampling = null;
  state.status = "reading sample…";
  rec.stop().then((res) => {
    const s = res.ok ? loadWav(rec.path) : null;
    const name = globalName(recPad);
    if (s) {
      const rel = relative(PROJECT_ROOT, rec.path);
      assignFile(state, recPad, rel, s);
      const silent = Math.max(...s.peaks) < 0.01;
      if (silent) {
        state.status = isSystemName(state.inputName)
          ? `pad ${name}: SILENT. System audio must be routed through a loopback — in Audio MIDI Setup make a Multi-Output Device (BlackHole 16ch + your speakers) and select it, or run eqMac / Background Music. ctrl+t tests it.`
          : `recorded pad ${name} — silent, try another input (i) · ${rel}`;
      } else if (s.duration < elapsed * 0.45) {
        state.status = `pad ${name}: only ${s.duration.toFixed(2)}s of ${elapsed.toFixed(1)}s captured — check the input (i)`;
      } else {
        state.status = `recorded → pad ${name} · ${s.duration.toFixed(2)}s @${s.sampleRate}Hz · ${rel}`;
      }
    } else {
      state.status = `record failed: ${res.error ?? "unknown"} (i to pick input)`;
    }
    syncEngine(state);
    appRef?.redraw();
    then?.();
  });
}

// ---------------------------------------------------------------------------
// Song
// ---------------------------------------------------------------------------

/** B3: the picked sequence goes in after the highlighted entry. */
function songInsert(state: State): void {
  pushUndo(state);
  const r = songInsertAt(state.project.song, state.songCursor, state.seqSel);
  state.project.song = r.song;
  state.songCursor = r.cursor;
  state.status = `song: ${r.song.map((s) => s + 1).join(" → ")}`;
}

/** B2: removes the highlighted entry. */
function songRemove(state: State): void {
  if (state.project.song.length === 0) return;
  pushUndo(state);
  const r = songRemoveAt(state.project.song, state.songCursor);
  state.project.song = r.song;
  state.songCursor = r.cursor;
  state.status = `song: ${r.song.length} parts`;
}

/** B1 then B2: the song as an audio mixdown, a 24-bit WAV in the recordings folder. */
function exportSongAudio(state: State): void {
  if (state.project.song.length === 0) {
    state.status = "song is empty — nothing to export";
    return;
  }
  const name = `song-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
  state.status = "exporting song… 0%";
  link
    .exportSong(state.project, name, RECORD_DIR, (done, total) => {
      state.status = `exporting song… ${Math.round((100 * done) / Math.max(1, total))}%`;
      appRef?.redraw();
    })
    .then((path) => (state.status = `song exported to ${relative(PROJECT_ROOT, path)}`))
    .catch((err: Error) => (state.status = `export failed: ${err.message}`))
    .finally(() => appRef?.redraw());
}

/** B1 then B3: the song joined into a new sequence in the next free slot. */
function exportSongSequence(state: State): void {
  const out = songToSequence(state.project);
  if (!out) {
    state.status = state.project.song.length === 0 ? "song is empty — nothing to export" : "no free sequence slot";
    return;
  }
  pushUndo(state);
  state.project = out.project;
  const bars = out.project.sequences[out.index].bars;
  state.status = `song → SEQ ${out.index + 1} (${bars} bars${bars > 128 ? ", length fixed" : ""})`;
}

function seqHasNotes(state: State, seq: number): boolean {
  return state.project.sequences[seq].events.length > 0;
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

/** Brings the engine up to date with the project after an edit. */
function syncEngine(state: State): void {
  link.sync(state.project);
}

/** Puts a file on a pad, adding it to the project library if it is new. */
function assignFile(state: State, pad: number, path: string, display?: Sample): void {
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

function toggleStep(state: State): void {
  pushUndo(state);
  const pad = globalPad(state, state.cursor);
  const next = !stepOn(state, state.curSeq, pad, state.stepCursor);
  if (next) addEvent(state, pad, state.stepCursor, KEY_VELOCITY);
  else removeEvents(state, pad, state.stepCursor);
  state.status = `SEQ ${state.curSeq + 1} pad ${padName(state, state.cursor)} step ${state.stepCursor + 1}: ${next ? "on" : "off"}`;
}

function moveStep(state: State, delta: number): void {
  const len = patternLen(state);
  state.stepCursor = (state.stepCursor + delta + len) % len;
  state.status = `step ${state.stepCursor + 1}/${len}`;
}

function clearPadPattern(state: State): void {
  pushUndo(state);
  const pad = globalPad(state, state.cursor);
  const seq = curSequence(state);
  seq.events = seq.events.filter((e) => e.pad !== pad);
  state.status = `SEQ ${state.curSeq + 1} pad ${padName(state, state.cursor)} cleared`;
}

function clearSequence(state: State): void {
  pushUndo(state);
  curSequence(state).events = [];
  state.status = `SEQ ${state.curSeq + 1} cleared`;
}

function resetPad(state: State): void {
  pushUndo(state);
  const pad = padAt(state, state.cursor);
  Object.assign(pad, { ...defaultPad(), sample: pad.sample, mute: pad.mute, noteOn: pad.noteOn, reverse: pad.reverse });
  state.status = `pad ${padName(state, state.cursor)} reset`;
}

function toggleMute(state: State): void {
  const pad = padAt(state, state.cursor);
  pad.mute = !pad.mute;
  state.status = `pad ${padName(state, state.cursor)} ${pad.mute ? "muted" : "unmuted"}`;
}

/** NOTE ON: the pad sounds only while its key is held. */
function toggleNoteOn(state: State): void {
  const pad = padAt(state, state.cursor);
  pad.noteOn = !pad.noteOn;
  const name = padName(state, state.cursor);
  state.status = pad.noteOn ? `pad ${name} note on — hold the key to sound` : `pad ${name} note on off (one-shot)`;
}

/** REVERSE: the pad plays its trimmed segment backwards. */
function toggleReverse(state: State): void {
  const pad = padAt(state, state.cursor);
  pad.reverse = !pad.reverse;
  state.status = `pad ${padName(state, state.cursor)} reverse ${pad.reverse ? "on" : "off"}`;
}

/** 16 LEVELS: copy the selected pad across the grid with a ramp (K1 picks it). */
function toggleSixteen(state: State): void {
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

function cyclePadSample(state: State): void {
  const lib = state.project.library;
  if (lib.length < 2) return;
  pushUndo(state);
  const pad = padAt(state, state.cursor);
  const at = lib.findIndex((e) => e.id === pad.sample);
  pad.sample = lib[(at + 1) % lib.length].id;
  state.status = `pad ${padName(state, state.cursor)} → ${sampleOf(state, state.cursor)?.name ?? pad.sample}`;
}

function cyclePatternLen(state: State): void {
  const seq = curSequence(state);
  setLength(state, seq.bars >= BAR_STEPS[BAR_STEPS.length - 1] ? 1 : stepBars(seq.bars, 1));
}

function setLength(state: State, bars: number): void {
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

function cycleSwing(state: State): void {
  const p = state.project;
  p.rtSwing = p.rtSwing >= 70 ? 50 : p.rtSwing + 10;
  state.status = `swing ${p.rtSwing}%`;
}

function setBpm(state: State, bpm: number): void {
  const p = state.project;
  p.bpm = clamp(Math.round(bpm), 40, 240);
  curSequence(state).bpm = p.bpm;
}

function tapTempo(state: State): void {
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

function adjustKnob(state: State, dir: number): void {
  const pages = knobPages(state);
  const page = pages[Math.min(state.knobPage, pages.length - 1)];
  if (!page || page.knobs.length === 0) return;
  const knob = page.knobs[Math.min(state.knobSel, page.knobs.length - 1)];
  knob.apply(dir);
}

// ---------------------------------------------------------------------------
// Knob pages (K1-K3 are page-dependent, like the hardware's function pages)
// ---------------------------------------------------------------------------

interface KnobDef {
  label: string;
  display: string;
  /** 0..1 for the slider position. */
  meter: number;
  apply: (dir: number) => void;
  /** Set from a 0..1 slider drag, when the value is continuous. */
  set?: (v: number) => void;
}
interface KnobPage {
  title: string;
  knobs: KnobDef[];
}

function knobPages(state: State): KnobPage[] {
  const p = padAt(state, state.cursor);
  const proj = state.project;
  const volumeKnob = (pad: Pad): KnobDef => ({
    label: "LEVEL",
    display: dbText(pad.volumeDb),
    meter: dbMeter(pad.volumeDb),
    apply: (d) => {
      pad.volumeDb = stepDb(pad.volumeDb, d);
      state.status = `level ${dbText(pad.volumeDb)}`;
    },
    set: (v) => {
      pad.volumeDb = dbFromMeter(v);
    },
  });
  const tuneKnob = (pad: Pad): KnobDef => ({
    label: "TUNE",
    display: semiText(pad),
    meter: (pad.semi + 24) / 48,
    apply: (d) => {
      pad.semi = clamp(pad.semi + d, -24, 24);
      state.status = `tune ${semiText(pad)}`;
    },
    set: (v) => {
      pad.semi = Math.round(clamp(v, 0, 1) * 48 - 24);
    },
  });
  if (sixteenOn(state)) {
    const six = proj.sixteenLevels;
    const src = proj.pads[six.pad];
    return [
      {
        title: "16 LEVELS",
        knobs: [
          {
            label: "TYPE",
            display: six.type.toUpperCase(),
            meter: six.type === "velocity" ? 0 : six.type === "filter" ? 0.5 : 1,
            apply: (d) => {
              const order = ["velocity", "filter", "tune"] as const;
              six.type = order[clampI(order.indexOf(six.type) + (d > 0 ? 1 : -1), order.length - 1)];
              state.status = `16 levels type: ${six.type}`;
            },
          },
          volumeKnob(src),
          tuneKnob(src),
        ],
      },
    ];
  }
  if (state.mode === "chop") {
    if (state.slices.length < 2) computeSlices(state);
    const src = padAt(state, state.chopSource);
    return [
      {
        title: "CHOP",
        knobs: [
          {
            label: "TYPE",
            display: state.chopType === "regions" ? "REGIONS" : "THRESH",
            meter: state.chopType === "regions" ? 0.5 : 0.8,
            apply: () => {
              state.chopType = state.chopType === "regions" ? "threshold" : "regions";
              computeSlices(state);
              state.status = `chop type: ${state.chopType}`;
            },
          },
          {
            label: state.chopType === "regions" ? "AMOUNT" : "THRSH",
            display: state.chopType === "regions" ? `${state.regions} slices` : `${Math.round(state.threshold * 100)}%`,
            meter:
              state.chopType === "regions"
                ? REGION_COUNTS.indexOf(state.regions) / Math.max(1, REGION_COUNTS.length - 1)
                : state.threshold,
            apply: (d) => {
              if (state.chopType === "regions") {
                const i = clampI(REGION_COUNTS.indexOf(state.regions) + (d > 0 ? 1 : -1), REGION_COUNTS.length - 1);
                state.regions = REGION_COUNTS[i];
              } else {
                state.threshold = clamp(state.threshold + d * 0.1, 0.05, 0.95);
              }
              computeSlices(state);
              state.status = `chop: ${state.slices.length - 1} slices`;
            },
          },
          tuneKnob(src),
        ],
      },
    ];
  }
  if (state.mode === "seq") {
    return [
      {
        title: "SEQ",
        knobs: [
          {
            label: "BPM",
            display: proj.bpm.toFixed(0),
            meter: clamp((proj.bpm - 40) / 200, 0, 1),
            apply: (d) => {
              setBpm(state, proj.bpm + d);
              state.status = `BPM ${proj.bpm}`;
            },
            set: (v) => setBpm(state, 40 + v * 200),
          },
          {
            label: "SWING",
            display: `${proj.rtSwing}%`,
            meter: (proj.rtSwing - 50) / 25,
            apply: (d) => {
              proj.rtSwing = clamp(proj.rtSwing + d * 5, 50, 75);
              state.status = `swing ${proj.rtSwing}%`;
            },
            set: (v) => {
              proj.rtSwing = Math.round(50 + clamp(v, 0, 1) * 25);
            },
          },
          {
            label: "LENGTH",
            display: `${curSequence(state).bars} bar${curSequence(state).bars === 1 ? "" : "s"}`,
            meter: Math.log2(curSequence(state).bars) / 7,
            apply: (d) => setLength(state, stepBars(curSequence(state).bars, d)),
          },
        ],
      },
    ];
  }
  if (state.mode === "record") {
    const rec = proj.record;
    return [
      {
        title: "RECORD",
        knobs: [
          {
            label: "LENGTH",
            display: rec.length === "free" ? "FREE" : "SEQ",
            meter: rec.length === "free" ? 0.5 : 1,
            apply: () => {
              rec.length = rec.length === "free" ? "seq" : "free";
              state.status = `length: ${rec.length === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE"}`;
            },
          },
        ],
      },
    ];
  }
  if (state.mode === "song") return [];
  // SAMPLE mode: trim page + fx page
  return [
    {
      title: "TRIM",
      knobs: [
        {
          label: "START",
          display: pct(p.start),
          meter: p.start,
          apply: (d) => {
            p.start = clamp(p.start + d * 0.02, 0, p.end - 0.03);
            state.status = `start ${pct(p.start)}`;
          },
          set: (v) => {
            p.start = clamp(v, 0, p.end - 0.03);
          },
        },
        {
          label: "END",
          display: pct(p.end),
          meter: p.end,
          apply: (d) => {
            p.end = clamp(p.end + d * 0.02, p.start + 0.03, 1);
            state.status = `end ${pct(p.end)}`;
          },
          set: (v) => {
            p.end = clamp(v, p.start + 0.03, 1);
          },
        },
        tuneKnob(p),
      ],
    },
    {
      title: "FX",
      knobs: [
        {
          label: "FILTER",
          display: cutoffText(p),
          meter: p.filterType === "off" ? 1 : p.cutoff / 127,
          apply: (d) => {
            const from = p.filterType === "off" ? 127 : p.cutoff;
            setFilter(p, from + d * 4);
            state.status = `filter ${p.filterType === "off" ? "open" : `${cutoffText(p)}Hz`}`;
          },
          set: (v) => setFilter(p, v * 127),
        },
        volumeKnob(p),
        {
          label: "SWING",
          display: `${proj.rtSwing}%`,
          meter: (proj.rtSwing - 50) / 25,
          apply: (d) => {
            proj.rtSwing = clamp(proj.rtSwing + d * 5, 50, 75);
            state.status = `swing ${proj.rtSwing}%`;
          },
          set: (v) => {
            proj.rtSwing = Math.round(50 + clamp(v, 0, 1) * 25);
          },
        },
      ],
    },
  ];
}

/** The FX page's single low-pass knob: fully open turns the filter off. */
function setFilter(pad: Pad, cutoff: number): void {
  const c = Math.round(clamp(cutoff, 0, 127));
  if (c >= 127) {
    pad.cutoff = 127;
    if (pad.filterType === "lpf2") pad.filterType = "off";
    return;
  }
  pad.cutoff = c;
  if (pad.filterType === "off") pad.filterType = "lpf2";
}

// ---------------------------------------------------------------------------
// Save / load
// ---------------------------------------------------------------------------

function saveState(state: State): void {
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
function loadState(state: State): boolean {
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

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

function isSliderId(id: string): boolean {
  return id === "mainvolume" || id === "fader" || /^knob[0-2]$/.test(id);
}

/** Sets a slider from the pointer position: x for horizontal, y for the fader. */
function applySlider(state: State, id: string, mx: number, my: number, rect: Rect): void {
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

function handleMouse(state: State, key: Key): boolean {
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

/** ctrl+t: play a test sound and listen on the chosen input, then report the level. */
function testInput(state: State): void {
  if (state.testing) return;
  if (state.sampling) {
    finishSample(state);
    return;
  }
  if (state.inputIndex === null) {
    state.status = "choose an input first (i), then ctrl+t to test it";
    return;
  }
  if (SMOKE) {
    state.status = "input test skipped in smoke mode";
    return;
  }
  try {
    mkdirSync(RECORD_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
  const path = join(RECORD_DIR, `test-${Date.now()}.wav`);
  const tone = join(SAMPLE_DIR, "kick.wav");
  for (let i = 0; i < 5; i++) setTimeout(() => link.preview("__test", tone), i * 320);
  const rec = startRecording(path, state.inputIndex, 5);
  state.testing = true;
  const label = `[${state.inputIndex}] ${state.inputName || "input"}`;
  const sys = isSystemName(state.inputName);
  state.status = `testing ${label} — playing a test sound…`;
  setTimeout(() => {
    rec.stop().then((res) => {
      state.testing = false;
      const w = res.ok ? loadWav(path) : null;
      const peak = w ? Math.max(...w.peaks) : 0;
      try {
        rmSync(path, { force: true });
      } catch {
        /* ignore */
      }
      if (peak > 0.01) {
        state.status = `input test OK — ${label} heard it (peak ${peak.toFixed(2)})`;
      } else if (sys) {
        state.status = `input test: ${label} is SILENT. System audio must be routed through a loopback: in Audio MIDI Setup make a Multi-Output Device (BlackHole 16ch + your speakers) and select it, or run eqMac / Background Music.`;
      } else {
        state.status = `input test: ${label} is SILENT — try another input (i)`;
      }
      appRef?.redraw();
    });
  }, 2000);
}

/** A pad press in the current bank; `heldKey` holds it down for Note On. */
function tapPad(state: State, local: number, heldKey: string | null = null, vel = KEY_VELOCITY): void {
  if (state.muteMode) {
    state.cursor = local;
    toggleMute(state);
    return;
  }
  if (state.mode === "record") recordTap(state, local);
  else if (state.mode === "chop") fireSlice(state, local, heldKey, vel);
  else fire(state, local, true, heldKey, vel);
}

function contextEnter(state: State): void {
  switch (state.mode) {
    case "seq":
      toggleStep(state);
      break;
    case "song":
      songInsert(state);
      break;
    case "record":
      recordTap(state, state.cursor);
      break;
    case "chop": {
      computeSlices(state);
      state.status = `chop: ${state.slices.length - 1} slices`;
      break;
    }
    default:
      fire(state, state.cursor, false);
  }
}

function quitApp(state: State): void {
  if (state.sampling) {
    state.sampling.cancel();
    state.sampling = null;
  }
  saveState(state);
  // Close the engine first so the sink gets EOF rather than SIGKILL.
  link.stopAll();
  void link.close().finally(() => appRef?.exit(0));
}

/** esc: leave the current screen/overlay rather than the app. */
function goBack(state: State): void {
  if (state.mode !== "sample") {
    setMode(state, "sample");
    state.status = "back to SAMPLE · ctrl+c quits";
  } else {
    state.status = "esc = back · ctrl+c = quit · F1-F5 = modes";
  }
}

function scanSamples(): BrowseEntry[] {
  const entries: BrowseEntry[] = [];
  const dirs: [string, string][] = [
    [SAMPLE_DIR, "samples"],
    [RECORD_DIR, "recordings"],
  ];
  for (const [dir, label] of dirs) {
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".wav"));
    } catch {
      continue;
    }
    names.sort();
    for (const name of names) entries.push({ path: join(dir, name), label: name, where: label });
  }
  return entries;
}

function openBrowser(state: State): void {
  state.browsing = true;
  state.browseFiles = scanSamples();
  state.browseCursor = 0;
  state.status = state.browseFiles.length
    ? `pick a .wav to load into pad ${padName(state, state.cursor)}`
    : "no .wav files in samples/ or recordings/";
}

function handleBrowseKey(state: State, key: Key): boolean {
  const count = Math.max(1, state.browseFiles.length);
  if (key.name === "escape") state.browsing = false;
  else if (key.name === "up") state.browseCursor = (state.browseCursor + count - 1) % count;
  else if (key.name === "down") state.browseCursor = (state.browseCursor + 1) % count;
  else if (key.name === "enter") loadBrowseFile(state);
  return true;
}

function loadBrowseFile(state: State): void {
  const entry = state.browseFiles[state.browseCursor];
  if (!entry) return;
  const sample = loadWav(entry.path);
  state.browsing = false;
  if (!sample) {
    state.status = `could not read ${entry.label}`;
    return;
  }
  pushUndo(state);
  assignFile(state, globalPad(state, state.cursor), relative(PROJECT_ROOT, entry.path), sample);
  state.status = `loaded ${entry.label} → pad ${padName(state, state.cursor)}`;
}

function handleKey(state: State, key: Key): boolean {
  if (matchesShortcut(key, "ctrl+c") || matchesShortcut(key, "ctrl+q")) {
    quitApp(state);
    return true;
  }
  if (state.intro) {
    state.intro = false;
    state.introSeen = true;
    return true;
  }
  if (state.picking) return handlePickerKey(state, key);
  if (state.browsing) return handleBrowseKey(state, key);
  if (state.help) {
    state.help = false;
    return true;
  }
  if (key.name === "escape") {
    goBack(state);
    return true;
  }
  if (key.name === "mouse") return handleMouse(state, key);

  // Modes: F1-F5.
  const modeIdx = MODES.findIndex((m) => m.key === key.name);
  if (modeIdx >= 0 && !key.ctrl && !key.alt) {
    setMode(state, MODES[modeIdx].id);
    return true;
  }

  if (matchesShortcut(key, "ctrl+t")) return (testInput(state), true);
  if (matchesShortcut(key, "ctrl+r")) return (toggleSeqRecord(state), true);
  if (matchesShortcut(key, "ctrl+e"))
    return (
      state.mode === "record" ? recordTap(state, state.cursor) : (setMode(state, "record"), recordTap(state, state.cursor)),
      true
    );
  if (matchesShortcut(key, "ctrl+d")) return (openPicker(state, "choose"), true);
  if (matchesShortcut(key, "ctrl+s")) return (saveState(state), (state.status = "saved state.json"), true);
  if (matchesShortcut(key, "ctrl+o")) return (loadState(state), (state.status = "loaded state.json"), true);
  if (matchesShortcut(key, "ctrl+z")) return (doUndo(state), true);
  if (matchesShortcut(key, "ctrl+y")) return (doRedo(state), true);
  if (state.mode === "song" && matchesShortcut(key, "ctrl+x")) return (exportSongAudio(state), true);
  if (state.mode === "song" && matchesShortcut(key, "ctrl+n")) return (exportSongSequence(state), true);

  // Pads: z x c v (1-4) / a s d f / q w e r / 1 2 3 4 (13-16).
  if (key.name === "char" && !key.ctrl && !key.alt && !key.shift) {
    const ch = key.text.toLowerCase();
    const pad = PAD_KEYS.indexOf(ch);
    if (pad >= 0) {
      tapPad(state, pad, ch);
      return true;
    }
  }

  if (key.name === "space") return (togglePlay(state), true);
  if (key.name === "enter") return (contextEnter(state), true);

  if (key.name === "backspace") {
    if (state.mode === "song") songRemove(state);
    else if (state.mode === "seq") clearPadPattern(state);
    else if (state.mode === "chop") {
      state.chopType = "regions";
      state.regions = 8;
      computeSlices(state);
      state.status = "chop reset to 8 regions";
    } else resetPad(state);
    return true;
  }
  if (key.name === "delete") {
    if (state.mode === "song") {
      state.project.song = [];
      state.songCursor = 0;
      state.status = "song cleared";
    } else if (state.mode === "seq") clearSequence(state);
    return true;
  }

  if (key.name === "up" && state.mode !== "song") return (moveCursor(state, 1, 0), true);
  if (key.name === "down" && state.mode !== "song") return (moveCursor(state, -1, 0), true);
  if (key.name === "left") {
    if (state.mode === "song") state.seqSel = clampI(state.seqSel - 1, SEQS - 1);
    else moveCursor(state, 0, -1);
    return true;
  }
  if (key.name === "right") {
    if (state.mode === "song") state.seqSel = clampI(state.seqSel + 1, SEQS - 1);
    else moveCursor(state, 0, 1);
    return true;
  }
  if (key.name === "up" && state.mode === "song") return (state.seqSel = clampI(state.seqSel - 4, SEQS - 1), true);
  if (key.name === "down" && state.mode === "song") return (state.seqSel = clampI(state.seqSel + 4, SEQS - 1), true);

  if (key.name === "tab") {
    const pages = knobPages(state);
    const page = pages[Math.min(state.knobPage, Math.max(0, pages.length - 1))];
    if (page && page.knobs.length > 0) {
      state.knobSel = (state.knobSel + (key.shift ? page.knobs.length - 1 : 1)) % page.knobs.length;
      state.status = `${page.title} · K${state.knobSel + 1} ${page.knobs[state.knobSel].label}`;
    }
    return true;
  }

  if (key.name === "char" && !key.ctrl && !key.alt && !key.shift) {
    const ch = key.text;
    if (ch === "[") return (adjustKnob(state, -1), true);
    if (ch === "]") return (adjustKnob(state, 1), true);
    if (ch === "p") {
      const pages = knobPages(state);
      if (pages.length > 1) {
        state.knobPage = (state.knobPage + 1) % pages.length;
        state.knobSel = 0;
        state.status = `${pages[state.knobPage].title} knobs`;
      }
      return true;
    }
    if (ch === ",") {
      if (state.mode === "song") state.songCursor = clampI(state.songCursor - 1, Math.max(0, state.project.song.length - 1));
      else if (state.mode === "chop") state.cursor = clampI(state.cursor - 1, Math.max(0, state.slices.length - 2));
      else if (state.mode === "seq") return (moveStep(state, -1), true);
      else return false;
      return true;
    }
    if (ch === ".") {
      if (state.mode === "song") state.songCursor = clampI(state.songCursor + 1, Math.max(0, state.project.song.length - 1));
      else if (state.mode === "chop") state.cursor = clampI(state.cursor + 1, Math.max(0, state.slices.length - 2));
      else if (state.mode === "seq") return (moveStep(state, 1), true);
      else return false;
      return true;
    }
    if (ch === "-") return (switchSeq(state, state.curSeq - 1), true);
    if (ch === "=" || ch === "+") return (switchSeq(state, state.curSeq + 1), true);
    if (ch === "t") return (tapTempo(state), true);
    if (ch === "k") return (deviceControl(state, "padbank"), true);
    if (ch === "n") return (cyclePadSample(state), true);
    if (ch === "o") return (openBrowser(state), true);
    if (ch === "b") return (toggleMute(state), true);
    if (ch === "h") return (toggleNoteOn(state), true);
    if (ch === "u") return (toggleReverse(state), true);
    if (ch === "6") return (toggleSixteen(state), true);
    if (ch === "i") return (openPicker(state, "choose"), true);
    if (ch === "g") return (cycleSwing(state), true);
    if (ch === "m") {
      const p = state.project;
      p.metronome = p.metronome === "off" ? "on" : p.metronome === "on" ? "record" : "off";
      state.status = `metronome ${p.metronome}`;
      return true;
    }
    if (ch === "l") {
      if (state.mode === "record") {
        const rec = state.project.record;
        rec.length = rec.length === "free" ? "seq" : "free";
        state.status = `length: ${rec.length === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE"}`;
      } else if (state.mode === "chop") {
        const i = clampI(REGION_COUNTS.indexOf(state.regions) + 1, REGION_COUNTS.length - 1);
        state.regions = REGION_COUNTS[i === REGION_COUNTS.indexOf(state.regions) ? 0 : i];
        state.chopType = "regions";
        computeSlices(state);
        state.status = `${state.regions} regions`;
      } else cyclePatternLen(state);
      return true;
    }
    if (ch === "?") return (state.help = true, true);
  }

  return false;
}

// ---------------------------------------------------------------------------
// MPC Sample chassis (device.ts): view model, compact LCD contents, clicks
// ---------------------------------------------------------------------------

function insideRect(x: number, y: number, r: Rect): boolean {
  return x >= r.x && x < r.x + r.columns && y >= r.y && y < r.y + r.rows;
}

function buildDeviceModel(state: State): DeviceModel {
  const chop = state.mode === "chop";
  const sliceCount = state.slices.length - 1;
  const pads: PadCell[] = [];
  for (let i = 0; i < PADS; i++) {
    const sample = sampleOf(state, chop ? state.chopSource : i);
    const name = (sample?.name.replace(/\.[a-z0-9]+$/i, "") ?? "—").toUpperCase().slice(0, 8);
    const pad = padAt(state, i);
    pads.push({
      label: chop ? `${i + 1}${i < sliceCount ? " SLC" : ""}` : `${i + 1} ${name}`,
      color: colorOf(sample),
      flash: state.flash[i]?.value ?? 0,
      level: Math.min(1, dbToGain(pad.volumeDb)),
      reverse: pad.reverse,
      noteOn: pad.noteOn,
      muted: pad.mute && !chop,
      used: !chop && padUsed(state, globalPad(state, i)),
      slice: chop && i < sliceCount,
    });
  }
  const cur = padAt(state, state.cursor);
  const pages = knobPages(state);
  const page = pages[Math.min(state.knobPage, Math.max(0, pages.length - 1))];
  const knobs = (page?.knobs ?? [])
    .slice(0, 3)
    .map((k, i) => ({ label: k.label, display: k.display, value: k.meter, active: i === state.knobSel }));
  while (knobs.length < 3) knobs.push({ label: `K${knobs.length + 1}`, display: "—", value: 0, active: false });
  const pos =
    state.playing && state.step >= 0 ? `${Math.floor(state.step / 4) + 1}.${(state.step % 4) + 1}` : "--.--";
  return {
    mode: state.mode,
    bank: state.bank,
    pads,
    cursor: state.cursor,
    knobs,
    masterVolume: state.project.mainVolume,
    dragging: state.dragId,
    sixteen: sixteenOn(state),
    noteOn: cur.noteOn,
    reverse: cur.reverse,
    knobTitle: page?.title ?? "KNOBS",
    knobPage: state.knobPage,
    knobPages: pages.length,
    transport: {
      playing: state.playing,
      recording: state.seqRecord,
      sampling: !!state.sampling,
      song: state.playChain,
      bpm: state.project.bpm,
      pos,
      seq: state.curSeq + 1,
    },
    fader: dbMeter(cur.volumeDb),
    shift: state.shift,
    muteMode: state.muteMode,
    status: link.fallback ? `[afplay] ${state.status}` : state.status,
    hint: MODE_HINTS[state.mode],
    audioError: state.audioError,
  };
}

function eraseAction(state: State): void {
  if (state.mode === "song") songRemove(state);
  else if (state.mode === "seq") clearPadPattern(state);
  else if (state.mode === "chop") {
    state.chopType = "regions";
    state.regions = 8;
    computeSlices(state);
    state.status = "chop reset to 8 regions";
  } else resetPad(state);
}

function deviceControl(state: State, id: string): void {
  if (id.startsWith("pad:")) {
    tapPad(state, Number(id.slice(4)));
    return;
  }
  switch (id) {
    case "mode:sample":
      setMode(state, "sample");
      break;
    case "mode:seq":
      setMode(state, "seq");
      break;
    case "mode:padfx":
    case "mode:flexbeat":
    case "mode:fxselect":
      state.status = "Pad FX / Flex Beat / Knob FX are not implemented yet";
      break;
    case "padplay:chop":
      setMode(state, state.mode === "chop" ? "sample" : "chop");
      break;
    case "padplay:mute":
      state.muteMode = !state.muteMode;
      state.status = `mute mode ${state.muteMode ? "on — tap pads to mute them" : "off"}`;
      break;
    case "padplay:noteon":
      toggleNoteOn(state);
      break;
    case "padplay:reverse":
      toggleReverse(state);
      break;
    case "padplay:16levels":
      toggleSixteen(state);
      break;
    case "shift":
      state.shift = !state.shift;
      state.status = `shift ${state.shift ? "on (secondary functions)" : "off"}`;
      break;
    case "padbank":
      switchBank(state, state.shift ? -1 : 1);
      break;
    case "b1":
    case "b2":
    case "b3": {
      const pages = knobPages(state);
      state.knobPage = Math.min(Number(id[1]) - 1, Math.max(0, pages.length - 1));
      state.knobSel = 0;
      state.status = `${pages[state.knobPage]?.title ?? ""} knobs`;
      break;
    }
    case "knob0":
    case "knob1":
    case "knob2":
      state.knobSel = Number(id[4]);
      state.status = `K${state.knobSel + 1} selected — press [ or ] to turn`;
      break;
    case "sampleselect":
      openBrowser(state);
      break;
    case "taptempo":
      tapTempo(state);
      break;
    case "encoder": {
      const pages = knobPages(state);
      if (pages.length > 1) {
        state.knobPage = (state.knobPage + 1) % pages.length;
        state.knobSel = 0;
        state.status = `${pages[state.knobPage].title} knobs`;
      }
      break;
    }
    case "undo":
      doUndo(state);
      break;
    case "redo":
      doRedo(state);
      break;
    case "samplerecord":
      setMode(state, state.mode === "record" ? "sample" : "record");
      break;
    case "seqrecord":
      toggleSeqRecord(state);
      break;
    case "stop":
      stopTransport(state);
      break;
    case "play":
      if (!state.playing) togglePlay(state);
      else state.status = "playing";
      break;
    case "erase":
      eraseAction(state);
      break;
    case "noterepeat":
      toggleNoteRepeat(state);
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

const MODE_HINTS: Record<Mode, string> = {
  sample: "tap pads · h/u/6 = note-on/reverse/16L · tab then [ ] knobs · F3 record · o load",
  chop: "tap pads = slices · F1 back to your kit · l = how many slices",
  record: "tap a pad to record · i = input · ctrl+t = test it · F1 back",
  seq: "space play · ctrl+r record taps · enter add a hit · F1 back",
  song: "arrows pick · enter add · space play (tab+space from here) · ctrl+x WAV · ctrl+n to a sequence",
};

function view(state: State, frame: Frame): void {
  const rect = frame.rect;
  // Note On: release a held pad as soon as its key is let go.
  for (const [pad, by] of [...state.held]) {
    if (by !== "mouse" && !frame.held(by)) releaseHeld(state, pad);
  }
  if (rect.columns < 60 || rect.rows < 21) {
    text(frame, 1, 1, `term-mpc needs at least 60x21 (now ${rect.columns}x${rect.rows})`, { fg: C.muted });
    return;
  }

  paint(frame, rect, { bg: C.bg });
  syncTransport(state, frame);
  if (state.sampling) frame.animate();

  // The MPC Sample chassis when the terminal has room; a compact console otherwise.
  const drawn = drawDevice(frame, rect, buildDeviceModel(state));
  if (drawn) {
    state.deviceHits = drawn.controls;
    state.padHits = [];
    state.modeHits = [];
    const content: Rect = drawn.lcd;
    paint(frame, content, { bg: "#05070b" });
    drawMain(state, frame, content);
    if (state.help) drawHelp(state, frame);
    if (state.picking) drawPicker(state, frame);
    if (state.browsing) drawBrowser(state, frame);
    if (state.intro) drawIntro(state, frame);
    return;
  }
  state.deviceHits = [];

  const padsRows = ROWS * 3;
  const legendY = rect.rows - 1;
  const padsY = legendY - padsRows;
  const mainRect: Rect = { x: 0, y: 2, columns: rect.columns, rows: padsY - 2 };

  drawHeader(state, frame, { x: 0, y: 0, columns: rect.columns, rows: 1 });
  drawModeBar(state, frame, { x: 0, y: 1, columns: rect.columns, rows: 1 });
  drawMain(state, frame, mainRect);
  drawPads(state, frame, { x: 0, y: padsY, columns: rect.columns, rows: padsRows });
  drawLegend(state, frame, { x: 0, y: legendY, columns: rect.columns, rows: 1 });

  if (state.help) drawHelp(state, frame);
  if (state.picking) drawPicker(state, frame);
  if (state.browsing) drawBrowser(state, frame);
  if (state.intro) drawIntro(state, frame);
}

function drawHeader(state: State, frame: Frame, rect: Rect): void {
  paint(frame, rect, { bg: C.panel });
  text(frame, 1, 0, "term-mpc", { fg: C.accent, bold: true });
  const pos =
    state.playing && state.step >= 0
      ? `${Math.floor(state.step / 4) + 1}.${(state.step % 4) + 1}`
      : "--.--";
  const song = state.project.song;
  const chain = state.playChain && song.length > 0 ? `SONG ${state.songPos + 1}/${song.length} · ` : "";
  const queued = link.status && link.status.queued >= 0 ? `→${link.status.queued + 1}` : "";
  const right = `${chain}BANK ${BANK_NAMES[state.bank]}  SEQ ${state.curSeq + 1}${queued}   ${state.project.bpm.toFixed(0)} BPM   ${state.playing ? "▶" : "■"} ${pos}`;
  const rx = Math.max(20, rect.columns - right.length - 2);
  text(frame, rx, 0, right, { fg: state.playing ? C.play : C.muted, bold: true });
}

function drawModeBar(state: State, frame: Frame, rect: Rect): void {
  paint(frame, rect, { bg: "#0b0c0f" });
  state.modeHits = [];
  const wide = rect.columns >= 88;
  let x = 1;
  for (const mode of MODES) {
    const label = wide ? `${mode.key.toUpperCase()} ${mode.label}` : mode.label;
    const cell = ` ${label} `;
    const on = state.mode === mode.id;
    paint(frame, { x, y: rect.y, columns: cell.length, rows: 1 }, { bg: on ? C.accent : "#1b1d23" });
    text(frame, x, rect.y, cell, { fg: on ? "#000000" : C.muted, bold: on });
    state.modeHits.push({ x, y: rect.y, columns: cell.length, rows: 1, mode: mode.id });
    x += cell.length;
    if (x > rect.columns - 30) break;
  }

  const indicators: [string, (typeof C)[keyof typeof C]][] = [];
  if (state.audioError) indicators.push(["! AUDIO", C.rec]);
  if (state.sampling) indicators.push(["● SMP", C.rec]);
  if (state.seqRecord) indicators.push(["● REC", C.rec]);
  if (state.project.metronome !== "off") indicators.push(["MET", C.muted]);
  if (link.fallback) indicators.push(["AFPLAY", C.rec]);
  if (state.inputIndex !== null) indicators.push([`IN${state.inputIndex}`, C.faint]);

  // Always-visible essentials on the right, then status indicators left of them.
  const essentials = "? help   ctrl+c quit";
  let ix = rect.columns - essentials.length - 2;
  if (ix > x + 1) text(frame, ix, rect.y, essentials, { fg: C.muted });
  else ix = rect.columns - 2;
  for (const [label, color] of indicators) {
    ix -= label.length + 1;
    if (ix <= x + 1) break;
    text(frame, ix, rect.y, label, { fg: color, bold: label.startsWith("●") || label.startsWith("!") });
  }
}

function drawMain(state: State, frame: Frame, rect: Rect): void {
  if (rect.rows < 4) return;
  switch (state.mode) {
    case "record":
      drawRecordScreen(state, frame, rect);
      break;
    case "seq":
      drawSeqScreen(state, frame, rect);
      break;
    case "song":
      drawSongScreen(state, frame, rect);
      break;
    case "chop":
      drawSampleScreen(state, frame, rect, true);
      break;
    default:
      drawSampleScreen(state, frame, rect, false);
  }
}

function boxFor(state: State, frame: Frame, rect: Rect, title: string): Rect {
  return drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style({ fg: C.line }),
    title: ` ${title} `,
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
}

function drawSampleScreen(state: State, frame: Frame, rect: Rect, chop: boolean): void {
  const inside = boxFor(state, frame, rect, chop ? `CHOP · SEQ ${state.curSeq + 1}` : "SAMPLE");
  const local = chop ? state.chopSource : state.cursor;
  const six = state.project.sixteenLevels;
  const pad = six.on ? state.project.pads[six.pad] : padAt(state, local);
  const sample = sampleOf(state, local);
  const info: Rect = { x: inside.x + 1, y: inside.y, columns: inside.columns - 2, rows: 1 };
  if (sample) {
    const bits = chop
      ? `${sample.name.toUpperCase()}  source pad ${padName(state, local)}  →  ${state.slices.length - 1} slices  (${state.chopType})`
      : [
          `${sample.name.toUpperCase()}  pad ${padName(state, local)}  ${sample.duration.toFixed(2)}s  ${(sample.sampleRate / 1000).toFixed(1)}kHz`,
          six.on ? `16L:${six.type}` : "",
          pad.reverse ? "REV" : "",
          pad.noteOn ? "NOTE ON" : "",
        ]
            .filter(Boolean)
            .join("  ");
    text(frame, info.x, info.y, bits, { fg: C.text, bold: true }, info);
  }

  const rest: Rect = { x: inside.x + 1, y: inside.y + 1, columns: inside.columns - 2, rows: inside.rows - 1 };
  if (rest.rows < 3 || rest.columns < 20) return;

  const pages = knobPages(state);
  const page = pages[Math.min(state.knobPage, Math.max(0, pages.length - 1))];
  const showKnobs = rest.columns >= 46;
  const [waveRect, knobRect] = showKnobs
    ? split(rest, "columns", [-1, 30], 1)
    : [rest, null as unknown as Rect];

  drawWaveform(frame, waveRect, sample, {
    start: pad.start,
    end: pad.end,
    slices: chop ? state.slices : undefined,
    sliceSel: chop ? state.cursor : undefined,
    color: colorOf(sample),
  });
  if (showKnobs && page)
    drawKnobPanel(frame, knobRect, page, state.knobPage, pages.length, state.knobSel);
}

function drawWaveform(
  frame: Frame,
  rect: Rect,
  sample: Sample | undefined,
  opts: { start: number; end: number; slices?: number[]; sliceSel?: number; color: string },
): void {
  if (!sample || rect.columns < 4 || rect.rows < 1) return;
  const { start, end, slices, sliceSel, color } = opts;

  // Reserve rows for labels when tall enough.
  const topRow = rect.rows >= 4 ? rect.y : -1;
  const bottomRow = rect.rows >= 4 ? rect.y + rect.rows - 1 : -1;
  const barY = topRow >= 0 ? rect.y + 1 : rect.y;
  const barRows = bottomRow >= 0 ? rect.rows - 2 : rect.rows;
  if (barRows < 1) return;

  if (topRow >= 0) text(frame, rect.x, topRow, "waveform", { fg: C.muted }, rect);

  const mid = barY + Math.floor((barRows - 1) / 2);
  text(frame, rect.x, mid, "─".repeat(rect.columns), { fg: C.faint }, rect);

  const peaks = sample.peaks;
  for (let x = 0; x < rect.columns; x++) {
    const frac = rect.columns > 1 ? x / (rect.columns - 1) : 0;
    const b = Math.min(peaks.length - 1, Math.floor(frac * peaks.length));
    const p = peaks[b] ?? 0;
    const inside = frac >= start - 0.005 && frac <= end + 0.005;
    const style: StyleInput = { fg: inside ? color : C.faint, bold: inside };
    const half = Math.max(0, Math.round(p * (barRows / 2 - 0.4)));
    const top = Math.max(barY, mid - half);
    const bot = Math.min(barY + barRows - 1, mid + half);
    for (let y = top; y <= bot; y++) text(frame, rect.x + x, y, "█", style);
  }

  const col = (f: number) => rect.x + clamp(Math.round(f * (rect.columns - 1)), 0, rect.columns - 1);
  // Trim markers.
  const labelEnd = rect.x + "waveform".length;
  for (const [f, letter] of [
    [start, "S"],
    [end, "E"],
  ] as const) {
    const x = col(f);
    for (let y = barY; y < barY + barRows; y++) text(frame, x, y, "│", { fg: C.accent, bold: true });
    if (topRow >= 0 && x > labelEnd) text(frame, x, topRow, letter, { fg: C.accent, bold: true });
  }
  // Slice markers.
  if (slices && slices.length > 1) {
    const count = slices.length - 1;
    const base = start;
    const window = Math.max(0.02, end - start);
    const stepCols = Math.floor(rect.columns / slices.length);
    for (let i = 0; i < slices.length; i++) {
      const abs = base + slices[i] * window;
      const x = col(abs);
      const isStart = i < count;
      const sel = sliceSel !== undefined && i === sliceSel;
      for (let y = barY; y < barY + barRows; y++) {
        text(frame, x, y, sel ? "▐" : "┆", { fg: sel ? C.selected : C.slice });
      }
      if (bottomRow >= 0 && stepCols >= 3 && isStart) {
        text(frame, x, bottomRow, String(i + 1), { fg: sel ? C.selected : C.slice, bold: sel });
      }
    }
  }
}

function drawKnobPanel(
  frame: Frame,
  rect: Rect,
  page: KnobPage,
  pageIdx: number,
  pageCount: number,
  selected: number,
): void {
  if (rect.rows < 1 || rect.columns < 6) return;
  const title = pageCount > 1 ? `${page.title} ${pageIdx + 1}/${pageCount}` : page.title;
  text(frame, rect.x, rect.y, title, { fg: C.accent, bold: true }, rect);
  const rows = rect.rows - 1;
  const spacing = rows >= page.knobs.length * 2 ? 2 : 1;
  for (let i = 0; i < page.knobs.length; i++) {
    const knob = page.knobs[i];
    const y = rect.y + 1 + i * spacing;
    if (y >= rect.y + rect.rows) break;
    const sel = i === selected;
    text(
      frame,
      rect.x,
      y,
      `${sel ? "▸" : " "}K${i + 1} ${knob.label}`,
      { fg: sel ? C.accent : C.text, bold: sel },
      rect,
    );
    text(
      frame,
      rect.x + rect.columns - knob.display.length,
      y,
      knob.display,
      { fg: sel ? C.text : C.muted },
      rect,
    );
    if (spacing >= 2 && y + 1 < rect.y + rect.rows) {
      drawMeter(frame, { x: rect.x, y: y + 1, columns: rect.columns, rows: 1 }, clamp(knob.meter, 0, 1), {
        style: { fg: sel ? C.accent : C.muted },
        track: { fg: "#24262c" },
      });
    }
  }
}

function drawRecordScreen(state: State, frame: Frame, rect: Rect): void {
  const inside = boxFor(state, frame, rect, "RECORD");
  let y = inside.y;
  const sys = isSystemName(state.inputName);
  const source =
    state.inputIndex !== null
      ? `[${state.inputIndex}] ${state.inputName || "input"}${sys ? "  🖥 system" : ""}`
      : "not chosen (i)";
  text(frame, inside.x, y++, "SOURCE  ", { fg: C.muted }, inside);
  text(frame, inside.x + 9, y - 1, source, { fg: state.inputIndex !== null ? (sys ? C.play : C.text) : C.rec }, inside);
  const length = state.project.record.length === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE";
  text(frame, inside.x, y, "LENGTH  ", { fg: C.muted }, inside);
  text(frame, inside.x + 9, y, length, { fg: C.text }, inside);
  y++;
  text(frame, inside.x, y, "SAVES TO", { fg: C.muted }, inside);
  text(frame, inside.x + 9, y, relative(PROJECT_ROOT, RECORD_DIR) + "/", { fg: C.faint }, inside);
  y += 2;

  if (state.sampling) {
    const el = (Date.now() - state.samplingStart) / 1000;
    text(frame, inside.x, y++, `● RECORDING into pad ${globalName(state.recPad)}  —  ${el.toFixed(1)}s`, { fg: C.rec, bold: true }, inside);
    if (y < inside.y + inside.rows)
      text(frame, inside.x, y++, `tap pad ${globalName(state.recPad)} again (or enter) to stop`, { fg: C.muted }, inside);
  } else if (state.inputIndex === null) {
    text(frame, inside.x, y++, "press i to choose an input device", { fg: C.accent, bold: true }, inside);
    if (y < inside.y + inside.rows) text(frame, inside.x, y++, "then tap a pad to record into it", { fg: C.muted }, inside);
  } else {
    text(frame, inside.x, y++, "tap any pad to record into it", { fg: C.accent, bold: true }, inside);
    if (y < inside.y + inside.rows)
      text(frame, inside.x, y++, "(pads capture audio here instead of playing)", { fg: C.faint }, inside);
    if (y < inside.y + inside.rows)
      text(frame, inside.x, y++, "i = input device / system audio (first row)   F1 = back", { fg: C.muted }, inside);
  }
}

function drawSeqScreen(state: State, frame: Frame, rect: Rect): void {
  const inside = boxFor(state, frame, rect, `SEQ ${state.curSeq + 1} · BANK ${BANK_NAMES[state.bank]}`);
  if (inside.rows < 3 || inside.columns < 20) return;
  const len = patternLen(state);

  const info =
    `${len} steps · ${state.playing ? "▶ play" : "■ stop"}${state.seqRecord ? " · ● REC" : ""}` +
    `   enter:toggle step  , .:move  -/=:seq  ctrl+r:record  b:mute`;
  text(frame, inside.x, inside.y, info, { fg: state.seqRecord ? C.rec : C.muted }, inside);

  const labelW = 11;
  const rulerY = inside.y + 1;
  const tracksY = inside.y + 2;
  const trackRows = inside.rows - 2;
  const avail = inside.columns - labelW;
  const cellW = Math.max(1, Math.floor(avail / len));

  for (let i = 0; i < len; i += 4) {
    text(frame, inside.x + labelW + i * cellW, rulerY, String(i / 4 + 1), { fg: C.faint }, inside);
  }
  if (state.playing && state.step >= 0) {
    text(frame, inside.x + labelW + state.step * cellW, rulerY, "▼", { fg: C.accent, bold: true }, inside);
  }

  let first = 0;
  if (trackRows < PADS) first = clampI(state.cursor - Math.floor(trackRows / 2), PADS - trackRows);
  const chars = Math.max(1, cellW - (cellW > 1 ? 1 : 0));
  for (let t = 0; t < trackRows; t++) {
    const pad = first + t;
    if (pad >= PADS) break;
    const y = tracksY + t;
    const sel = pad === state.cursor;
    const muted = padAt(state, pad).mute;
    const name = (sampleOf(state, pad)?.name ?? "—").replace(".wav", "").toUpperCase().slice(0, 6);
    const label = `${String(pad + 1).padStart(2, " ")} ${name}`;
    text(
      frame,
      inside.x,
      y,
      label,
      { fg: sel ? C.selected : muted ? C.faint : colorOf(sampleOf(state, pad)), bold: sel || muted },
      inside,
    );
    const gpad = globalPad(state, pad);
    for (let i = 0; i < len; i++) {
      const x = inside.x + labelW + i * cellW;
      if (x >= inside.x + inside.columns) break;
      const on = stepOn(state, state.curSeq, gpad, i);
      const isPlay = state.playing && i === state.step;
      const isCursor = sel && i === state.stepCursor;
      let style: StyleInput = on ? { fg: colorOf(sampleOf(state, pad)), bold: true } : { fg: C.faint };
      if (isPlay) style = { fg: "#000000", bg: state.seqRecord ? C.rec : C.accent, bold: true };
      if (isCursor) style = { ...style, underline: true };
      text(frame, x, y, (on ? "█" : "·").repeat(chars), style, inside);
    }
  }
}

function drawSongScreen(state: State, frame: Frame, rect: Rect): void {
  const inside = boxFor(state, frame, rect, "SONG");
  if (inside.rows < 3 || inside.columns < 30) return;
  const [left, right] = split(inside, "columns", [-1, -1], 1);

  text(frame, left.x, left.y, "SEQUENCES  —  enter adds to the song", { fg: C.muted }, left);
  const boxW = Math.min(12, Math.max(7, Math.floor((left.columns - 3) / 4)));
  const boxH = 3;
  const gridY = left.y + 1;
  for (let i = 0; i < SEQS; i++) {
    const bx = left.x + (i % 4) * (boxW + 1);
    const by = gridY + Math.floor(i / 4) * (boxH + 1);
    if (by + boxH >= left.y + left.rows) break;
    const on = state.seqSel === i;
    const has = seqHasNotes(state, i);
    const inChain = state.project.song.filter((c) => c === i).length;
    const b: Rect = { x: bx, y: by, columns: boxW, rows: boxH };
    const inner = drawBox(frame.cells, b, {
      border: on ? "heavy" : "rounded",
      style: frame.styles.style({ fg: on ? C.selected : has ? C.accent : C.line }),
    });
    text(
      frame,
      inner.x,
      inner.y,
      `${i + 1}${has ? " ●" : " ·"}${inChain > 0 ? ` x${inChain}` : ""}`,
      { fg: on ? C.selected : has ? C.accent : C.faint, bold: on },
      inner,
    );
  }
  if (gridY + 2 * (boxH + 1) + 1 < left.y + left.rows) {
    text(frame, left.x, gridY + 2 * (boxH + 1) + 1, "arrows: pick   enter: add   space: play song", { fg: C.faint }, left);
  }

  const song = state.project.song;
  text(frame, right.x, right.y, `SONG — ${song.length} parts`, { fg: C.muted }, right);
  const lineY = right.y + 2;
  let x = right.x;
  if (song.length === 0) {
    text(frame, right.x, right.y + 1, "empty — enter adds SEQ " + (state.seqSel + 1), { fg: C.faint }, right);
  } else {
    for (let i = 0; i < song.length; i++) {
      const on = i === state.songCursor;
      const live = state.playing && state.playChain && i === state.songPos;
      const label = `[${song[i] + 1}]`;
      if (x + label.length > right.x + right.columns) break;
      text(
        frame,
        x,
        lineY,
        label,
        live ? { fg: "#000000", bg: C.play, bold: true } : on ? { fg: "#000000", bg: C.accent, bold: true } : { fg: C.text },
        right,
      );
      x += label.length + 1;
    }
  }
  const hintY = Math.min(right.y + right.rows - 1, lineY + 2);
  text(frame, right.x, hintY, ", .:position  backspace:remove  space:play", { fg: C.faint }, right);
}

function drawPads(state: State, frame: Frame, rect: Rect): void {
  const gap = 1;
  const padW = Math.floor((rect.columns - (COLS - 1) * gap) / COLS);
  const padH = 3;
  state.padHits = [];
  const chop = state.mode === "chop";
  const sliceCount = state.slices.length - 1;

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const pad = (ROWS - 1 - r) * COLS + c; // pad 1 bottom-left
      const box: Rect = { x: rect.x + c * (padW + gap), y: rect.y + r * padH, columns: padW, rows: padH };
      const sample = sampleOf(state, chop ? state.chopSource : pad);
      const color = colorOf(sample);
      const selected = pad === state.cursor;
      const kitPad = padAt(state, pad);
      const gpad = globalPad(state, pad);
      const muted = kitPad.mute && !chop;
      const sliceHere = chop && pad < sliceCount;
      const v = Math.min(1, Math.max(0, state.flash[pad].update(frame)));
      const live =
        state.playing && !muted && stepOn(state, state.curSeq, gpad, Math.max(0, state.step)) && !(chop && sliceHere);

      const inner = drawBox(frame.cells, box, {
        border: selected ? "heavy" : "rounded",
        style: frame.styles.style({ fg: live ? color : selected ? C.selected : sliceHere ? C.slice : C.line }),
      });

      paint(frame, inner, { bg: v > 0.02 ? (sliceHere ? C.slice : color) : C.panel });
      const hot = v > 0.5;
      const nameFg = hot ? "#000000" : muted ? C.faint : selected ? C.selected : sliceHere ? C.slice : color;
      text(frame, inner.x + 1, inner.y, String(pad + 1).padStart(2, " "), { fg: nameFg, bold: true });
      const name = chop
        ? sliceHere
          ? "SLICE"
          : "—"
        : (sample?.name.replace(".wav", "") ?? "—").toUpperCase();
      text(frame, inner.x + 4, inner.y, name, { fg: nameFg, bold: selected || hot || sliceHere });

      if (inner.columns > 6 && !chop) {
        const used = padUsed(state, gpad);
        const markColor = muted ? C.rec : used ? color : C.faint;
        text(frame, inner.x + inner.columns - 2, inner.y, muted ? "M" : used ? "▪" : " ", { fg: markColor, bold: muted });
      }

      const level = Math.min(1, dbToGain(kitPad.volumeDb));
      if (level < 0.995 && box.columns > 4) {
        const barY = box.y + box.rows - 1;
        const filled = Math.max(1, Math.round(level * (box.columns - 2)));
        for (let i = 0; i < filled; i++) text(frame, box.x + 1 + i, barY, "━", { fg: color });
      }

      state.padHits.push({ ...box, pad });
    }
  }
}

function drawLegend(state: State, frame: Frame, rect: Rect): void {
  paint(frame, rect, { bg: C.panel });
  let status = state.status;
  if (state.sampling) {
    const el = ((Date.now() - state.samplingStart) / 1000).toFixed(1);
    status = `● recording pad ${globalName(state.recPad)} · ${el}s · tap it again to stop`;
  }
  text(frame, 1, rect.y, status || "ready", { fg: state.seqRecord || state.sampling ? C.rec : C.text }, rect);
  const hint = MODE_HINTS[state.mode];
  const hx = rect.columns - hint.length - 2;
  if (hx > 40) text(frame, hx, rect.y, hint, { fg: C.faint }, rect);
}

function drawHelp(state: State, frame: Frame): void {
  const keys: [string, string][] = [
    ["F1..F5", "switch mode: SAMPLE / CHOP / RECORD / SEQ / SONG"],
    ["esc", "back (leave the current screen)"],
    ["ctrl+c", "quit (saves everything)"],
    ["pads", "zxcv = pads 1-4, asdf 5-8, qwer 9-12, 1234 13-16, or click (higher = harder)"],
    ["k", "next pad bank A-H (SHIFT then k: previous)"],
    ["space", "play / stop the beat"],
    ["ctrl+r", "record your pad taps into the sequence"],
    ["F3 or ctrl+e", "record audio from the mic into a pad"],
    ["i", "input device — the first row records system audio (the computer's output)"],
    ["ctrl+t", "test the input: plays a sound and reports what it heard"],
    ["drag", "click-drag the sliders, K1-K3, the LEVEL fader and MAIN volume"],
    ["F2", "chop the selected pad's sample across the pads"],
    ["arrows", "pick a pad (in SONG: pick a sequence)"],
    ["enter", "do the main thing here (step / add / record)"],
    ["tab  then  [ ]", "choose a knob, then turn it down / up"],
    ["p", "next knob page (SAMPLE has TRIM and FX)"],
    ["o", "load a .wav from disk into the selected pad"],
    ["n", "cycle to the next already-loaded sound"],
    ["h  u  6", "note on (hold the key) / reverse / 16 levels"],
    ["b", "mute this pad in the pattern"],
    ["-  =", "previous / next sequence"],
    ["ctrl+z  ctrl+y", "undo / redo"],
    ["ctrl+s  ctrl+o", "save / load state.json"],
  ];
  const keyW = Math.max(...keys.map((k) => k[0].length));
  const rows: [string, string?][] = [
    ["A sampler, like an Akai MPC. Pads play sounds; F1-F5 switch modes."],
    [""],
    ["KEYS", ""],
    ...keys,
    [""],
    ["WHERE THINGS ARE", ""],
    [`sounds live in   ${relative(PROJECT_ROOT, SAMPLE_DIR)}/ and ${relative(PROJECT_ROOT, RECORD_DIR)}/`],
    [`your project is   ${relative(PROJECT_ROOT, STATE_PATH)}`],
    [`audio output      ${engineLine()}`],
  ];
  if (state.audioError) rows.push([`last audio error   ${state.audioError.slice(0, 60)}`]);

  const descW = Math.max(0, ...keys.map((k) => k[1].length));
  const plainW = Math.max(0, ...rows.filter((r) => r[1] === undefined).map((r) => r[0].length));
  const width = Math.min(96, Math.max(keyW + descW + 4, plainW + 4), frame.rect.columns - 4);
  const maxRows = Math.max(4, frame.rect.rows - 4);
  const shown = rows.slice(0, maxRows - 1);
  const box = center(frame.rect, width, shown.length + 2);
  paint(frame, box, { bg: C.bg });
  const inner = drawBox(frame.cells, box, {
    border: "double",
    style: frame.styles.style({ fg: C.accent }),
    title: " HELP — any key closes ",
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
  shown.forEach(([key, desc], i) => {
    const y = inner.y + i;
    if (desc === "") {
      text(frame, inner.x, y, key, { fg: C.accent, bold: true }, inner);
    } else if (desc === undefined) {
      text(frame, inner.x, y, key, { fg: C.muted }, inner);
    } else {
      text(frame, inner.x, y, key, { fg: C.text, bold: true }, inner);
      text(frame, inner.x + keyW + 2, y, desc, { fg: C.muted }, inner);
    }
  });
}

function drawIntro(state: State, frame: Frame): void {
  const lines: string[] = [
    "term-mpc is a sampler — like an Akai MPC, in your terminal.",
    "",
    "  1.  Tap the pads to hear sounds.",
    "      pads 1-16: z x c v / a s d f / q w e r / 1 2 3 4   (or click)",
    "  2.  space plays the beat. ctrl+r records what you tap.",
    "  3.  F3 records your mic into a pad. F2 slices a sample.",
    "      F5 arranges a song. F4 is the step sequencer.",
    "",
    "  F1-F5 switch modes · esc goes back · ? help · ctrl+c quit",
  ];
  const width = Math.min(76, frame.rect.columns - 4);
  const box = center(frame.rect, width, lines.length + 3);
  paint(frame, box, { bg: C.bg });
  const inner = drawBox(frame.cells, box, {
    border: "double",
    style: frame.styles.style({ fg: C.accent, bold: true }),
    title: " GETTING STARTED ",
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
  lines.forEach((line, i) => text(frame, inner.x, inner.y + i, line, { fg: C.text }, inner));
  text(frame, inner.x, inner.y + inner.rows - 1, "press any key to start", { fg: C.faint }, inner);
}

function drawBrowser(state: State, frame: Frame): void {
  const maxList = Math.max(3, frame.rect.rows - 8);
  const rows = Math.min(Math.max(1, state.browseFiles.length), maxList);
  const width = Math.min(60, frame.rect.columns - 4);
  const box = center(frame.rect, width, rows + 4);
  paint(frame, box, { bg: C.bg });
  const inner = drawBox(frame.cells, box, {
    border: "double",
    style: frame.styles.style({ fg: C.accent }),
    title: ` LOAD SAMPLE into pad ${padName(state, state.cursor)} `,
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
  if (state.browseFiles.length === 0) {
    text(frame, inner.x, inner.y, "no .wav files in samples/ or recordings/", { fg: C.muted }, inner);
    return;
  }
  const start = Math.max(0, Math.min(state.browseCursor - Math.floor(rows / 2), state.browseFiles.length - rows));
  for (let i = 0; i < rows; i++) {
    const entry = state.browseFiles[start + i];
    if (!entry) break;
    const selected = start + i === state.browseCursor;
    const label = `${selected ? "▸" : " "} ${entry.label.padEnd(22)} ${entry.where}/`;
    text(
      frame,
      inner.x,
      inner.y + i,
      label.slice(0, width - 2),
      selected ? { fg: "#000000", bg: C.accent, bold: true } : { fg: C.text },
      inner,
    );
  }
  if (rows < inner.rows) {
    text(frame, inner.x, inner.y + inner.rows - 1, "↑↓ choose   enter load   esc cancel", { fg: C.faint }, inner);
  }
}

function drawPicker(state: State, frame: Frame): void {
  const maxList = Math.max(3, frame.rect.rows - 8);
  const rows = Math.min(Math.max(1, state.devices.length), maxList);
  const width = Math.min(56, frame.rect.columns - 4);
  const box = center(frame.rect, width, rows + 4);
  paint(frame, box, { bg: C.bg });
  const inner = drawBox(frame.cells, box, {
    border: "double",
    style: frame.styles.style({ fg: C.accent }),
    title: " INPUT ",
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
  if (state.loadingDevices) {
    text(frame, inner.x, inner.y, "listing audio devices…", { fg: C.muted }, inner);
    return;
  }
  if (state.devices.length === 0) {
    text(frame, inner.x, inner.y, "no audio devices found", { fg: C.muted }, inner);
    return;
  }
  const start = Math.max(0, Math.min(state.deviceCursor - Math.floor(rows / 2), state.devices.length - rows));
  for (let i = 0; i < rows; i++) {
    const device = state.devices[start + i];
    if (!device) break;
    const selected = start + i === state.deviceCursor;
    const current = device.index === state.inputIndex;
    const systemRow = device.index === -1;
    const loopTag = device.index >= 0 && isSystemName(device.name) ? "  🖥" : "";
    const label = `${selected ? "▸" : " "} ${systemRow ? "🖥 SYSTEM AUDIO — the computer's output" : `[${device.index}] ${device.name}${current ? "  ✓" : ""}${loopTag}`}`;
    text(
      frame,
      inner.x,
      inner.y + i,
      label.slice(0, width - 2),
      selected ? { fg: "#000000", bg: C.accent, bold: true } : systemRow ? { fg: C.play, bold: true } : { fg: C.text },
      inner,
    );
  }
  if (rows < inner.rows) {
    text(frame, inner.x, inner.y + inner.rows - 1, "↑↓ choose   enter select   esc cancel", { fg: C.faint }, inner);
  }
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/** Help-screen description of where the sound goes. */
function engineLine(): string {
  const st = link.status;
  if (!link.host) return "engine not started";
  if (link.fallback) {
    const why = link.host.sinkError ? ` (${link.host.sinkError.slice(0, 40)})` : "";
    return `no output sink${why} — afplay one-shots, no live tone controls`;
  }
  const latency = st ? ` · ~${st.latencyMs.toFixed(0)} ms latency` : "";
  return `${link.host.sinkKind} sink · engine ${link.host.mode}${latency}`;
}

/** Key and mouse handling, then the engine catches up with whatever changed. */
function onKey(state: State, key: Key): boolean {
  const pad = globalPad(state, state.cursor);
  const project = state.project;
  const before = { ...project.pads[pad] };
  const handled = handleKey(state, key);
  // Undo, redo and reload swap the whole project: those are not knob moves.
  if (state.project === project) automateChanges(state, pad, before);
  syncEngine(state);
  return handled;
}

async function main(): Promise<void> {
  if (SMOKE) {
    await smoke();
    return;
  }
  const state = makeState();
  setAudioErrorHandler((message) => {
    state.audioError = message;
    state.status = message;
    appRef?.redraw();
  });
  backend = audioBackend();
  link.onError = (message) => {
    state.status = message;
    appRef?.redraw();
  };
  link.onClick = playClick;
  const loaded = loadState(state);
  await link.start();
  syncEngine(state);
  if (link.fallback) {
    if (!backend.afplay) {
      state.audioError = "no audio output (no sink, afplay not found)";
      state.status = "NO SOUND: no output sink and afplay not found. Press ? for help.";
    } else {
      state.status = "no audio output sink — playing through afplay (trim/tune/level only). ? for help";
    }
  } else if (!backend.ffmpeg) {
    state.status = "note: ffmpeg not found — recording and non-WAV files need it";
  } else if (loaded) {
    state.status = "loaded state.json — F4 SEQ, F5 SONG · ? help";
  }
  state.intro = !state.introSeen;
  appRef = runApp({
    view: (frame) => view(state, frame),
    keys: (key) => onKey(state, key),
    mouse: true,
    heldKeys: true, // lets Note On know when a pad key is let go
  });
  // TERM_MPC_INPUT gives only an index; look the name up so labels and the
  // system-audio guidance know which device it is.
  if (state.inputIndex !== null && !state.inputName) {
    listAudioDevices().then((devices) => {
      const match = devices.find((d) => d.index === state.inputIndex);
      if (match) {
        state.inputName = match.name;
        appRef?.redraw();
      }
    });
  }
}

async function smoke(): Promise<void> {
  const state = makeState();
  await link.start({ mode: "inline", sink: "null", manual: true });
  syncEngine(state);
  if (process.env.TERM_MPC_INTRO === "1") state.intro = true;
  const cols = Number(process.env.TERM_MPC_COLS) || 100;
  const rows = Number(process.env.TERM_MPC_ROWS) || 40; // tall enough for the chassis (and its sliders)
  const app = createTestApp({
    view: (frame) => view(state, frame),
    keys: (key) => onKey(state, key),
    mouse: true,
    columns: cols,
    rows,
  });
  const host = link.host!;
  if (process.env.TERM_MPC_INTRO === "1") {
    if (process.env.TERM_MPC_DUMP_HELP) console.log(app.screen().join("\n") + "\n");
    app.press("x"); // dismiss the intro
  }
  if (process.env.TERM_MPC_BROWSE === "1") {
    app.press("o");
    app.settle();
    if (process.env.TERM_MPC_DUMP_HELP) console.log(app.screen().join("\n") + "\n");
    app.press("escape"); // close the browser
  }
  // Hardware numbering: z is pad 1, drawn bottom-left; 1 is pad 13, top-left.
  app.press("z");
  const zCursor = state.cursor;
  app.press("1"); // pad 13 (the kick in the default kit)
  const oneCursor = state.cursor;
  const padRect = (i: number): Rect | undefined =>
    state.deviceHits.find((h) => h.id === `pad:${i}`)?.rect ?? state.padHits.find((h) => h.pad === i);
  const p1 = padRect(0);
  const p13 = padRect(12);
  const numbering = zCursor === 0 && oneCursor === 12 && !!p1 && !!p13 && p1.y > p13.y && p1.x === p13.x;
  // Engine round trip: the hit is a sounding voice with signal once rendered.
  host.render(512);
  const engineStatus = host.status.voices > 0 && host.status.peakL > 0 && host.status.sink === "null";
  app.press("f2"); // CHOP
  app.press("l"); // regions
  const chopScreen = app.screen().join("\n");
  app.press("f1"); // back to SAMPLE
  app.press("f4"); // SEQ
  app.press("enter"); // toggle a step
  app.press("."); // step cursor
  app.press("-"); // seq 1 -> wraps to 8
  app.press("=");
  const stepEvent = state.project.sequences[0].events.some((e) => e.pad === 12 && e.tick === 0);
  // The engine's sequencer: arm, play, hit a pad one beat in, and the hit comes back as an event.
  app.press("ctrl+r"); // SEQ RECORD arms
  host.render(256);
  const armed = host.status.armed && !host.status.playing;
  app.press("space"); // PLAY starts recording
  host.render(22050); // one beat at 120 BPM
  mirrorTransport(state);
  const playhead = state.playing && state.step === 4 && host.status.recording;
  app.press("z"); // pad 1
  host.render(256);
  app.settle();
  const recorded = curSequence(state).events.some((e) => e.pad === 0 && Math.abs(e.tick - 960) <= 12 && e.vel === 100);
  const seqScreen = app.screen().join("\n");
  app.press("space"); // stop
  host.render(256);
  mirrorTransport(state);
  const transport = armed && playhead && recorded && !state.playing && !host.status.playing;
  if (!transport) console.log("transport:", { armed, playhead, recorded, step: state.step });
  app.press("f5"); // SONG
  app.press("right"); // pick SEQ 2, which now holds the recorded hit
  app.press("enter"); // add it
  app.press("enter"); // and again, after it
  const songScreen = app.screen().join("\n");
  app.press("ctrl+n"); // export the song as a new sequence
  const free = state.project.sequences.findIndex((s, i) => i > 1 && s.events.length > 0);
  const songSeq = state.project.song.join() === "1,1" && free >= 0 && state.project.sequences[free].bars === 2 * state.project.sequences[1].bars;
  app.press("ctrl+x"); // export the song as audio (offline render in a worker)
  for (let i = 0; i < 100 && !/exported|failed/.test(state.status); i++) await new Promise((r) => setTimeout(r, 50));
  const exported = /song exported to .*\.wav/.test(state.status) && readdirSync(RECORD_DIR).some((f) => f.startsWith("song-"));
  if (!songSeq || !exported) console.log("song export:", { songSeq, exported, status: state.status });
  app.press("f3"); // RECORD
  app.press("ctrl+t"); // input self-test (no-op in smoke)
  app.press("i"); // input picker — first row is SYSTEM AUDIO
  app.press("enter"); // choose SYSTEM → resolves to a loopback device
  app.press("enter"); // record into the selected pad (smoke-blocked)
  const recScreen = app.screen().join("\n");
  if (process.env.TERM_MPC_DUMP) {
    const which = process.env.TERM_MPC_DUMP.split(",");
    for (const [name, value] of [
      ["chop", chopScreen],
      ["seq", seqScreen],
      ["song", songScreen],
      ["record", recScreen],
    ] as const) {
      if (which.includes(name)) console.log(`===== ${name.toUpperCase()} =====\n${value}\n`);
    }
  }
  app.press("f1");
  // --- drag test: press inside K1's track and drag to the far end ---
  let dragFlag = false;
  const knobRect = state.deviceHits.find((h) => h.id === "knob0")?.rect;
  if (knobRect) {
    const cur = padAt(state, state.cursor);
    const before = cur.start;
    const cy = knobRect.y + 1;
    const x1 = knobRect.x + 1;
    const x2 = knobRect.x + knobRect.columns - 2;
    app.input(`\x1b[<0;${x1 + 1};${cy + 1} M`); // press
    app.input(`\x1b[<32;${x2 + 1};${cy + 1} M`); // drag to the end
    app.input(`\x1b[<0;${x2 + 1};${cy + 1} m`); // release
    app.settle();
    dragFlag = cur.start > before + 0.05;
    cur.start = 0; // leave the kit clean for the rest of the run
  }
  app.press("tab");
  app.press("]");
  app.press("p"); // knob page
  app.press("?");
  const help = app.screen().join("\n");
  if (process.env.TERM_MPC_DUMP_HELP) console.log(help + "\n");
  app.press("x");
  const loc = app.find("KICK") ?? app.find("SNARE");
  if (loc) app.click(loc.x + 2, loc.y);
  app.press("h"); // note on for the selected pad
  const noteOnFlag = padAt(state, state.cursor).noteOn;
  app.press("u"); // reverse
  const reverseFlag = padAt(state, state.cursor).reverse;
  const screen = app.screen();
  console.log(screen.join("\n"));
  const joined = screen.join("\n");
  app.press("6"); // 16 Levels: one source sample ramped across the pads
  const sixteenFlag = state.project.sixteenLevels.on;
  if (process.env.TERM_MPC_SIXTEEN === "1") console.log(app.screen().join("\n") + "\n");
  app.press("6");
  // PAD BANK: k steps A -> B; bank B starts empty; SHIFT+bank goes back.
  app.press("k");
  const bankB = state.bank === 1 && app.screen().join("\n").includes("BANK B");
  app.press("z");
  const bPad = globalPad(state, state.cursor);
  host.render(512);
  const emptyBank = bPad === 16 && padAt(state, 0).sample === null;
  for (let i = 0; i < 7; i++) app.press("k");
  const bankWrap = state.bank === 0;
  // Less-travelled edits: none may throw, and undo/redo round-trips the project.
  app.press("1");
  app.press("f4");
  for (let k = 0; k < 3; k++) app.press("tab"), app.press("["); // BPM, swing, length
  const edited = state.project.bpm === 119 && curSequence(state).bars === 1;
  app.press("enter"); // a step to clear
  app.press("delete"); // clear the sequence
  const cleared = curSequence(state).events.length === 0;
  app.press("ctrl+z");
  const undone = curSequence(state).events.length > 0;
  app.press("ctrl+y");
  app.press("f1");
  app.press("n"); // next library sound
  app.press("backspace"); // reset pad
  app.press("m");
  app.press("t");
  app.press("t");
  app.press("f3");
  app.press("l");
  app.press("f1");
  app.press("6");
  app.press("tab");
  app.press("]");
  app.press("6");
  // Metronome while playing, chop by threshold, song erase, a browsed file.
  app.press("f4");
  app.press("space");
  app.settle();
  app.press("space");
  app.press("f2");
  app.press("]"); // K1 TYPE: regions -> threshold
  app.press("tab");
  app.press("]"); // K2: threshold up
  const thresholdChop = state.chopType === "threshold";
  app.press("f5");
  app.press("enter");
  app.press("backspace");
  app.press("delete");
  const songCleared = state.project.song.length === 0;
  app.press("f1");
  app.press("o");
  app.press("down");
  app.press("enter");
  const browsed = padAt(state, state.cursor).sample !== null && state.project.library.length >= 4;
  // The LEVEL fader and MAIN volume follow a drag.
  let sliders = true;
  for (const id of ["fader", "mainvolume"]) {
    const r = state.deviceHits.find((h) => h.id === id)?.rect;
    if (!r) continue; // the compact layout has no sliders
    const before = id === "fader" ? padAt(state, state.cursor).volumeDb : state.project.mainVolume;
    app.input(`\x1b[<0;${r.x + 2};${r.y + r.rows} M`);
    app.input(`\x1b[<0;${r.x + 2};${r.y + r.rows} m`);
    app.settle();
    const now = id === "fader" ? padAt(state, state.cursor).volumeDb : state.project.mainVolume;
    sliders &&= now !== before;
  }
  state.project.mainVolume = 1;
  host.render(512);
  const extras =
    edited &&
    cleared &&
    undone &&
    state.project.metronome === "on" &&
    state.project.record.length === "seq" &&
    thresholdChop &&
    songCleared &&
    browsed &&
    sliders;
  if (!extras) console.log("extras:", { edited, cleared, undone, thresholdChop, songCleared, browsed, sliders });
  const found = {
    title: joined.includes("term-mpc"),
    modes: joined.includes("SAMPLE") && joined.includes("SEQ") && joined.includes("CHOP"),
    waveform: chopScreen.includes("slices"),
    seq: seqScreen.includes("steps") && stepEvent,
    transport,
    song: songScreen.includes("parts") && songSeq && exported,
    record: recScreen.includes("record"),
    system: recScreen.includes("system"),
    noteOn: noteOnFlag,
    reverse: reverseFlag,
    sixteen: sixteenFlag,
    drag: dragFlag,
    help: help.includes("HELP"),
    pads: joined.includes("KICK"),
    numbering,
    engine: engineStatus,
    banks: bankB && emptyBank && bankWrap,
    extras,
  };
  await link.close();
  console.log("SMOKE:", JSON.stringify(found));
  if (!Object.values(found).every(Boolean)) process.exitCode = 1;
}

void main();
