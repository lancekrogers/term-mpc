// term-mpc: a terminal implementation of the Akai MPC Sample workflow.
//
// The interface mirrors the hardware (per the official MPC Sample User Guide):
//   F1 SAMPLE  - pads trigger, screen shows the pad's waveform, knobs trim it
//   F2 CHOP    - the selected pad's sample is sliced, the 16 pads become slices
//   F3 RECORD  - tap a pad to record audio into it from an input device
//   F4 SEQ     - 16 tracks x steps sequencer, sequences are the building blocks
//   F5 SONG    - a list of sequences; play the chain
//
// Pads are always visible and (except in RECORD mode) always playable.
// Audio: afplay one-shots; START/FILTER segments pre-rendered via ffmpeg.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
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
import { audioBackend, cutoffOf, playFile, rateOf, setAudioErrorHandler, triggerSample, type PadSound } from "./audio.ts";
import { drawDevice, type Control, type DeviceModel, type PadCell } from "./device.ts";
import { listAudioDevices, startRecording, type AudioDevice, type Recording } from "./sampler.ts";
import { loadWav, type Sample } from "./wav.ts";

const SAMPLE_DIR = join(import.meta.dirname, "..", "samples");
const PROJECT_ROOT = join(import.meta.dirname, "..");
const RECORD_DIR = process.env.TERM_MPC_RECORD_DIR ?? join(PROJECT_ROOT, "recordings");
const STATE_PATH = process.env.TERM_MPC_STATE ?? join(PROJECT_ROOT, "state.json");
const SAMPLE_FILES = ["kick.wav", "snare.wav", "hihat.wav", "clap.wav"];
const SMOKE = process.env.TERM_MPC_SMOKE === "1";

const ROWS = 4;
const COLS = 4;
const PADS = ROWS * COLS;
const MAX_STEPS = 32;
const SEQS = 8;
const PATTERN_LENGTHS = [4, 8, 16, 32];
const SWINGS = [0, 0.2, 0.4, 0.6];
const REGION_COUNTS = [4, 8, 16];
const PAD_KEYS = "1234qwerasdfzxcv"; // 4x4 grid, left-to-right, top-to-bottom

const MODES = [
  { id: "sample", key: "f1", label: "SAMPLE" },
  { id: "chop", key: "f2", label: "CHOP" },
  { id: "record", key: "f3", label: "RECORD" },
  { id: "seq", key: "f4", label: "SEQ" },
  { id: "song", key: "f5", label: "SONG" },
] as const;
type Mode = (typeof MODES)[number]["id"];

const SAMPLE_COLORS: Record<string, string> = {
  "kick.wav": "#ff6b6b",
  "snare.wav": "#ffd166",
  "hihat.wav": "#4dd0e1",
  "clap.wav": "#c77dff",
  "tick.wav": "#9fe870",
};
const PALETTE = ["#ff6b6b", "#ffd166", "#4dd0e1", "#c77dff", "#9fe870", "#ff9f6b", "#6ba7ff", "#ff6bd6"];

const C = {
  bg: "#0e0f12",
  panel: "#15171c",
  line: "#3a3d45",
  text: "#d7dae0",
  muted: "#7c828e",
  faint: "#4a4e57",
  accent: "#ffb454",
  play: "#7cfc9a",
  rec: "#ff5c5c",
  slice: "#ffe066",
  selected: "#ffffff",
};

const samples: Sample[] = SAMPLE_FILES.map((f) => loadWav(join(SAMPLE_DIR, f))).filter(
  (s): s is Sample => s !== null,
);
const metroSample = loadWav(join(SAMPLE_DIR, "tick.wav"));

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clampI = (v: number, hi: number) => Math.min(hi, Math.max(0, v));

interface Kit {
  /** Sample index per pad (global across sequences). */
  pads: number[];
  start: number[];
  end: number[];
  tune: number[];
  filter: number[];
  level: number[];
  mute: boolean[];
}

interface Snapshot {
  kit: Kit;
  patterns: boolean[][][];
}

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
  /** Selected pad (0..15). In CHOP mode this is also the selected slice. */
  cursor: number;
  kit: Kit;
  /** [sequence][pad][step]. */
  patterns: boolean[][][];
  curSeq: number;
  stepCursor: number;
  // transport
  bpm: number;
  taps: number[];
  playing: boolean;
  playChain: boolean;
  seqRecord: boolean;
  metronome: boolean;
  swing: number;
  patternLen: number;
  playStart: number;
  nextStepAt: number;
  step: number;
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
  recLength: "free" | "seq";
  inputIndex: number | null;
  inputName: string;
  devices: AudioDevice[];
  picking: boolean;
  pickMode: "record" | "choose";
  deviceCursor: number;
  loadingDevices: boolean;
  // song
  chain: number[];
  seqSel: number;
  songCursor: number;
  songPos: number;
  // ui
  knobPage: number;
  knobSel: number;
  help: boolean;
  status: string;
  undo: Snapshot[];
  redo: Snapshot[];
  flash: Spring[];
  padHits: HitRect[];
  modeHits: HitRect[];
  deviceHits: Control[];
  shift: boolean;
  muteMode: boolean;
  // onboarding + diagnostics
  intro: boolean;
  introSeen: boolean;
  audioError: string | null;
  // sample browser
  browsing: boolean;
  browseFiles: BrowseEntry[];
  browseCursor: number;
}

function makeState(): State {
  const n = Math.max(1, samples.length);
  const kit: Kit = {
    pads: Array.from({ length: PADS }, (_, i) => i % n),
    start: new Array<number>(PADS).fill(0),
    end: new Array<number>(PADS).fill(1),
    tune: new Array<number>(PADS).fill(0.5),
    filter: new Array<number>(PADS).fill(1),
    level: new Array<number>(PADS).fill(1),
    mute: new Array<boolean>(PADS).fill(false),
  };
  const patterns = Array.from({ length: SEQS }, () =>
    Array.from({ length: PADS }, () => new Array<boolean>(MAX_STEPS).fill(false)),
  );
  return {
    mode: "sample",
    cursor: 0,
    kit,
    patterns,
    curSeq: 0,
    stepCursor: 0,
    bpm: 120,
    taps: [],
    playing: false,
    playChain: false,
    seqRecord: false,
    metronome: false,
    swing: 0,
    patternLen: 16,
    playStart: -1,
    nextStepAt: 0,
    step: -1,
    chopSource: 0,
    chopType: "regions",
    regions: 8,
    threshold: 0.4,
    slices: [0, 1],
    sampling: null,
    samplingStart: 0,
    samplingTimer: null,
    recPad: 0,
    recLength: "free",
    inputIndex: envInputIndex(),
    inputName: "",
    devices: [],
    picking: false,
    pickMode: "choose",
    deviceCursor: 0,
    loadingDevices: false,
    chain: [],
    seqSel: 0,
    songCursor: 0,
    songPos: 0,
    knobPage: 0,
    knobSel: 0,
    help: false,
    status: "F1-F5 switch modes · space play · ? help",
    undo: [],
    redo: [],
    flash: Array.from({ length: PADS }, () => createSpring(0, { stiffness: 320, damping: 26 })),
    padHits: [],
    modeHits: [],
    deviceHits: [],
    shift: false,
    muteMode: false,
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
const onAudioReady = () => appRef?.redraw();

function sampleOf(state: State, pad: number): Sample | undefined {
  return samples[state.kit.pads[pad]];
}

function colorOf(sample: Sample | undefined): string {
  if (!sample) return C.muted;
  if (SAMPLE_COLORS[sample.name]) return SAMPLE_COLORS[sample.name];
  let h = 0;
  for (let i = 0; i < sample.name.length; i++) h = (h * 31 + sample.name.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function soundOf(state: State, pad: number): PadSound {
  const k = state.kit;
  return { start: k.start[pad], end: k.end[pad], tune: k.tune[pad], filter: k.filter[pad], level: k.level[pad] };
}

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

function snapshot(state: State): Snapshot {
  return {
    kit: {
      pads: [...state.kit.pads],
      start: [...state.kit.start],
      end: [...state.kit.end],
      tune: [...state.kit.tune],
      filter: [...state.kit.filter],
      level: [...state.kit.level],
      mute: [...state.kit.mute],
    },
    patterns: state.patterns.map((seq) => seq.map((pad) => [...pad])),
  };
}

function restore(state: State, snap: Snapshot): void {
  state.kit = {
    pads: [...snap.kit.pads],
    start: [...snap.kit.start],
    end: [...snap.kit.end],
    tune: [...snap.kit.tune],
    filter: [...snap.kit.filter],
    level: [...snap.kit.level],
    mute: [...snap.kit.mute],
  };
  state.patterns = snap.patterns.map((seq) => seq.map((pad) => [...pad]));
}

function pushUndo(state: State): void {
  state.undo.push(snapshot(state));
  if (state.undo.length > 64) state.undo.shift();
  state.redo = [];
}

function doUndo(state: State): void {
  const prev = state.undo.pop();
  if (!prev) {
    state.status = "nothing to undo";
    return;
  }
  state.redo.push(snapshot(state));
  restore(state, prev);
  state.status = "undo";
}

function doRedo(state: State): void {
  const next = state.redo.pop();
  if (!next) {
    state.status = "nothing to redo";
    return;
  }
  state.undo.push(snapshot(state));
  restore(state, next);
  state.status = "redo";
}

// ---------------------------------------------------------------------------
// Playback / transport
// ---------------------------------------------------------------------------

function fire(state: State, pad: number, select: boolean, silent = false): void {
  if (select) state.cursor = pad;
  const sample = sampleOf(state, pad);
  if (!sample) return;
  state.flash[pad].set(1);
  state.flash[pad].to(0);
  if (!SMOKE) triggerSample(sample, soundOf(state, pad), onAudioReady);
  if (silent) return;
  state.status = `▸ pad ${pad + 1}  ${sample.name}`;
  if (state.seqRecord && state.playing && state.step >= 0) {
    state.patterns[state.curSeq][pad][state.step] = true;
  }
}

/** CHOP mode: pads trigger slices of the source sample. */
function fireSlice(state: State, pad: number): void {
  const count = state.slices.length - 1;
  const source = state.chopSource;
  if (count < 1 || pad >= count) {
    fire(state, pad, true); // beyond the last slice: play the whole sample
    return;
  }
  state.cursor = pad;
  const sample = sampleOf(state, source);
  if (!sample) return;
  state.flash[pad].set(1);
  state.flash[pad].to(0);
  const k = state.kit;
  const base = k.start[source];
  const window = Math.max(0.02, k.end[source] - base);
  const snd: PadSound = {
    start: base + state.slices[pad] * window,
    end: base + state.slices[pad + 1] * window,
    tune: k.tune[source],
    filter: k.filter[source],
    level: k.level[source],
  };
  if (!SMOKE) triggerSample(sample, snd, onAudioReady);
  state.status = `▸ slice ${pad + 1}/${count}  (${sample.name})`;
}

function playClick(accent: boolean): void {
  if (SMOKE || !metroSample) return;
  playFile(metroSample.path, metroSample.gain * (accent ? 1 : 0.55), metroSample.duration);
}

function fireStep(state: State, step: number): void {
  const pattern = state.patterns[state.curSeq];
  for (let pad = 0; pad < PADS; pad++) {
    if (pattern[pad][step] && !state.kit.mute[pad]) fire(state, pad, false, true);
  }
  if (state.metronome && step % 4 === 0) playClick(step === 0);
}

function advanceTransport(state: State, frame: Frame): void {
  if (!state.playing) return;
  frame.animate();
  if (state.playStart < 0) {
    state.playStart = frame.time;
    state.nextStepAt = frame.time;
    state.step = -1;
  }
  const stepMs = 60000 / state.bpm / 4;
  let guard = 0;
  while (frame.time >= state.nextStepAt && guard++ < 8) {
    const prev = state.step;
    const next = (prev + 1) % state.patternLen;
    if (next === 0 && prev === state.patternLen - 1 && state.playChain && state.chain.length > 1) {
      state.songPos = (state.songPos + 1) % state.chain.length;
      state.curSeq = state.chain[state.songPos];
      state.stepCursor = Math.min(state.stepCursor, state.patternLen - 1);
    }
    state.step = next;
    fireStep(state, next);
    state.nextStepAt += stepMs * (next % 2 === 0 ? 1 + state.swing : 1 - state.swing);
  }
  if (state.nextStepAt < frame.time - stepMs * 4) state.nextStepAt = frame.time;
}

function togglePlay(state: State): void {
  if (state.playing) {
    state.playing = false;
    state.playStart = -1;
    state.step = -1;
    state.status = "■ stop";
    return;
  }
  if (state.mode === "song") {
    if (state.chain.length === 0) {
      state.status = "song is empty — enter adds a sequence";
      return;
    }
    state.playChain = true;
    state.songPos = clampI(state.songCursor, state.chain.length - 1);
    state.curSeq = state.chain[state.songPos];
  } else {
    state.playChain = false;
  }
  state.playing = true;
  state.playStart = -1;
  state.step = -1;
  state.status = state.playChain ? "▶ song" : `▶ SEQ ${state.curSeq + 1}`;
}

function toggleSeqRecord(state: State): void {
  if (state.seqRecord) {
    state.seqRecord = false;
    state.status = "record off";
    return;
  }
  pushUndo(state); // one snapshot covers the take
  state.seqRecord = true;
  if (!state.playing) {
    state.playChain = false;
    state.playing = true;
    state.playStart = -1;
    state.step = -1;
  }
  state.status = "● recording SEQ — play pads";
}

function moveCursor(state: State, dr: number, dc: number): void {
  const r = (Math.floor(state.cursor / COLS) + dr + ROWS) % ROWS;
  const c = ((state.cursor % COLS) + dc + COLS) % COLS;
  state.cursor = r * COLS + c;
  const sample = sampleOf(state, state.cursor);
  state.status = `pad ${state.cursor + 1}  ${sample?.name ?? ""}`;
}

function switchSeq(state: State, seq: number): void {
  state.curSeq = clampI(seq, SEQS - 1);
  state.status = `SEQ ${state.curSeq + 1}`;
}

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

function setMode(state: State, mode: Mode): void {
  if (state.mode === mode) return;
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

function computeSlices(state: State): void {
  if (state.chopType === "regions") {
    state.slices = Array.from({ length: state.regions + 1 }, (_, i) => i / state.regions);
    return;
  }
  const sample = sampleOf(state, state.chopSource);
  if (!sample) {
    state.slices = [0, 1];
    return;
  }
  const k = state.kit;
  const base = k.start[state.chopSource];
  const window = Math.max(0.05, k.end[state.chopSource] - base);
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
  return (state.patternLen * 60) / state.bpm / 4;
}

function openPicker(state: State, mode: "record" | "choose"): void {
  state.picking = true;
  state.pickMode = mode;
  state.deviceCursor = 0;
  if (SMOKE) {
    state.devices = [{ index: 0, name: "smoke device" }];
    state.loadingDevices = false;
    return;
  }
  state.devices = [];
  state.loadingDevices = true;
  listAudioDevices().then((devices) => {
    state.devices = devices;
    state.loadingDevices = false;
    const at = devices.findIndex((d) => d.index === state.inputIndex);
    state.deviceCursor = at >= 0 ? at : 0;
    appRef?.redraw();
  });
}

function chooseDevice(state: State): void {
  const device = state.devices[state.deviceCursor];
  if (!device) return;
  state.inputIndex = device.index;
  state.inputName = device.name;
  state.picking = false;
  if (state.pickMode === "record") {
    state.status = `input: [${device.index}] ${device.name} — tap a pad to record`;
  } else {
    state.status = `input: [${device.index}] ${device.name}`;
  }
}

function handlePickerKey(state: State, key: Key): boolean {
  const count = Math.max(1, state.devices.length);
  if (key.name === "escape") state.picking = false;
  else if (key.name === "up") state.deviceCursor = (state.deviceCursor + count - 1) % count;
  else if (key.name === "down") state.deviceCursor = (state.deviceCursor + 1) % count;
  else if (key.name === "enter") chooseDevice(state);
  return true;
}

function recordTap(state: State, pad: number): void {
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
  const max = state.recLength === "seq" ? Math.min(30, Math.max(2, seqSeconds(state))) : 30;
  state.sampling = startRecording(path, state.inputIndex, max + 3);
  state.samplingStart = Date.now();
  state.recPad = pad;
  state.status = `● recording pad ${pad + 1} — tap it again to stop`;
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
    if (s) {
      samples.push(s);
      state.kit.pads[recPad] = samples.length - 1;
      const rel = relative(PROJECT_ROOT, rec.path);
      const silent = Math.max(...s.peaks) < 0.01;
      if (silent) {
        state.status = `recorded pad ${recPad + 1} — silent, try another input (i) · ${rel}`;
      } else if (s.duration < elapsed * 0.45) {
        state.status = `pad ${recPad + 1}: only ${s.duration.toFixed(2)}s of ${elapsed.toFixed(1)}s captured — check the input (i)`;
      } else {
        state.status = `recorded → pad ${recPad + 1} · ${s.duration.toFixed(2)}s @${s.sampleRate}Hz · ${rel}`;
      }
    } else {
      state.status = `record failed: ${res.error ?? "unknown"} (i to pick input)`;
    }
    appRef?.redraw();
    then?.();
  });
}

// ---------------------------------------------------------------------------
// Song
// ---------------------------------------------------------------------------

function songInsert(state: State): void {
  if (state.chain.length >= 16) {
    state.status = "song is full (16 parts)";
    return;
  }
  state.chain.splice(state.songCursor, 0, state.curSeq);
  state.songCursor++;
  state.status = `song: ${state.chain.map((s) => s + 1).join(" → ")}`;
}

function songRemove(state: State): void {
  if (state.chain.length === 0) return;
  state.chain.splice(state.songCursor, 1);
  state.songCursor = clampI(state.songCursor, Math.max(0, state.chain.length - 1));
  state.status = `song: ${state.chain.length} parts`;
}

function seqHasNotes(state: State, seq: number): boolean {
  return state.patterns[seq].some((pad) => pad.some(Boolean));
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

function toggleStep(state: State): void {
  pushUndo(state);
  const pad = state.cursor;
  const next = !state.patterns[state.curSeq][pad][state.stepCursor];
  state.patterns[state.curSeq][pad][state.stepCursor] = next;
  state.status = `SEQ ${state.curSeq + 1} pad ${pad + 1} step ${state.stepCursor + 1}: ${next ? "on" : "off"}`;
}

function moveStep(state: State, delta: number): void {
  state.stepCursor = (state.stepCursor + delta + state.patternLen) % state.patternLen;
  state.status = `step ${state.stepCursor + 1}/${state.patternLen}`;
}

function clearPadPattern(state: State): void {
  pushUndo(state);
  state.patterns[state.curSeq][state.cursor].fill(false);
  state.status = `SEQ ${state.curSeq + 1} pad ${state.cursor + 1} cleared`;
}

function clearSequence(state: State): void {
  pushUndo(state);
  for (let pad = 0; pad < PADS; pad++) state.patterns[state.curSeq][pad].fill(false);
  state.status = `SEQ ${state.curSeq + 1} cleared`;
}

function resetPad(state: State): void {
  pushUndo(state);
  const p = state.cursor;
  state.kit.start[p] = 0;
  state.kit.end[p] = 1;
  state.kit.tune[p] = 0.5;
  state.kit.filter[p] = 1;
  state.kit.level[p] = 1;
  state.status = `pad ${p + 1} reset`;
}

function toggleMute(state: State): void {
  const p = state.cursor;
  state.kit.mute[p] = !state.kit.mute[p];
  state.status = `pad ${p + 1} ${state.kit.mute[p] ? "muted" : "unmuted"}`;
}

function cyclePadSample(state: State): void {
  if (samples.length < 2) return;
  pushUndo(state);
  const p = state.cursor;
  state.kit.pads[p] = (state.kit.pads[p] + 1) % samples.length;
  state.status = `pad ${p + 1} → ${samples[state.kit.pads[p]].name}`;
}

function cyclePatternLen(state: State): void {
  const i = PATTERN_LENGTHS.indexOf(state.patternLen);
  state.patternLen = PATTERN_LENGTHS[(i + 1) % PATTERN_LENGTHS.length];
  state.stepCursor = Math.min(state.stepCursor, state.patternLen - 1);
  state.status = `length ${state.patternLen} steps`;
}

function cycleSwing(state: State): void {
  const i = SWINGS.indexOf(state.swing);
  state.swing = SWINGS[(i + 1) % SWINGS.length];
  state.status = `swing ${Math.round(state.swing * 100)}%`;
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
  state.bpm = clamp(Math.round(60000 / avg), 40, 240);
  state.status = `tap tempo: ${state.bpm} BPM`;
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
  /** 0..1 for the meter. */
  meter: number;
  apply: (dir: number) => void;
}
interface KnobPage {
  title: string;
  knobs: KnobDef[];
}

function knobPages(state: State): KnobPage[] {
  const k = state.kit;
  const p = state.cursor;
  if (state.mode === "chop") {
    if (state.slices.length < 2) computeSlices(state);
    const src = state.chopSource;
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
            display:
              state.chopType === "regions"
                ? `${state.regions} slices`
                : `${Math.round(state.threshold * 100)}%`,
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
          {
            label: "TUNE",
            display: `${rateOf(k.tune[src]).toFixed(2)}x`,
            meter: k.tune[src],
            apply: (d) => {
              k.tune[src] = clamp(k.tune[src] + d * 0.05, 0, 1);
              state.status = `tune ${rateOf(k.tune[src]).toFixed(2)}x`;
            },
          },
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
            display: state.bpm.toFixed(0),
            meter: clamp((state.bpm - 40) / 200, 0, 1),
            apply: (d) => {
              state.bpm = clamp(state.bpm + d, 40, 240);
              state.status = `BPM ${state.bpm}`;
            },
          },
          {
            label: "SWING",
            display: `${Math.round(state.swing * 100)}%`,
            meter: state.swing / 0.6,
            apply: (d) => {
              state.swing = clamp(state.swing + d * 0.1, 0, 0.6);
              state.status = `swing ${Math.round(state.swing * 100)}%`;
            },
          },
          {
            label: "LENGTH",
            display: `${state.patternLen} steps`,
            meter: PATTERN_LENGTHS.indexOf(state.patternLen) / Math.max(1, PATTERN_LENGTHS.length - 1),
            apply: (d) => {
              const i = clampI(PATTERN_LENGTHS.indexOf(state.patternLen) + (d > 0 ? 1 : -1), PATTERN_LENGTHS.length - 1);
              state.patternLen = PATTERN_LENGTHS[i];
              state.stepCursor = Math.min(state.stepCursor, state.patternLen - 1);
              state.status = `length ${state.patternLen} steps`;
            },
          },
        ],
      },
    ];
  }
  if (state.mode === "record") {
    return [
      {
        title: "RECORD",
        knobs: [
          {
            label: "LENGTH",
            display: state.recLength === "free" ? "FREE" : "SEQ",
            meter: state.recLength === "free" ? 0.5 : 1,
            apply: () => {
              state.recLength = state.recLength === "free" ? "seq" : "free";
              state.status = `length: ${
                state.recLength === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE"
              }`;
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
          display: pct(k.start[p]),
          meter: k.start[p],
          apply: (d) => {
            k.start[p] = clamp(k.start[p] + d * 0.02, 0, k.end[p] - 0.03);
            state.status = `start ${pct(k.start[p])}`;
          },
        },
        {
          label: "END",
          display: pct(k.end[p]),
          meter: k.end[p],
          apply: (d) => {
            k.end[p] = clamp(k.end[p] + d * 0.02, k.start[p] + 0.03, 1);
            state.status = `end ${pct(k.end[p])}`;
          },
        },
        {
          label: "TUNE",
          display: `${rateOf(k.tune[p]).toFixed(2)}x`,
          meter: k.tune[p],
          apply: (d) => {
            k.tune[p] = clamp(k.tune[p] + d * 0.05, 0, 1);
            state.status = `tune ${rateOf(k.tune[p]).toFixed(2)}x`;
          },
        },
      ],
    },
    {
      title: "FX",
      knobs: [
        {
          label: "FILTER",
          display: cutoffOf(k.filter[p]) ? `${cutoffOf(k.filter[p])}` : "open",
          meter: k.filter[p],
          apply: (d) => {
            k.filter[p] = clamp(k.filter[p] + d * 0.05, 0, 1);
            const hz = cutoffOf(k.filter[p]);
            state.status = `filter ${hz ? hz + "Hz" : "open"}`;
          },
        },
        {
          label: "LEVEL",
          display: pct(k.level[p]),
          meter: k.level[p],
          apply: (d) => {
            k.level[p] = clamp(k.level[p] + d * 0.05, 0.05, 1);
            state.status = `level ${pct(k.level[p])}`;
          },
        },
        {
          label: "SWING",
          display: `${Math.round(state.swing * 100)}%`,
          meter: state.swing / 0.6,
          apply: (d) => {
            state.swing = clamp(state.swing + d * 0.1, 0, 0.6);
            state.status = `swing ${Math.round(state.swing * 100)}%`;
          },
        },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// Save / load
// ---------------------------------------------------------------------------

function sanitizeRow(raw: unknown, value: number, clampTo?: [number, number]): number[] | null {
  if (!Array.isArray(raw) || raw.length !== PADS) return null;
  return raw.map((v) =>
    typeof v === "number" && Number.isFinite(v)
      ? clampTo
        ? clamp(v, clampTo[0], clampTo[1])
        : v
      : value,
  );
}

function sanitizeBoolRow(raw: unknown): boolean[] | null {
  if (!Array.isArray(raw) || raw.length !== PADS) return null;
  return raw.map(Boolean);
}

function sanitizePatterns(raw: unknown): boolean[][][] | null {
  if (!Array.isArray(raw)) return null;
  const out: boolean[][][] = Array.from({ length: SEQS }, () =>
    Array.from({ length: PADS }, () => new Array<boolean>(MAX_STEPS).fill(false)),
  );
  for (let s = 0; s < Math.min(raw.length, SEQS); s++) {
    const seq = raw[s];
    if (!Array.isArray(seq) || seq.length !== PADS) continue;
    for (let p = 0; p < PADS; p++) {
      const pad = seq[p];
      if (!Array.isArray(pad)) continue;
      for (let i = 0; i < Math.min(pad.length, MAX_STEPS); i++) out[s][p][i] = Boolean(pad[i]);
    }
  }
  return out;
}

function rebuildLibrary(raw: unknown): void {
  if (!Array.isArray(raw)) return;
  const loaded: Sample[] = [];
  for (const p of raw) {
    if (typeof p !== "string") continue;
    const full = isAbsolute(p) ? p : join(PROJECT_ROOT, p);
    loaded.push(loadWav(full) ?? samples[0] ?? metroSample ?? ({} as Sample));
  }
  if (loaded.length) samples.splice(0, samples.length, ...loaded);
}

function saveState(state: State): void {
  if (SMOKE) return;
  try {
    writeFileSync(
      STATE_PATH,
      JSON.stringify({
        version: 2,
        bpm: state.bpm,
        swing: state.swing,
        metronome: state.metronome,
        patternLen: state.patternLen,
        curSeq: state.curSeq,
        chain: state.chain,
        recLength: state.recLength,
        chopType: state.chopType,
        regions: state.regions,
        threshold: state.threshold,
        inputIndex: state.inputIndex,
        inputName: state.inputName,
        introSeen: state.introSeen,
        kit: state.kit,
        patterns: state.patterns,
        library: samples.map((s) => (s.path ? relative(PROJECT_ROOT, s.path) : s.name)),
      }),
    );
  } catch {
    /* ignore */
  }
}

function loadState(state: State): boolean {
  if (!existsSync(STATE_PATH)) return false;
  try {
    const raw = JSON.parse(readFileSync(STATE_PATH, "utf8")) as Record<string, unknown>;
    rebuildLibrary(raw.library);
    if (typeof raw.bpm === "number") state.bpm = clamp(Math.round(raw.bpm), 40, 240);
    if (typeof raw.swing === "number" && SWINGS.includes(raw.swing)) state.swing = raw.swing;
    if (typeof raw.metronome === "boolean") state.metronome = raw.metronome;
    if (typeof raw.patternLen === "number" && PATTERN_LENGTHS.includes(raw.patternLen)) {
      state.patternLen = raw.patternLen;
    }
    if (typeof raw.curSeq === "number") state.curSeq = clampI(raw.curSeq, SEQS - 1);
    if (Array.isArray(raw.chain)) {
      const chain = raw.chain.filter((b): b is number => typeof b === "number" && b >= 0 && b < SEQS);
      if (chain.length) state.chain = chain;
    }
    if (raw.recLength === "free" || raw.recLength === "seq") state.recLength = raw.recLength;
    if (raw.chopType === "regions" || raw.chopType === "threshold") state.chopType = raw.chopType;
    if (typeof raw.regions === "number" && REGION_COUNTS.includes(raw.regions)) state.regions = raw.regions;
    if (typeof raw.threshold === "number") state.threshold = clamp(raw.threshold, 0.05, 0.95);
    if (typeof raw.inputIndex === "number") state.inputIndex = raw.inputIndex;
    if (typeof raw.inputName === "string") state.inputName = raw.inputName;
    if (raw.introSeen === true) state.introSeen = true;

    if (raw.kit && typeof raw.kit === "object") {
      const kit = raw.kit as Record<string, unknown>;
      const n = Math.max(1, samples.length);
      const pads = sanitizeRow(kit.pads, 0)?.map((v) => ((v % n) + n) % n);
      if (pads) state.kit.pads = pads;
      const start = sanitizeRow(kit.start, 0, [0, 0.97]);
      if (start) state.kit.start = start;
      const end = sanitizeRow(kit.end, 1, [0.03, 1]);
      if (end) state.kit.end = end;
      const tune = sanitizeRow(kit.tune, 0.5, [0, 1]);
      if (tune) state.kit.tune = tune;
      const filter = sanitizeRow(kit.filter, 1, [0, 1]);
      if (filter) state.kit.filter = filter;
      const level = sanitizeRow(kit.level, 1, [0.05, 1]);
      if (level) state.kit.level = level;
      const mute = sanitizeBoolRow(kit.mute);
      if (mute) state.kit.mute = mute;
    } else if (raw.version === 1 && Array.isArray(raw.pads) && Array.isArray(raw.pads[0])) {
      // v1 used per-bank kits; take bank A's kit and all banks' patterns.
      const n = Math.max(1, samples.length);
      const pads = sanitizeRow(raw.pads[0], 0)?.map((v) => ((v % n) + n) % n);
      if (pads) state.kit.pads = pads;
      const mute = Array.isArray(raw.mute) && Array.isArray(raw.mute[0]) ? sanitizeBoolRow(raw.mute[0]) : null;
      if (mute) state.kit.mute = mute;
      const level = Array.isArray(raw.vel) && Array.isArray(raw.vel[0]) ? sanitizeRow(raw.vel[0], 1, [0.05, 1]) : null;
      if (level) state.kit.level = level;
    }
    const patterns = sanitizePatterns(raw.patterns ?? raw.seq);
    if (patterns) state.patterns = patterns;
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

function handleMouse(state: State, key: Key): boolean {
  const m = key.mouse;
  if (!m) return true;
  if (m.action !== "press" || m.button !== "left") return true;
  const control = state.deviceHits.find((h) => insideRect(m.x, m.y, h.rect));
  if (control) {
    deviceControl(state, control.id);
    return true;
  }
  const mode = state.modeHits.find((h) => insideRect(m.x, m.y, h));
  if (mode?.mode) {
    setMode(state, mode.mode);
    return true;
  }
  const hit = state.padHits.find((h) => insideRect(m.x, m.y, h));
  if (hit && hit.pad !== undefined) tapPad(state, hit.pad);
  return true;
}

function tapPad(state: State, pad: number): void {
  if (state.muteMode) {
    state.cursor = pad;
    toggleMute(state);
    return;
  }
  if (state.mode === "record") recordTap(state, pad);
  else if (state.mode === "chop") fireSlice(state, pad);
  else fire(state, pad, true);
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
  appRef?.exit(0);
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
    ? `pick a .wav to load into pad ${state.cursor + 1}`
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
  const existing = samples.findIndex((s) => s.path === entry.path);
  const sample = existing >= 0 ? samples[existing] : loadWav(entry.path);
  state.browsing = false;
  if (!sample) {
    state.status = `could not read ${entry.label}`;
    return;
  }
  pushUndo(state);
  if (existing < 0) samples.push(sample);
  state.kit.pads[state.cursor] = existing >= 0 ? existing : samples.length - 1;
  state.status = `loaded ${entry.label} → pad ${state.cursor + 1}`;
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

  // Pads: 1234 / qwer / asdf / zxcv.
  if (key.name === "char" && !key.ctrl && !key.alt && !key.shift) {
    const pad = PAD_KEYS.indexOf(key.text.toLowerCase());
    if (pad >= 0) {
      tapPad(state, pad);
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
      state.chain = [];
      state.songCursor = 0;
      state.status = "song cleared";
    } else if (state.mode === "seq") clearSequence(state);
    return true;
  }

  if (key.name === "up" && state.mode !== "song") return (moveCursor(state, -1, 0), true);
  if (key.name === "down" && state.mode !== "song") return (moveCursor(state, 1, 0), true);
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
      if (state.mode === "song") state.songCursor = clampI(state.songCursor - 1, Math.max(0, state.chain.length - 1));
      else if (state.mode === "chop") state.cursor = clampI(state.cursor - 1, Math.max(0, state.slices.length - 2));
      else if (state.mode === "seq") return (moveStep(state, -1), true);
      else return false;
      return true;
    }
    if (ch === ".") {
      if (state.mode === "song") state.songCursor = clampI(state.songCursor + 1, Math.max(0, state.chain.length - 1));
      else if (state.mode === "chop") state.cursor = clampI(state.cursor + 1, Math.max(0, state.slices.length - 2));
      else if (state.mode === "seq") return (moveStep(state, 1), true);
      else return false;
      return true;
    }
    if (ch === "-") return (switchSeq(state, state.curSeq - 1), true);
    if (ch === "=" || ch === "+") return (switchSeq(state, state.curSeq + 1), true);
    if (ch === "t") return (tapTempo(state), true);
    if (ch === "n") return (cyclePadSample(state), true);
    if (ch === "o") return (openBrowser(state), true);
    if (ch === "b") return (toggleMute(state), true);
    if (ch === "i") return (openPicker(state, "choose"), true);
    if (ch === "g") return (cycleSwing(state), true);
    if (ch === "m")
      return (state.metronome = !state.metronome, (state.status = `metronome ${state.metronome ? "on" : "off"}`), true);
    if (ch === "l") {
      if (state.mode === "record") {
        state.recLength = state.recLength === "free" ? "seq" : "free";
        state.status = `length: ${state.recLength === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE"}`;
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
    const name = (sample?.name.replace(".wav", "") ?? "—").toUpperCase().slice(0, 8);
    pads.push({
      label: chop ? `${i + 1}${i < sliceCount ? " SLC" : ""}` : `${i + 1} ${name}`,
      color: colorOf(sample),
      flash: state.flash[i]?.value ?? 0,
      muted: state.kit.mute[i] && !chop,
      used: !chop && state.patterns[state.curSeq][i].slice(0, state.patternLen).some(Boolean),
      slice: chop && i < sliceCount,
    });
  }
  const pages = knobPages(state);
  const page = pages[Math.min(state.knobPage, Math.max(0, pages.length - 1))];
  const knobs = (page?.knobs ?? []).slice(0, 3).map((k) => ({ label: k.label, display: k.display, value: k.meter }));
  while (knobs.length < 3) knobs.push({ label: `K${knobs.length + 1}`, display: "—", value: 0 });
  const pos =
    state.playing && state.step >= 0 ? `${Math.floor(state.step / 4) + 1}.${(state.step % 4) + 1}` : "--.--";
  return {
    mode: state.mode,
    bank: state.bank,
    banks: 8,
    pads,
    cursor: state.cursor,
    knobs,
    knobTitle: page?.title ?? "KNOBS",
    knobPage: state.knobPage,
    knobPages: pages.length,
    knobSel: state.knobSel,
    transport: {
      playing: state.playing,
      recording: state.seqRecord,
      sampling: !!state.sampling,
      song: state.playChain,
      bpm: state.bpm,
      pos,
      seq: state.curSeq + 1,
    },
    fader: state.kit.level[state.cursor],
    shift: state.shift,
    muteMode: state.muteMode,
    leds: {},
    status: state.status,
    hint: MODE_HINTS[state.mode],
    audioError: state.audioError,
  };
}

const LCD = {
  text: "#d7dae0",
  muted: "#7c828e",
  faint: "#4a4e57",
  accent: "#ffb454",
  play: "#7cfc9a",
  rec: "#ff5c5c",
  slice: "#ffe066",
};

/** Compact mode UI drawn inside the device's LCD. */
function drawLcdContent(state: State, frame: Frame, rect: Rect): void {
  if (rect.rows < 1 || rect.columns < 8) return;
  const clip = rect;
  const row = (n: number) => rect.y + n;
  switch (state.mode) {
    case "chop": {
      const s = sampleOf(state, state.chopSource);
      const n = state.slices.length - 1;
      text(frame, rect.x, row(0), `${(s?.name ?? "?").toUpperCase()} → ${n} slices (${state.chopType})`, { fg: LCD.text, bold: true }, clip);
      if (rect.rows >= 3) {
        drawWaveform(frame, { x: rect.x, y: row(1), columns: rect.columns, rows: rect.rows - 2 }, s, {
          start: state.kit.start[state.chopSource],
          end: state.kit.end[state.chopSource],
          slices: state.slices,
          sliceSel: state.cursor,
          color: colorOf(s),
        });
      }
      lcdKnobLine(state, frame, rect, clip);
      break;
    }
    case "seq": {
      text(
        frame,
        rect.x,
        row(0),
        `SEQ ${state.curSeq + 1}  ${state.patternLen} steps  ${state.bpm} BPM  ${state.playing ? "▶" : "■"}${state.seqRecord ? "  ●REC" : ""}`,
        { fg: state.seqRecord ? LCD.rec : LCD.text, bold: true },
        clip,
      );
      const labelW = 9;
      const cellW = Math.max(1, Math.floor((rect.columns - labelW) / state.patternLen));
      const rows = rect.rows - 1;
      let first = 0;
      if (rows < PADS) first = clampI(state.cursor - Math.floor(rows / 2), Math.max(0, PADS - rows));
      for (let t = 0; t < rows; t++) {
        const pad = first + t;
        if (pad >= PADS) break;
        const y = row(1 + t);
        const sel = pad === state.cursor;
        const name = (sampleOf(state, pad)?.name ?? "—").replace(".wav", "").toUpperCase().slice(0, 5);
        text(frame, rect.x, y, `${String(pad + 1).padStart(2, " ")} ${name}`, { fg: sel ? "#ffffff" : LCD.muted, bold: sel }, clip);
        const pattern = state.patterns[state.curSeq][pad];
        for (let i = 0; i < state.patternLen; i++) {
          const cx = rect.x + labelW + i * cellW;
          if (cx >= rect.x + rect.columns) break;
          const on = pattern[i];
          const isPlay = state.playing && i === state.step;
          const isCur = sel && i === state.stepCursor;
          let st: StyleInput = on ? { fg: colorOf(sampleOf(state, pad)), bold: true } : { fg: LCD.faint };
          if (isPlay) st = { fg: "#000000", bg: state.seqRecord ? LCD.rec : LCD.accent, bold: true };
          if (isCur) st = { ...st, underline: true };
          text(frame, cx, y, on ? "█" : "·", st, clip);
        }
      }
      break;
    }
    case "record": {
      const src = state.inputIndex !== null ? `[${state.inputIndex}] ${state.inputName || "input"}` : "not chosen (press i)";
      text(frame, rect.x, row(0), `SOURCE  ${src}`, { fg: state.inputIndex !== null ? LCD.text : LCD.rec }, clip);
      if (rect.rows > 1) {
        text(frame, rect.x, row(1), `LENGTH  ${state.recLength === "seq" ? "SEQ" : "FREE"}   saves to recordings/`, { fg: LCD.muted }, clip);
      }
      if (rect.rows > 2) {
        const msg = state.sampling
          ? `● RECORDING pad ${state.recPad + 1} — ${((Date.now() - state.samplingStart) / 1000).toFixed(1)}s`
          : state.inputIndex === null
            ? "press i to choose an input"
            : "tap a pad to record into it";
        text(frame, rect.x, row(2), msg, { fg: state.sampling ? LCD.rec : LCD.accent, bold: true }, clip);
      }
      break;
    }
    case "song": {
      text(frame, rect.x, row(0), `SONG — ${state.chain.length} parts${state.playChain && state.playing ? "  ▶" : ""}`, { fg: LCD.text, bold: true }, clip);
      if (rect.rows > 1) {
        if (state.chain.length === 0) {
          text(frame, rect.x, row(1), `empty — enter adds SEQ ${state.curSeq + 1}`, { fg: LCD.faint }, clip);
        } else {
          let cx = rect.x;
          for (let i = 0; i < state.chain.length; i++) {
            const t = `[${state.chain[i] + 1}]`;
            if (cx + t.length > rect.x + rect.columns) break;
            const live = state.playing && state.playChain && i === state.songPos;
            const on = i === state.songCursor;
            text(frame, cx, row(1), t, live ? { fg: "#000", bg: LCD.play, bold: true } : on ? { fg: "#000", bg: LCD.accent, bold: true } : { fg: LCD.text }, clip);
            cx += t.length + 1;
          }
        }
      }
      if (rect.rows > 2) text(frame, rect.x, row(2), "arrows pick · enter add · space play", { fg: LCD.faint }, clip);
      break;
    }
    default: {
      const s = sampleOf(state, state.cursor);
      text(
        frame,
        rect.x,
        row(0),
        s ? `${s.name.toUpperCase()}  pad ${state.cursor + 1}  ${s.duration.toFixed(2)}s  ${(s.sampleRate / 1000).toFixed(1)}kHz` : "no sample",
        { fg: LCD.text, bold: true },
        clip,
      );
      if (rect.rows >= 3) {
        drawWaveform(frame, { x: rect.x, y: row(1), columns: rect.columns, rows: rect.rows - 2 }, s, {
          start: state.kit.start[state.cursor],
          end: state.kit.end[state.cursor],
          color: colorOf(s),
        });
      }
      lcdKnobLine(state, frame, rect, clip);
    }
  }
}

function lcdKnobLine(state: State, frame: Frame, rect: Rect, clip: Rect): void {
  if (rect.rows < 2) return;
  const pages = knobPages(state);
  const page = pages[Math.min(state.knobPage, Math.max(0, pages.length - 1))];
  if (!page) return;
  const t = page.knobs.map((k, i) => `K${i + 1} ${k.label} ${k.display}`).join("  ");
  text(frame, rect.x, rect.y + rect.rows - 1, t, { fg: LCD.muted }, clip);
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
    case "padplay:reverse":
    case "padplay:16levels":
      state.status = "not implemented yet";
      break;
    case "shift":
      state.shift = !state.shift;
      state.status = `shift ${state.shift ? "on (secondary functions)" : "off"}`;
      break;
    case "padbank":
      state.bank = (state.bank + 1) % 8;
      state.status = `pad bank ${"ABCDEFGH"[state.bank]} (kit is global for now)`;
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
      if (state.playing) togglePlay(state);
      else state.status = "already stopped";
      break;
    case "play":
      if (!state.playing) togglePlay(state);
      else state.status = "playing";
      break;
    case "erase":
      eraseAction(state);
      break;
    case "noterepeat":
      state.status = "not implemented yet";
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

const MODE_HINTS: Record<Mode, string> = {
  sample: "tap pads to play · F2 chop · F3 record · tab/[ ] knobs · o load sample",
  chop: "tap pads = slices · F1 back to your kit · l = how many slices",
  record: "tap a pad to record into it · i = pick input · F1 back",
  seq: "space play · ctrl+r record taps · enter add a hit · F1 back",
  song: "arrows pick · enter add · space play song · F1 back",
};

function view(state: State, frame: Frame): void {
  const rect = frame.rect;
  if (samples.length === 0) {
    text(frame, 1, 1, "term-mpc: no samples found in ./samples", { fg: C.accent, bold: true });
    return;
  }
  if (rect.columns < 60 || rect.rows < 21) {
    text(frame, 1, 1, `term-mpc needs at least 60x21 (now ${rect.columns}x${rect.rows})`, { fg: C.muted });
    return;
  }

  paint(frame, rect, { bg: C.bg });
  advanceTransport(state, frame);
  if (state.sampling) frame.animate();

  // The MPC Sample chassis when the terminal has room; a compact console otherwise.
  const drawn = drawDevice(frame, rect, buildDeviceModel(state));
  if (drawn) {
    state.deviceHits = drawn.controls;
    state.padHits = [];
    state.modeHits = [];
    const content: Rect = {
      x: drawn.lcd.x,
      y: drawn.lcd.y + 1,
      columns: drawn.lcd.columns,
      rows: Math.max(1, drawn.lcd.rows - 1),
    };
    paint(frame, content, { bg: "#080a0e" });
    drawLcdContent(state, frame, content);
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
  const chain = state.playChain && state.chain.length > 0 ? `SONG ${state.songPos + 1}/${state.chain.length} · ` : "";
  const right = `${chain}SEQ ${state.curSeq + 1}   ${state.bpm.toFixed(0)} BPM   ${state.playing ? "▶" : "■"} ${pos}`;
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

  const indicators: [string, string][] = [];
  if (state.audioError) indicators.push(["! AUDIO", C.rec]);
  if (state.sampling) indicators.push(["● SMP", C.rec]);
  if (state.seqRecord) indicators.push(["● REC", C.rec]);
  if (state.metronome) indicators.push(["MET", C.muted]);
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
  const pad = chop ? state.chopSource : state.cursor;
  const sample = sampleOf(state, pad);
  const info: Rect = { x: inside.x + 1, y: inside.y, columns: inside.columns - 2, rows: 1 };
  if (sample) {
    const bits = chop
      ? `${sample.name.toUpperCase()}  source pad ${pad + 1}  →  ${state.slices.length - 1} slices  (${state.chopType})`
      : `${sample.name.toUpperCase()}  pad ${pad + 1}  ${sample.duration.toFixed(2)}s  ${(sample.sampleRate / 1000).toFixed(1)}kHz`;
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
    start: state.kit.start[pad],
    end: state.kit.end[pad],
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
  const source =
    state.inputIndex !== null ? `[${state.inputIndex}] ${state.inputName || "input"}` : "not chosen (i to pick)";
  text(frame, inside.x, y++, "SOURCE  ", { fg: C.muted }, inside);
  text(frame, inside.x + 9, y - 1, source, { fg: state.inputIndex !== null ? C.text : C.rec }, inside);
  const length = state.recLength === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE";
  text(frame, inside.x, y, "LENGTH  ", { fg: C.muted }, inside);
  text(frame, inside.x + 9, y, length, { fg: C.text }, inside);
  y++;
  text(frame, inside.x, y, "SAVES TO", { fg: C.muted }, inside);
  text(frame, inside.x + 9, y, relative(PROJECT_ROOT, RECORD_DIR) + "/", { fg: C.faint }, inside);
  y += 2;

  if (state.sampling) {
    const el = (Date.now() - state.samplingStart) / 1000;
    text(frame, inside.x, y++, `● RECORDING into pad ${state.recPad + 1}  —  ${el.toFixed(1)}s`, { fg: C.rec, bold: true }, inside);
    if (y < inside.y + inside.rows)
      text(frame, inside.x, y++, `tap pad ${state.recPad + 1} again (or enter) to stop`, { fg: C.muted }, inside);
  } else if (state.inputIndex === null) {
    text(frame, inside.x, y++, "press i to choose an input device", { fg: C.accent, bold: true }, inside);
    if (y < inside.y + inside.rows) text(frame, inside.x, y++, "then tap a pad to record into it", { fg: C.muted }, inside);
  } else {
    text(frame, inside.x, y++, "tap any pad to record into it", { fg: C.accent, bold: true }, inside);
    if (y < inside.y + inside.rows)
      text(frame, inside.x, y++, "(pads capture audio in RECORD mode instead of playing)", { fg: C.faint }, inside);
    if (y < inside.y + inside.rows)
      text(frame, inside.x, y++, "enter = record into the selected pad · F1 = back to SAMPLE", { fg: C.muted }, inside);
  }
}

function drawSeqScreen(state: State, frame: Frame, rect: Rect): void {
  const inside = boxFor(state, frame, rect, `SEQ ${state.curSeq + 1}`);
  if (inside.rows < 3 || inside.columns < 20) return;

  const info =
    `${state.patternLen} steps · ${state.playing ? "▶ play" : "■ stop"}${state.seqRecord ? " · ● REC" : ""}` +
    `   enter:toggle step  , .:move  -/=:seq  ctrl+r:record  b:mute`;
  text(frame, inside.x, inside.y, info, { fg: state.seqRecord ? C.rec : C.muted }, inside);

  const labelW = 11;
  const rulerY = inside.y + 1;
  const tracksY = inside.y + 2;
  const trackRows = inside.rows - 2;
  const avail = inside.columns - labelW;
  const cellW = Math.max(1, Math.floor(avail / state.patternLen));

  for (let i = 0; i < state.patternLen; i += 4) {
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
    const muted = state.kit.mute[pad];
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
    const pattern = state.patterns[state.curSeq][pad];
    for (let i = 0; i < state.patternLen; i++) {
      const x = inside.x + labelW + i * cellW;
      if (x >= inside.x + inside.columns) break;
      const on = pattern[i];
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
    const inChain = state.chain.filter((c) => c === i).length;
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

  text(frame, right.x, right.y, `SONG — ${state.chain.length} parts`, { fg: C.muted }, right);
  const lineY = right.y + 2;
  let x = right.x;
  if (state.chain.length === 0) {
    text(frame, right.x, right.y + 1, "empty — enter adds SEQ " + (state.curSeq + 1), { fg: C.faint }, right);
  } else {
    for (let i = 0; i < state.chain.length; i++) {
      const on = i === state.songCursor;
      const live = state.playing && state.playChain && i === state.songPos;
      const label = `[${state.chain[i] + 1}]`;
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
      const pad = r * COLS + c;
      const box: Rect = { x: rect.x + c * (padW + gap), y: rect.y + r * padH, columns: padW, rows: padH };
      const sample = sampleOf(state, chop ? state.chopSource : pad);
      const color = colorOf(sample);
      const selected = pad === state.cursor;
      const muted = state.kit.mute[pad] && !chop;
      const sliceHere = chop && pad < sliceCount;
      const v = Math.min(1, Math.max(0, state.flash[pad].update(frame)));
      const live =
        state.playing &&
        !muted &&
        state.patterns[state.curSeq][pad][Math.max(0, state.step)] &&
        !(chop && sliceHere);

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
        const used = state.patterns[state.curSeq][pad].slice(0, state.patternLen).some(Boolean);
        const markColor = muted ? C.rec : used ? color : C.faint;
        text(frame, inner.x + inner.columns - 2, inner.y, muted ? "M" : used ? "▪" : " ", { fg: markColor, bold: muted });
      }

      const level = state.kit.level[pad];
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
    status = `● recording pad ${state.recPad + 1} · ${el}s · tap it again to stop`;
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
    ["pads", "1-4 / qwer / asdf / zxcv, or click — play that pad"],
    ["space", "play / stop the beat"],
    ["ctrl+r", "record your pad taps into the sequence"],
    ["F3 or ctrl+e", "record audio from the mic into a pad"],
    ["F2", "chop the selected pad's sample across the pads"],
    ["arrows", "pick a pad (in SONG: pick a sequence)"],
    ["enter", "do the main thing here (step / add / record)"],
    ["tab  then  [ ]", "choose a knob, then turn it down / up"],
    ["p", "next knob page (SAMPLE has TRIM and FX)"],
    ["o", "load a .wav from disk into the selected pad"],
    ["n", "cycle to the next already-loaded sound"],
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
    [`audio backend     ${backend.afplay ? "afplay ok" : "afplay MISSING"} · ${backend.ffmpeg ? "ffmpeg ok" : "ffmpeg missing"}`],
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
    "      keys: 1 2 3 4 / q w e r / a s d f / z x c v   (or click)",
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
    title: ` LOAD SAMPLE into pad ${state.cursor + 1} `,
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
    const label = `${selected ? "▸" : " "} [${device.index}] ${device.name}${current ? "  ✓" : ""}`;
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
    text(frame, inner.x, inner.y + inner.rows - 1, "↑↓ choose   enter select   esc cancel", { fg: C.faint }, inner);
  }
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

function main(): void {
  if (SMOKE) {
    smoke();
    return;
  }
  const state = makeState();
  setAudioErrorHandler((message) => {
    state.audioError = message;
    state.status = message;
    appRef?.redraw();
  });
  backend = audioBackend();
  const loaded = loadState(state);
  if (!backend.afplay) {
    state.audioError = "afplay not found";
    state.status = "NO SOUND: afplay not found (macOS). Press ? for help.";
  } else if (!backend.ffmpeg) {
    state.status = "note: ffmpeg not found — recording/chop/trim need it";
  } else if (loaded) {
    state.status = "loaded state.json — F4 SEQ, F5 SONG · ? help";
  }
  state.intro = !state.introSeen;
  appRef = runApp({
    view: (frame) => view(state, frame),
    keys: (key) => handleKey(state, key),
    mouse: true,
  });
}

function smoke(): void {
  const state = makeState();
  if (process.env.TERM_MPC_INTRO === "1") state.intro = true;
  const cols = Number(process.env.TERM_MPC_COLS) || 100;
  const rows = Number(process.env.TERM_MPC_ROWS) || 32;
  const app = createTestApp({
    view: (frame) => view(state, frame),
    keys: (key) => handleKey(state, key),
    mouse: true,
    columns: cols,
    rows,
  });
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
  app.press("1"); // trigger pad
  app.press("f2"); // CHOP
  app.press("l"); // regions
  const chopScreen = app.screen().join("\n");
  app.press("f1"); // back to SAMPLE
  app.press("f4"); // SEQ
  app.press("enter"); // toggle a step
  app.press("."); // step cursor
  app.press("-"); // seq 1 -> wraps to 8
  app.press("=");
  app.press("ctrl+r"); // record (starts play)
  const seqScreen = app.screen().join("\n");
  app.press("space"); // stop
  app.press("f5"); // SONG
  app.press("enter"); // add sequence
  const songScreen = app.screen().join("\n");
  app.press("f3"); // RECORD
  app.press("enter"); // smoke-blocked recording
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
  app.press("tab");
  app.press("]");
  app.press("p"); // knob page
  app.press("?");
  const help = app.screen().join("\n");
  if (process.env.TERM_MPC_DUMP_HELP) console.log(help + "\n");
  app.press("x");
  const loc = app.find("KICK") ?? app.find("SNARE");
  if (loc) app.click(loc.x + 2, loc.y);
  const screen = app.screen();
  console.log(screen.join("\n"));
  const joined = screen.join("\n");
  const found = {
    title: joined.includes("term-mpc"),
    modes: joined.includes("SAMPLE") && joined.includes("SEQ") && joined.includes("CHOP"),
    waveform: chopScreen.includes("slices"),
    seq: seqScreen.includes("steps"),
    song: songScreen.includes("parts"),
    record: recScreen.includes("record"),
    help: help.includes("HELP"),
    pads: joined.includes("KICK"),
  };
  console.log("SMOKE:", JSON.stringify(found));
  if (!Object.values(found).every(Boolean)) process.exitCode = 1;
}

main();