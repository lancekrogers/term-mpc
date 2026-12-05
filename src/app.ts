// term-mpc: a terminal MPC-style sample device.
//
// Layout mirrors the hardware: a display screen across the top (sample info,
// real waveform, Q-Link knobs, per-pad step pattern) and the 4x4 pad grid along
// the bottom, with a header/transport and a status line.
//
// Music workflow: a step pattern per pad per bank, a looping transport with
// swing and a metronome, live overdub recording, per-pad mute and velocity,
// a bank chain (song mode), sampling from the audio input into a pad,
// undo/redo, and save/load to state.json.
//
// Audio: afplay one-shots (polyphonic). TUNE is instant (playback rate); TRIM
// and FILTER are rendered by ffmpeg into a cache. Sampling records through
// ffmpeg's avfoundation backend. See src/audio.ts and src/sampler.ts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
import { playFile, triggerSample } from "./audio.ts";
import { listAudioDevices, startRecording, type AudioDevice, type Recording } from "./sampler.ts";
import { loadWav, type Sample } from "./wav.ts";

const SAMPLE_DIR = join(import.meta.dirname, "..", "samples");
const PROJECT_ROOT = join(import.meta.dirname, "..");
const RECORD_DIR = join(PROJECT_ROOT, "recordings");
const STATE_PATH = join(PROJECT_ROOT, "state.json");
const SAMPLE_FILES = ["kick.wav", "snare.wav", "hihat.wav", "clap.wav"];
const SMOKE = process.env.TERM_MPC_SMOKE === "1";

const ROWS = 4;
const COLS = 4;
const PADS = ROWS * COLS;
const MAX_STEPS = 32;
const PATTERN_LENGTHS = [4, 8, 16, 32];
const DEFAULT_PATTERN = 16;
const BANKS = 3;
const BANK_NAMES = ["A", "B", "C"];
const PAD_KEYS = "1234qwerasdfzxcv"; // 4x4 grid, left-to-right, top-to-bottom
const DEFAULT_BPM = 120;
const KNOB_COUNT = 3;
const SWINGS = [0, 0.2, 0.4, 0.6];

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
  selected: "#ffffff",
};

const samples: Sample[] = SAMPLE_FILES.map((f) => loadWav(join(SAMPLE_DIR, f))).filter(
  (s): s is Sample => s !== null,
);
const metroSample = loadWav(join(SAMPLE_DIR, "tick.wav"));

interface Snapshot {
  pads: number[][];
  seq: boolean[][][];
  mute: boolean[][];
  vel: number[][];
}

interface HitRect extends Rect {
  pad: number;
}

interface State {
  bank: number;
  /** Selected pad (0..15). */
  cursor: number;
  /** Step being edited (0..patternLen-1). */
  stepCursor: number;
  /** [bank][pad] = index into samples. */
  pads: number[][];
  /** [bank][pad][step] = on/off (length MAX_STEPS; only patternLen loops). */
  seq: boolean[][][];
  /** [bank][pad] = mute the pad in the pattern. */
  mute: boolean[][];
  /** [bank][pad] = velocity 0..1. */
  vel: number[][];
  /** [trim, tune, filter], each 0..1. */
  knobs: number[];
  knob: number;
  bpm: number;
  taps: number[];
  playing: boolean;
  recording: boolean;
  metronome: boolean;
  swing: number;
  patternLen: number;
  songMode: boolean;
  chain: number[];
  chainPos: number;
  playStart: number;
  nextStepAt: number;
  step: number;
  status: string;
  undo: Snapshot[];
  redo: Snapshot[];
  flash: Spring[];
  padHits: HitRect[];
  help: boolean;
  sampling: Recording | null;
  samplingStart: number;
  /** avfoundation audio device index, or null until chosen. */
  inputIndex: number | null;
  inputName: string;
  devices: AudioDevice[];
  picking: boolean;
  pickMode: "sample" | "choose";
  deviceCursor: number;
  loadingDevices: boolean;
}

function makeState(): State {
  const n = Math.max(1, samples.length);
  const pads = Array.from({ length: BANKS }, (_, b) =>
    Array.from({ length: PADS }, (_, i) => (i + b) % n),
  );
  const seq = Array.from({ length: BANKS }, () =>
    Array.from({ length: PADS }, () => new Array<boolean>(MAX_STEPS).fill(false)),
  );
  const mute = Array.from({ length: BANKS }, () => new Array<boolean>(PADS).fill(false));
  const vel = Array.from({ length: BANKS }, () => new Array<number>(PADS).fill(1));
  return {
    bank: 0,
    cursor: 0,
    stepCursor: 0,
    pads,
    seq,
    mute,
    vel,
    knobs: [0, 0.5, 1], // no trim, unity tune, filter open
    knob: 0,
    bpm: DEFAULT_BPM,
    taps: [],
    playing: false,
    recording: false,
    metronome: false,
    swing: 0,
    patternLen: DEFAULT_PATTERN,
    songMode: false,
    chain: [0, 1, 2],
    chainPos: 0,
    playStart: -1,
    nextStepAt: 0,
    step: -1,
    status: "space: play   ctrl+r: record   ctrl+e: sample   ?: help",
    undo: [],
    redo: [],
    flash: Array.from({ length: PADS }, () => createSpring(0, { stiffness: 320, damping: 26 })),
    padHits: [],
    help: false,
    sampling: null,
    samplingStart: 0,
    inputIndex: envInputIndex(),
    inputName: "",
    devices: [],
    picking: false,
    pickMode: "sample",
    deviceCursor: 0,
    loadingDevices: false,
  };
}

let appRef: { redraw: () => void; exit: (code?: number) => void } | null = null;
const onAudioReady = () => appRef?.redraw();

function sampleOf(state: State, pad: number): Sample | undefined {
  return samples[state.pads[state.bank][pad]];
}

function colorOf(sample: Sample | undefined): string {
  if (!sample) return C.muted;
  if (SAMPLE_COLORS[sample.name]) return SAMPLE_COLORS[sample.name];
  let h = 0;
  for (let i = 0; i < sample.name.length; i++) h = (h * 31 + sample.name.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function clamp01(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

function envInputIndex(): number | null {
  const spec = process.env.TERM_MPC_INPUT;
  if (!spec) return null;
  const match = /^:?(\d+)$/.exec(spec.trim());
  return match ? Number(match[1]) : null;
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

function snapshot(state: State): Snapshot {
  return {
    pads: state.pads.map((row) => [...row]),
    seq: state.seq.map((bank) => bank.map((pad) => [...pad])),
    mute: state.mute.map((bank) => [...bank]),
    vel: state.vel.map((bank) => [...bank]),
  };
}

function restore(state: State, snap: Snapshot): void {
  state.pads = snap.pads.map((row) => [...row]);
  state.seq = snap.seq.map((bank) => bank.map((pad) => [...pad]));
  state.mute = snap.mute.map((bank) => [...bank]);
  state.vel = snap.vel.map((bank) => [...bank]);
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
// Playback
// ---------------------------------------------------------------------------

/**
 * Triggers a pad. When `select`, moves the cursor; `silent` marks sequencer
 * hits, which don't move the cursor, update the status, or get recorded.
 */
function fire(state: State, pad: number, select: boolean, silent = false): void {
  if (select) state.cursor = pad;
  const sample = sampleOf(state, pad);
  if (!sample) return;
  const spring = state.flash[pad];
  spring.set(1);
  spring.to(0);
  if (!SMOKE) {
    triggerSample(
      sample,
      { trim: state.knobs[0], tune: state.knobs[1], filter: state.knobs[2], velocity: state.vel[state.bank][pad] },
      onAudioReady,
    );
  }
  if (silent) return;
  state.status = `▸ pad ${pad + 1}  ${sample.name}`;
  // Live recording: a hit lands on the step the transport is currently on.
  if (state.recording && state.playing && state.step >= 0) {
    state.seq[state.bank][pad][state.step] = true;
  }
}

function playClick(accent: boolean): void {
  if (SMOKE || !metroSample) return;
  playFile(metroSample.path, metroSample.gain * (accent ? 1 : 0.55));
}

function fireStep(state: State, step: number): void {
  for (let pad = 0; pad < PADS; pad++) {
    if (state.seq[state.bank][pad][step] && !state.mute[state.bank][pad]) {
      fire(state, pad, false, true);
    }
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
    // Song mode: at the end of a loop, move to the next bank in the chain.
    if (next === 0 && prev === state.patternLen - 1 && state.songMode && state.chain.length > 1) {
      state.chainPos = (state.chainPos + 1) % state.chain.length;
      state.bank = state.chain[state.chainPos];
    }
    state.step = next;
    fireStep(state, next);
    // Swing: even steps on the grid, odd steps pushed later.
    state.nextStepAt += stepMs * (next % 2 === 0 ? 1 + state.swing : 1 - state.swing);
  }
  if (state.nextStepAt < frame.time - stepMs * 4) state.nextStepAt = frame.time;
}

function moveCursor(state: State, dr: number, dc: number): void {
  const r = (Math.floor(state.cursor / COLS) + dr + ROWS) % ROWS;
  const c = ((state.cursor % COLS) + dc + COLS) % COLS;
  state.cursor = r * COLS + c;
  const sample = sampleOf(state, state.cursor);
  state.status = `pad ${state.cursor + 1}  ${sample?.name ?? ""}`;
}

function switchBank(state: State, bank: number): void {
  state.bank = bank;
  state.status = `bank ${BANK_NAMES[bank]}`;
}

function togglePlay(state: State, force?: boolean): void {
  state.playing = force ?? !state.playing;
  state.playStart = -1;
  state.step = -1;
  state.nextStepAt = 0;
  if (!state.playing) state.recording = false;
  state.status = state.playing ? "▶ play" : "■ stop";
}

function toggleRecord(state: State): void {
  if (state.recording) {
    state.recording = false;
    state.status = "record off";
    return;
  }
  pushUndo(state); // one snapshot covers the whole take
  state.recording = true;
  if (!state.playing) togglePlay(state, true);
  state.status = "● recording — play pads";
}

// ---------------------------------------------------------------------------
// Sampling
// ---------------------------------------------------------------------------

function openPicker(state: State, mode: "sample" | "choose"): void {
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
  if (state.pickMode === "sample") startSample(state);
  else state.status = `input: [${device.index}] ${device.name}`;
}

function handlePickerKey(state: State, key: Key): boolean {
  if (key.name === "escape") {
    state.picking = false;
    return true;
  }
  const count = Math.max(1, state.devices.length);
  if (key.name === "up") {
    state.deviceCursor = (state.deviceCursor + count - 1) % count;
    return true;
  }
  if (key.name === "down") {
    state.deviceCursor = (state.deviceCursor + 1) % count;
    return true;
  }
  if (key.name === "enter") {
    chooseDevice(state);
    return true;
  }
  return true;
}

function requestSample(state: State): void {
  if (state.sampling) {
    finishSample(state);
    return;
  }
  if (state.inputIndex === null) {
    openPicker(state, "sample");
    return;
  }
  startSample(state);
}

function startSample(state: State): void {
  if (SMOKE) {
    state.status = "sampling disabled in smoke mode";
    return;
  }
  if (state.inputIndex === null) {
    state.status = "choose an input first (ctrl+d)";
    return;
  }
  try {
    mkdirSync(RECORD_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
  pushUndo(state);
  const path = join(RECORD_DIR, `rec-${Date.now()}.wav`);
  state.sampling = startRecording(path, state.inputIndex);
  state.samplingStart = Date.now();
  state.status = `● sampling input ${state.inputIndex} — ctrl+e to stop`;
  const rec = state.sampling;
  // Safety net if ffmpeg hits its own max duration.
  setTimeout(() => {
    if (state.sampling === rec) finishSample(state);
  }, 31000);
}

function finishSample(state: State): void {
  const rec = state.sampling;
  if (!rec) return;
  const elapsed = (Date.now() - state.samplingStart) / 1000;
  state.sampling = null;
  state.status = "reading sample…";
  rec.stop().then((res) => {
    const s = res.ok ? loadWav(rec.path) : null;
    if (s) {
      samples.push(s);
      state.pads[state.bank][state.cursor] = samples.length - 1;
      const silent = Math.max(...s.peaks) < 0.01;
      if (silent) {
        state.status = `sampled → pad ${state.cursor + 1} — silent, try another input (ctrl+d)`;
      } else if (s.duration < elapsed * 0.7) {
        state.status = `sampled → pad ${state.cursor + 1} (${s.duration.toFixed(2)}s of ${elapsed.toFixed(
          1,
        )}s) — device rate looks wrong, try another input`;
      } else {
        state.status = `sampled → pad ${state.cursor + 1}  (${s.duration.toFixed(2)}s)`;
      }
    } else {
      state.status = `sample failed: ${res.error ?? "unknown"} (ctrl+d to pick input)`;
    }
    appRef?.redraw();
  });
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

function toggleStep(state: State): void {
  pushUndo(state);
  const pad = state.cursor;
  const next = !state.seq[state.bank][pad][state.stepCursor];
  state.seq[state.bank][pad][state.stepCursor] = next;
  state.status = `step ${state.stepCursor + 1} ${next ? "on" : "off"}  pad ${pad + 1}`;
}

function moveStep(state: State, delta: number): void {
  state.stepCursor = (state.stepCursor + delta + state.patternLen) % state.patternLen;
  state.status = `step ${state.stepCursor + 1}/${state.patternLen}`;
}

function clearPad(state: State): void {
  pushUndo(state);
  state.seq[state.bank][state.cursor].fill(false);
  state.status = `cleared pad ${state.cursor + 1}`;
}

function clearBank(state: State): void {
  pushUndo(state);
  for (let pad = 0; pad < PADS; pad++) state.seq[state.bank][pad].fill(false);
  state.status = `cleared bank ${BANK_NAMES[state.bank]}`;
}

function toggleMute(state: State): void {
  const pad = state.cursor;
  state.mute[state.bank][pad] = !state.mute[state.bank][pad];
  state.status = `pad ${pad + 1} ${state.mute[state.bank][pad] ? "muted in pattern" : "unmuted"}`;
}

function adjustVelocity(state: State, delta: number): void {
  const pad = state.cursor;
  const next = Math.min(1, Math.max(0.1, Math.round((state.vel[state.bank][pad] + delta) * 10) / 10));
  state.vel[state.bank][pad] = next;
  state.status = `pad ${pad + 1} velocity ${Math.round(next * 100)}%`;
}

function appendChain(state: State): void {
  if (state.chain.length >= 16) state.chain.shift();
  state.chain.push(state.bank);
  state.chainPos = Math.min(state.chainPos, state.chain.length - 1);
  state.status = `song: ${state.chain.map((b) => BANK_NAMES[b]).join(" ")}`;
}

function toggleSong(state: State): void {
  state.songMode = !state.songMode;
  if (state.songMode) {
    if (state.chain.length === 0) state.chain = [state.bank];
    state.chainPos = 0;
    state.bank = state.chain[0];
  }
  state.status = `song mode ${state.songMode ? "on" : "off"}`;
}

function cyclePadSample(state: State): void {
  if (samples.length < 2) return;
  pushUndo(state);
  const pad = state.cursor;
  state.pads[state.bank][pad] = (state.pads[state.bank][pad] + 1) % samples.length;
  state.status = `pad ${pad + 1} → ${samples[state.pads[state.bank][pad]].name}`;
}

function cyclePatternLen(state: State): void {
  const i = PATTERN_LENGTHS.indexOf(state.patternLen);
  state.patternLen = PATTERN_LENGTHS[(i + 1) % PATTERN_LENGTHS.length];
  state.stepCursor = Math.min(state.stepCursor, state.patternLen - 1);
  state.status = `loop length ${state.patternLen} steps`;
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
  state.bpm = Math.min(240, Math.max(40, Math.round(60000 / avg)));
  state.status = `tap tempo: ${state.bpm} BPM`;
}

function adjustKnob(state: State, delta: number): void {
  const k = state.knob;
  state.knobs[k] = Math.min(1, Math.max(0, state.knobs[k] + delta));
  const names = ["trim", "tune", "filter"];
  state.status = `K${k + 1} ${names[k]} = ${state.knobs[k].toFixed(2)}`;
}

// ---------------------------------------------------------------------------
// Save / load
// ---------------------------------------------------------------------------

function sanitizePads(raw: unknown): number[][] | null {
  if (!Array.isArray(raw) || raw.length !== BANKS) return null;
  const n = Math.max(1, samples.length);
  const out: number[][] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length !== PADS) return null;
    out.push(row.map((v) => (typeof v === "number" && Number.isFinite(v) ? ((v % n) + n) % n : 0)));
  }
  return out;
}

function sanitizeSeq(raw: unknown): boolean[][][] | null {
  if (!Array.isArray(raw) || raw.length !== BANKS) return null;
  const out: boolean[][][] = [];
  for (const bank of raw) {
    if (!Array.isArray(bank) || bank.length !== PADS) return null;
    const pads: boolean[][] = [];
    for (const pad of bank) {
      if (!Array.isArray(pad)) return null;
      const steps = new Array<boolean>(MAX_STEPS).fill(false);
      for (let i = 0; i < Math.min(pad.length, MAX_STEPS); i++) steps[i] = Boolean(pad[i]);
      pads.push(steps);
    }
    out.push(pads);
  }
  return out;
}

function sanitizeBools(raw: unknown): boolean[][] | null {
  if (!Array.isArray(raw) || raw.length !== BANKS) return null;
  const out: boolean[][] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length !== PADS) return null;
    out.push(row.map(Boolean));
  }
  return out;
}

function sanitizeVel(raw: unknown): number[][] | null {
  if (!Array.isArray(raw) || raw.length !== BANKS) return null;
  const out: number[][] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length !== PADS) return null;
    out.push(row.map((v) => Math.min(1, Math.max(0.1, clamp01(v) || 1))));
  }
  return out;
}

function rebuildLibrary(raw: unknown): void {
  if (!Array.isArray(raw)) return;
  const loaded: Sample[] = [];
  for (const p of raw) {
    if (typeof p !== "string") continue;
    const full = isAbsolute(p) ? p : join(PROJECT_ROOT, p);
    loaded.push(loadWav(full) ?? samples[0] ?? metroSample ?? ({ name: "missing", path: "", sampleRate: 44100, channels: 1, bits: 16, duration: 0, peaks: new Float32Array(1), gain: 1 } as Sample));
  }
  if (loaded.length) samples.splice(0, samples.length, ...loaded);
}

function saveState(state: State): void {
  if (SMOKE) return;
  try {
    writeFileSync(
      STATE_PATH,
      JSON.stringify({
        version: 1,
        bank: state.bank,
        bpm: state.bpm,
        patternLen: state.patternLen,
        swing: state.swing,
        metronome: state.metronome,
        songMode: state.songMode,
        inputIndex: state.inputIndex,
        inputName: state.inputName,
        chain: state.chain,
        knobs: state.knobs,
        pads: state.pads,
        seq: state.seq,
        mute: state.mute,
        vel: state.vel,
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
    if (typeof raw.bank === "number") state.bank = Math.min(BANKS - 1, Math.max(0, raw.bank | 0));
    if (typeof raw.bpm === "number") state.bpm = Math.min(240, Math.max(40, Math.round(raw.bpm)));
    if (typeof raw.patternLen === "number" && PATTERN_LENGTHS.includes(raw.patternLen)) {
      state.patternLen = raw.patternLen;
    }
    if (typeof raw.swing === "number" && SWINGS.includes(raw.swing)) state.swing = raw.swing;
    if (typeof raw.metronome === "boolean") state.metronome = raw.metronome;
    if (typeof raw.inputIndex === "number") state.inputIndex = raw.inputIndex;
    if (typeof raw.inputName === "string") state.inputName = raw.inputName;
    if (typeof raw.songMode === "boolean") state.songMode = raw.songMode;
    if (Array.isArray(raw.chain)) {
      const chain = raw.chain.filter((b): b is number => typeof b === "number" && b >= 0 && b < BANKS);
      if (chain.length) state.chain = chain;
    }
    if (Array.isArray(raw.knobs) && raw.knobs.length === KNOB_COUNT) state.knobs = raw.knobs.map(clamp01);
    const pads = sanitizePads(raw.pads);
    if (pads) state.pads = pads;
    const seq = sanitizeSeq(raw.seq);
    if (seq) state.seq = seq;
    const mute = sanitizeBools(raw.mute);
    if (mute) state.mute = mute;
    const vel = sanitizeVel(raw.vel);
    if (vel) state.vel = vel;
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
  if (m.action === "press" && m.button === "left") {
    const hit = state.padHits.find(
      (h) => m.x >= h.x && m.x < h.x + h.columns && m.y >= h.y && m.y < h.y + h.rows,
    );
    if (hit) fire(state, hit.pad, true);
  }
  return true;
}

function handleKey(state: State, key: Key): boolean {
  // A help overlay swallows the next key.
  if (state.help) {
    state.help = false;
    return true;
  }

  // The input-device picker takes its own keys.
  if (state.picking) return handlePickerKey(state, key);

  if (key.name === "escape" || matchesShortcut(key, "ctrl+c")) {
    if (state.sampling) {
      state.sampling.cancel();
      state.sampling = null;
    }
    saveState(state);
    appRef?.exit(0);
    return true;
  }

  if (key.name === "mouse") return handleMouse(state, key);

  if (matchesShortcut(key, "ctrl+r")) return (toggleRecord(state), true);
  if (matchesShortcut(key, "ctrl+e")) return (requestSample(state), true);
  if (matchesShortcut(key, "ctrl+d")) return (openPicker(state, "choose"), true);
  if (matchesShortcut(key, "ctrl+p")) return (toggleSong(state), true);
  if (matchesShortcut(key, "ctrl+s")) return (saveState(state), (state.status = "saved state.json"), true);
  if (matchesShortcut(key, "ctrl+o")) return (loadState(state), (state.status = "loaded state.json"), true);
  if (matchesShortcut(key, "ctrl+z")) return (doUndo(state), true);
  if (matchesShortcut(key, "ctrl+y")) return (doRedo(state), true);

  // Banks: shift + A/B/C.
  if (key.name === "char" && key.shift && !key.ctrl && !key.alt) {
    const b = "abc".indexOf(key.text.toLowerCase());
    if (b >= 0) {
      switchBank(state, b);
      return true;
    }
  }

  // Pads: 1234 / qwer / asdf / zxcv.
  if (key.name === "char" && !key.ctrl && !key.alt && !key.shift) {
    const pad = PAD_KEYS.indexOf(key.text.toLowerCase());
    if (pad >= 0) {
      fire(state, pad, true);
      return true;
    }
  }

  if (key.name === "space") return (togglePlay(state), true);
  if (key.name === "enter") return (toggleStep(state), true);
  if (key.name === "backspace") return (clearPad(state), true);
  if (key.name === "delete") return (clearBank(state), true);
  if (key.name === "up") return (moveCursor(state, -1, 0), true);
  if (key.name === "down") return (moveCursor(state, 1, 0), true);
  if (key.name === "left") return (moveCursor(state, 0, -1), true);
  if (key.name === "right") return (moveCursor(state, 0, 1), true);
  if (key.name === "tab") {
    state.knob = (state.knob + (key.shift ? KNOB_COUNT - 1 : 1)) % KNOB_COUNT;
    state.status = `K${state.knob + 1} selected`;
    return true;
  }

  if (key.name === "char" && !key.ctrl && !key.alt) {
    const ch = key.text;
    if (ch === ",") return (moveStep(state, -1), true);
    if (ch === ".") return (moveStep(state, 1), true);
    if (ch === "[") return (adjustKnob(state, -0.05), true);
    if (ch === "]") return (adjustKnob(state, 0.05), true);
    if (ch === "-" || ch === "_") return (adjustVelocity(state, -0.1), true);
    if (ch === "=" || ch === "+") return (adjustVelocity(state, 0.1), true);
    if (ch === "t") return (tapTempo(state), true);
    if (ch === "n") return (cyclePadSample(state), true);
    if (ch === "b") return (toggleMute(state), true);
    if (ch === "p") return (appendChain(state), true);
    if (ch === "m")
      return (state.metronome = !state.metronome, (state.status = `metronome ${state.metronome ? "on" : "off"}`), true);
    if (ch === "l") return (cyclePatternLen(state), true);
    if (ch === "g") return (cycleSwing(state), true);
    if (ch === "?") return (state.help = true, true);
  }

  return false;
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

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

  const bodyRows = rect.rows - 2;
  const padsRows = ROWS * 3;
  const gap = 1;
  const screenRows = bodyRows - padsRows - gap;

  drawHeader(state, frame, { x: 0, y: 0, columns: rect.columns, rows: 1 });
  drawScreen(state, frame, { x: 0, y: 1, columns: rect.columns, rows: screenRows });
  drawPads(state, frame, { x: 0, y: 1 + screenRows + gap, columns: rect.columns, rows: padsRows });
  drawStatus(state, frame, { x: 0, y: rect.rows - 1, columns: rect.columns, rows: 1 });

  if (state.help) drawHelp(state, frame);
  if (state.picking) drawPicker(state, frame);
}

function drawHeader(state: State, frame: Frame, rect: Rect): void {
  paint(frame, rect, { bg: C.panel });

  let x = text(frame, 1, 0, "term-mpc", { fg: C.accent, bold: true });
  x += 2;
  for (let b = 0; b < BANKS; b++) {
    const on = b === state.bank;
    const label = ` ${BANK_NAMES[b]} `;
    paint(frame, { x, y: 0, columns: label.length, rows: 1 }, { bg: on ? C.accent : C.faint });
    text(frame, x, 0, label, { fg: on ? "#000000" : C.muted, bold: on });
    x += label.length + 1;
    if (x > rect.columns - 24) break;
  }

  const pos =
    state.playing && state.step >= 0
      ? `${Math.floor(state.step / 4) + 1}.${(state.step % 4) + 1}`
      : "--.--";
  const transport = `${state.playing ? "▶" : "■"}  ${state.bpm.toFixed(1)}  ${pos}`;
  const tx = Math.max(x + 1, rect.columns - transport.length - 2);
  text(frame, tx, 0, transport, { fg: state.playing ? C.play : C.muted, bold: true });

  const indicators: [string, string][] = [];
  if (state.sampling) indicators.push(["● SMP", C.rec]);
  if (state.recording) indicators.push(["● REC", C.rec]);
  if (state.metronome) indicators.push(["MET", C.muted]);
  if (state.songMode) indicators.push(["SONG", C.play]);
  if (state.inputIndex !== null) indicators.push([`IN${state.inputIndex}`, C.muted]);
  indicators.push([`LOOP ${state.patternLen}`, C.muted]);
  if (state.swing > 0) indicators.push([`SW ${Math.round(state.swing * 100)}`, C.muted]);
  let ix = tx - 2;
  for (const [label, color] of indicators) {
    ix -= label.length + 1;
    if (ix < x + 1) break;
    text(frame, ix, 0, label, { fg: color, bold: label.startsWith("●") });
  }
}

function drawScreen(state: State, frame: Frame, rect: Rect): void {
  const inside = drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style({ fg: C.line }),
    title: " DISPLAY ",
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });

  const sample = sampleOf(state, state.cursor);
  const info: Rect = { x: inside.x + 1, y: inside.y, columns: inside.columns - 2, rows: 1 };
  if (sample) {
    const ch = sample.channels === 1 ? "mono" : "stereo";
    let line = `${sample.name.toUpperCase()}   pad ${state.cursor + 1}   ${(sample.sampleRate / 1000).toFixed(
      1,
    )}kHz ${ch}   ${sample.duration.toFixed(2)}s`;
    if (state.songMode && state.chain.length) {
      line += `   SONG ${state.chainPos + 1}/${state.chain.length}  ${state.chain
        .map((b) => BANK_NAMES[b])
        .join(" ")}`;
    }
    text(frame, info.x, info.y, line, { fg: C.text, bold: true }, info);
  }

  const rest: Rect = { x: inside.x + 1, y: inside.y + 1, columns: inside.columns - 2, rows: inside.rows - 1 };
  if (rest.rows <= 0 || rest.columns < 12) return;

  const seqRows = rest.rows >= 7 ? 4 : rest.rows >= 5 ? 2 : 0;
  const mainRows = rest.rows - seqRows;
  if (mainRows <= 0) return;

  const main: Rect = { x: rest.x, y: rest.y, columns: rest.columns, rows: mainRows };
  const showKnobs = mainRows >= 2 && main.columns >= 44;
  if (showKnobs) {
    const knobWidth = Math.min(30, Math.max(18, Math.floor(main.columns * 0.34)));
    const [wave, knobCol] = split(main, "columns", [-1, knobWidth], 1);
    drawWaveform(state, frame, wave, sample);
    drawKnobs(state, frame, knobCol);
  } else {
    drawWaveform(state, frame, main, sample);
  }

  if (seqRows > 0) {
    drawSequencer(state, frame, { ...rest, y: rest.y + mainRows, rows: seqRows }, sample);
  }
}

function drawWaveform(state: State, frame: Frame, rect: Rect, sample: Sample | undefined): void {
  if (rect.columns < 4 || rect.rows < 1) return;
  const color = sample ? colorOf(sample) : C.muted;

  const hasLabel = rect.rows >= 2;
  if (hasLabel) text(frame, rect.x, rect.y, "waveform", { fg: C.muted }, rect);
  const wave: Rect = hasLabel
    ? { x: rect.x, y: rect.y + 1, columns: rect.columns, rows: rect.rows - 1 }
    : rect;
  if (wave.rows < 1) return;

  const mid = wave.y + Math.floor((wave.rows - 1) / 2);
  text(frame, wave.x, mid, "─".repeat(wave.columns), { fg: C.faint }, wave);

  if (sample) {
    const peaks = sample.peaks;
    const style: StyleInput = { fg: color, bold: true };
    for (let x = 0; x < wave.columns; x++) {
      const b = Math.min(peaks.length - 1, Math.floor((x / wave.columns) * peaks.length));
      const p = peaks[b] ?? 0;
      const half = Math.max(0, Math.round(p * (wave.rows / 2 - 0.4)));
      const top = Math.max(wave.y, mid - half);
      const bot = Math.min(wave.y + wave.rows - 1, mid + half);
      for (let y = top; y <= bot; y++) text(frame, wave.x + x, y, "█", style);
    }
  }

  const trim = state.knobs[0];
  if (trim > 0.01) {
    const mx = wave.x + Math.min(wave.columns - 1, Math.round(trim * wave.columns));
    for (let y = wave.y; y < wave.y + wave.rows; y++) text(frame, mx, y, "│", { fg: C.accent });
  }
}

function drawKnobs(state: State, frame: Frame, rect: Rect): void {
  const labels = ["TRIM", "TUNE", "FLTR"];
  const selectedColor = () => colorOf(sampleOf(state, state.cursor));

  if (rect.rows >= KNOB_COUNT * 2) {
    const rowH = Math.min(Math.floor(rect.rows / KNOB_COUNT), 5);
    for (let k = 0; k < KNOB_COUNT; k++) {
      const y = rect.y + k * rowH;
      if (y + 1 >= rect.y + rect.rows) break;
      const sel = state.knob === k;
      text(frame, rect.x, y, `K${k + 1}`, { fg: sel ? C.accent : C.muted, bold: sel });
      text(frame, rect.x + 4, y, labels[k], { fg: sel ? C.text : C.muted });
      const value = state.knobs[k].toFixed(2);
      text(frame, rect.x + rect.columns - value.length, y, value, { fg: sel ? C.text : C.muted });
      drawMeter(frame, { x: rect.x, y: y + 1, columns: rect.columns, rows: rowH - 1 }, state.knobs[k], {
        style: { fg: sel ? C.accent : selectedColor() },
        track: { fg: "#24262c" },
      });
    }
    return;
  }

  for (let k = 0; k < KNOB_COUNT && k < rect.rows; k++) {
    const y = rect.y + k;
    const sel = state.knob === k;
    text(frame, rect.x, y, `K${k + 1}`, { fg: sel ? C.accent : C.muted, bold: sel }, rect);
    text(frame, rect.x + 3, y, labels[k].slice(0, 3), { fg: sel ? C.text : C.muted }, rect);
    const value = state.knobs[k].toFixed(2);
    const barX = rect.x + 7;
    const barW = Math.max(2, rect.columns - 13);
    if (rect.columns > 10) {
      drawMeter(frame, { x: barX, y, columns: barW, rows: 1 }, state.knobs[k], {
        style: { fg: sel ? C.accent : selectedColor() },
        track: { fg: "#24262c" },
      });
      text(frame, barX + barW + 1, y, value, { fg: sel ? C.text : C.muted }, rect);
    }
  }
}

function drawSequencer(state: State, frame: Frame, rect: Rect, sample: Sample | undefined): void {
  if (rect.rows < 2) return;
  const pad = state.cursor;
  const seq = state.seq[state.bank][pad];
  const color = sample ? colorOf(sample) : C.accent;
  const n = state.patternLen;
  const w = Math.max(2, Math.floor(rect.columns / n));

  if (w >= 4) {
    for (let i = 0; i < n; i += 4) text(frame, rect.x + i * w, rect.y, String(i / 4 + 1), { fg: C.faint }, rect);
  }

  const cy = rect.y + 1;
  for (let i = 0; i < n; i++) {
    const x = rect.x + i * w;
    if (x >= rect.x + rect.columns) break;
    const on = seq[i];
    const isPlay = state.playing && i === state.step;
    const isCursor = i === state.stepCursor;
    const label = (on ? "███" : "···").slice(0, Math.max(1, w - 1));
    let style: StyleInput = on ? { fg: color, bold: true } : { fg: C.faint };
    if (isPlay) style = { fg: "#000000", bg: state.recording ? C.rec : C.accent, bold: true };
    if (isCursor) style = { ...style, underline: true };
    text(frame, x, cy, label, style, rect);
  }

  const cx = rect.x + state.stepCursor * w;
  if (cy + 1 < rect.y + rect.rows) text(frame, cx, cy + 1, "▲", { fg: C.accent }, rect);

  if (cy + 2 < rect.y + rect.rows && sample) {
    text(
      frame,
      rect.x,
      cy + 2,
      `PATTERN  pad ${pad + 1} ${sample.name.replace(".wav", "")}   loop ${n}   step ${
        state.stepCursor + 1
      }/${n}   ${state.recording ? "● REC" : state.playing ? "playing" : "stopped"}`,
      { fg: state.recording ? C.rec : C.muted },
      rect,
    );
  }
}

function drawPads(state: State, frame: Frame, rect: Rect): void {
  const gap = 1;
  const padW = Math.floor((rect.columns - (COLS - 1) * gap) / COLS);
  const padH = 3;
  state.padHits = [];

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const pad = r * COLS + c;
      const box: Rect = { x: rect.x + c * (padW + gap), y: rect.y + r * padH, columns: padW, rows: padH };
      const sample = sampleOf(state, pad);
      const color = colorOf(sample);
      const selected = pad === state.cursor;
      const muted = state.mute[state.bank][pad];
      const v = Math.min(1, Math.max(0, state.flash[pad].update(frame)));
      const live = state.playing && !muted && state.seq[state.bank][pad][Math.max(0, state.step)];

      const inner = drawBox(frame.cells, box, {
        border: selected ? "heavy" : "rounded",
        style: frame.styles.style({ fg: live ? color : selected ? C.selected : C.line }),
      });

      paint(frame, inner, { bg: v > 0.02 ? color : C.panel });
      const hot = v > 0.5;
      const nameFg = hot ? "#000000" : muted ? C.faint : selected ? C.selected : color;
      text(frame, inner.x + 1, inner.y, String(pad + 1).padStart(2, " "), { fg: nameFg, bold: true });
      text(frame, inner.x + 4, inner.y, (sample?.name.replace(".wav", "") ?? "—").toUpperCase(), {
        fg: nameFg,
        bold: selected || hot,
      });

      if (inner.columns > 6) {
        const used = state.seq[state.bank][pad].slice(0, state.patternLen).some(Boolean);
        const markColor = muted ? C.rec : used ? color : C.faint;
        text(frame, inner.x + inner.columns - 2, inner.y, muted ? "M" : used ? "▪" : " ", { fg: markColor, bold: muted });
      }

      // Velocity as a heavy segment along the bottom border (only when reduced).
      const velocity = state.vel[state.bank][pad];
      if (velocity < 0.995 && box.columns > 4) {
        const barY = box.y + box.rows - 1;
        const filled = Math.max(1, Math.round(velocity * (box.columns - 2)));
        for (let i = 0; i < filled; i++) text(frame, box.x + 1 + i, barY, "━", { fg: color });
      }

      state.padHits.push({ ...box, pad });
    }
  }
}

function drawStatus(state: State, frame: Frame, rect: Rect): void {
  paint(frame, rect, { bg: C.panel });
  let status = state.status;
  if (state.sampling) status = `● sampling ${((Date.now() - state.samplingStart) / 1000).toFixed(1)}s — ctrl+e to stop`;
  text(frame, 1, rect.y, status || "ready", { fg: state.recording || state.sampling ? C.rec : C.text }, rect);
  const hint = "? help   space play   ctrl+r rec   ctrl+e sample   m metro   b mute   l loop   p song";
  const hx = rect.columns - hint.length - 2;
  if (hx > 44) text(frame, hx, rect.y, hint, { fg: C.faint }, rect);
}

function drawHelp(state: State, frame: Frame): void {
  const items: [string, string][] = [
    ["1-4 / qwer / asdf / zxcv", "trigger pads"],
    ["mouse click", "trigger pad"],
    ["arrows", "select pad"],
    ["space", "play / stop"],
    ["ctrl+r", "record (overdub) while playing"],
    ["ctrl+e", "sample the audio input into the pad"],
    ["ctrl+d", "choose the input device"],
    ["b", "mute pad in the pattern"],
    ["-  =", "pad velocity down / up"],
    ["m", "metronome on / off"],
    ["l", "loop length: 4 / 8 / 16 / 32"],
    ["g", "swing: 0 / 20 / 40 / 60 %"],
    ["p", "append bank to the song chain"],
    ["ctrl+p", "song mode on / off"],
    ["enter", "toggle the current step"],
    [",  .", "move the step cursor"],
    ["backspace", "clear selected pad's steps"],
    ["delete", "clear the bank's steps"],
    ["tab  [  ]", "select / adjust the Q-Link knobs"],
    ["shift + A/B/C", "switch bank"],
    ["n", "cycle the pad's sample"],
    ["t", "tap tempo"],
    ["ctrl+z / ctrl+y", "undo / redo"],
    ["ctrl+s / ctrl+o", "save / load state.json"],
    ["esc / ctrl+c", "quit"],
  ];
  const keyW = Math.max(...items.map((i) => i[0].length));
  const descW = Math.max(...items.map((i) => i[1].length));
  const width = Math.min(keyW + descW + 4, frame.rect.columns - 4, 80);
  const maxRows = Math.max(4, frame.rect.rows - 4);
  const shown = items.slice(0, maxRows - 2);
  const height = shown.length + 3;
  const box = center(frame.rect, width, height);
  paint(frame, box, { bg: C.bg });
  const inner = drawBox(frame.cells, box, {
    border: "double",
    style: frame.styles.style({ fg: C.accent }),
    title: " HELP ",
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
  text(frame, inner.x, inner.y, "any key closes", { fg: C.faint }, inner);
  shown.forEach(([k, d], i) => {
    text(frame, inner.x, inner.y + 1 + i, k, { fg: C.text, bold: true }, inner);
    text(frame, inner.x + keyW + 2, inner.y + 1 + i, d, { fg: C.muted }, inner);
  });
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
  if (loadState(state)) state.status = "loaded state.json — space to play";
  appRef = runApp({
    view: (frame) => view(state, frame),
    keys: (key) => handleKey(state, key),
    mouse: true,
  });
}

function smoke(): void {
  const state = makeState();
  const cols = Number(process.env.TERM_MPC_COLS) || 100;
  const rows = Number(process.env.TERM_MPC_ROWS) || 32;
  const app = createTestApp({
    view: (frame) => view(state, frame),
    keys: (key) => handleKey(state, key),
    mouse: true,
    columns: cols,
    rows,
  });
  app.press("1");
  app.press("right");
  app.press("r");
  app.press("enter");
  app.press(".");
  app.press("[");
  app.press("l"); // loop length
  app.press("g"); // swing
  app.press("m"); // metronome
  app.press("b"); // mute
  app.press("="); // velocity up
  app.press("-"); // velocity down
  app.press("p"); // append to song chain
  app.press("ctrl+p"); // song mode
  app.press("t");
  app.press("t");
  app.press("ctrl+r"); // record (starts playback)
  const recScreen = app.screen().join("\n");
  app.press("a");
  app.advance(400); // run a few steps
  app.press("space"); // stop
  app.press("ctrl+e"); // no device chosen: opens the input picker
  const pickScreen = app.screen().join("\n");
  if (process.env.TERM_MPC_DUMP_HELP) console.log(pickScreen + "\n");
  app.press("enter"); // choose it (sampling is disabled in smoke mode)
  app.press("backspace");
  app.press("delete");
  app.press("ctrl+z");
  app.press("ctrl+y");
  app.press("?");
  const help = app.screen().join("\n");
  if (process.env.TERM_MPC_DUMP_HELP) console.log(help + "\n");
  app.press("x"); // close help
  const loc = app.find("KICK") ?? app.find("SNARE");
  if (loc) app.click(loc.x + 2, loc.y);
  const screen = app.screen();
  console.log(screen.join("\n"));
  const joined = screen.join("\n");
  const found = {
    title: joined.includes("term-mpc"),
    display: joined.includes("DISPLAY"),
    waveform: joined.includes("waveform"),
    pads: joined.includes("KICK"),
    knobs: joined.includes("K1"),
    help: help.includes("HELP"),
    record: recScreen.includes("REC"),
  };
  console.log("SMOKE:", JSON.stringify(found));
  if (!Object.values(found).every(Boolean)) process.exitCode = 1;
}

main();
