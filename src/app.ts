// term-mpc: a terminal MPC-style sample device.
//
// Layout mirrors the hardware: a display screen across the top (sample info,
// real waveform, Q-Link knobs, 16-step pattern for the selected pad) and the
// 4x4 pad grid along the bottom, with a header/transport and a status line.
//
// Audio: afplay one-shots (polyphonic). TUNE is instant (playback rate);
// TRIM and FILTER are rendered by ffmpeg into a cache. See src/audio.ts.
import { join } from "node:path";
import {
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
import { triggerSample } from "./audio.ts";
import { loadWav, type Sample } from "./wav.ts";

const SAMPLE_DIR = join(import.meta.dirname, "..", "samples");
const SAMPLE_FILES = ["kick.wav", "snare.wav", "hihat.wav", "clap.wav"];
const SMOKE = process.env.TERM_MPC_SMOKE === "1";

const ROWS = 4;
const COLS = 4;
const PADS = ROWS * COLS;
const STEPS = 16;
const BANKS = 3;
const BANK_NAMES = ["A", "B", "C"];
const PAD_KEYS = "1234qwerasdfzxcv"; // 4x4 grid, left-to-right, top-to-bottom
const DEFAULT_BPM = 120;
const KNOB_COUNT = 3;

const SAMPLE_COLORS: Record<string, string> = {
  "kick.wav": "#ff6b6b",
  "snare.wav": "#ffd166",
  "hihat.wav": "#4dd0e1",
  "clap.wav": "#c77dff",
  "tick.wav": "#9fe870",
};

const C = {
  bg: "#0e0f12",
  panel: "#15171c",
  line: "#3a3d45",
  text: "#d7dae0",
  muted: "#7c828e",
  faint: "#4a4e57",
  accent: "#ffb454",
  play: "#7cfc9a",
  selected: "#ffffff",
};

const samples: Sample[] = SAMPLE_FILES.map((f) => loadWav(join(SAMPLE_DIR, f))).filter(
  (s): s is Sample => s !== null,
);

interface Snapshot {
  pads: number[][];
  seq: boolean[][][];
}

interface HitRect extends Rect {
  pad: number;
}

interface State {
  bank: number;
  /** Selected pad (0..15). */
  cursor: number;
  /** Step being edited (0..15). */
  stepCursor: number;
  /** [bank][pad] = index into samples. */
  pads: number[][];
  /** [bank][pad][step] = on/off. */
  seq: boolean[][][];
  /** [trim, tune, filter], each 0..1. */
  knobs: number[];
  knob: number;
  bpm: number;
  taps: number[];
  playing: boolean;
  playStart: number;
  step: number;
  lastStep: number;
  status: string;
  undo: Snapshot[];
  redo: Snapshot[];
  flash: Spring[];
  padHits: HitRect[];
}

function makeState(): State {
  const n = Math.max(1, samples.length);
  const pads = Array.from({ length: BANKS }, (_, b) =>
    Array.from({ length: PADS }, (_, i) => (i + b) % n),
  );
  const seq = Array.from({ length: BANKS }, () =>
    Array.from({ length: PADS }, () => new Array<boolean>(STEPS).fill(false)),
  );
  return {
    bank: 0,
    cursor: 0,
    stepCursor: 0,
    pads,
    seq,
    knobs: [0, 0.5, 1], // no trim, unity tune, filter open
    knob: 0,
    bpm: DEFAULT_BPM,
    taps: [],
    playing: false,
    playStart: -1,
    step: -1,
    lastStep: -1,
    status: "ready — hit a pad, space to play",
    undo: [],
    redo: [],
    flash: Array.from({ length: PADS }, () => createSpring(0, { stiffness: 320, damping: 26 })),
    padHits: [],
  };
}

let appRef: { redraw: () => void; exit: (code?: number) => void } | null = null;
const onAudioReady = () => appRef?.redraw();

function sampleOf(state: State, pad: number): Sample | undefined {
  return samples[state.pads[state.bank][pad]];
}

function colorOf(sample: Sample | undefined): string {
  return (sample && SAMPLE_COLORS[sample.name]) || C.muted;
}

function snapshot(state: State): Snapshot {
  return {
    pads: state.pads.map((row) => [...row]),
    seq: state.seq.map((bank) => bank.map((pad) => [...pad])),
  };
}

function restore(state: State, snap: Snapshot): void {
  state.pads = snap.pads.map((row) => [...row]);
  state.seq = snap.seq.map((bank) => bank.map((pad) => [...pad]));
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

function fire(state: State, pad: number, select: boolean, silent = false): void {
  if (select) state.cursor = pad;
  const sample = sampleOf(state, pad);
  if (!sample) return;
  const spring = state.flash[pad];
  spring.set(1);
  spring.to(0);
  if (!SMOKE) {
    triggerSample(sample, { trim: state.knobs[0], tune: state.knobs[1], filter: state.knobs[2] }, onAudioReady);
  }
  if (!silent) state.status = `▸ pad ${pad + 1}  ${sample.name}`;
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

function togglePlay(state: State): void {
  state.playing = !state.playing;
  state.playStart = -1;
  state.step = -1;
  state.lastStep = -1;
  state.status = state.playing ? "▶ play" : "■ stop";
}

function advanceTransport(state: State, frame: Frame): void {
  if (!state.playing) return;
  frame.animate();
  if (state.playStart < 0) {
    state.playStart = frame.time;
    state.lastStep = -1;
  }
  const stepMs = 60000 / state.bpm / 4;
  const step = Math.floor((frame.time - state.playStart) / stepMs) % STEPS;
  state.step = step;
  if (step !== state.lastStep) {
    state.lastStep = step;
    for (let pad = 0; pad < PADS; pad++) {
      if (state.seq[state.bank][pad][step]) fire(state, pad, false, true);
    }
  }
}

function toggleStep(state: State): void {
  pushUndo(state);
  const pad = state.cursor;
  const next = !state.seq[state.bank][pad][state.stepCursor];
  state.seq[state.bank][pad][state.stepCursor] = next;
  state.status = `step ${state.stepCursor + 1} ${next ? "on" : "off"}  pad ${pad + 1}`;
}

function moveStep(state: State, delta: number): void {
  state.stepCursor = (state.stepCursor + delta + STEPS) % STEPS;
  state.status = `step ${state.stepCursor + 1}/${STEPS}`;
}

function cyclePadSample(state: State): void {
  if (samples.length < 2) return;
  pushUndo(state);
  const pad = state.cursor;
  state.pads[state.bank][pad] = (state.pads[state.bank][pad] + 1) % samples.length;
  state.status = `pad ${pad + 1} → ${samples[state.pads[state.bank][pad]].name}`;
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

function handleMouse(state: State, key: Key): boolean {
  const m = key.mouse;
  if (!m) return true;
  if (m.action === "press" && m.button === "left") {
    const hit = state.padHits.find(
      (h) => m.x >= h.x && m.x < h.x + h.columns && m.y >= h.y && m.y < h.y + h.rows,
    );
    if (hit) {
      fire(state, hit.pad, true);
      return true;
    }
  }
  return true;
}

function handleKey(state: State, key: Key): boolean {
  // Quit.
  if (key.name === "escape" || matchesShortcut(key, "ctrl+c")) {
    appRef?.exit(0);
    return true;
  }

  if (key.name === "mouse") return handleMouse(state, key);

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

  // Transport / navigation.
  if (key.name === "space") {
    togglePlay(state);
    return true;
  }
  if (key.name === "enter") {
    toggleStep(state);
    return true;
  }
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
    if (ch === "t") return (tapTempo(state), true);
    if (ch === "n") return (cyclePadSample(state), true);
  }

  // Undo / redo.
  if (matchesShortcut(key, "ctrl+z")) return (doUndo(state), true);
  if (matchesShortcut(key, "ctrl+y")) return (doRedo(state), true);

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

  const header: Rect = { x: 0, y: 0, columns: rect.columns, rows: 1 };
  const status: Rect = { x: 0, y: rect.rows - 1, columns: rect.columns, rows: 1 };
  const contentColumns = rect.columns;

  const padH = 3;
  const padsRows = ROWS * padH;
  const gap = 1;
  const bodyRows = rect.rows - 2;
  const screenRows = bodyRows - padsRows - gap;

  const screen: Rect = { x: 0, y: 1, columns: contentColumns, rows: screenRows };
  const pads: Rect = {
    x: 0,
    y: 1 + screenRows + gap,
    columns: contentColumns,
    rows: padsRows,
  };

  drawHeader(state, frame, header);
  drawScreen(state, frame, screen);
  drawPads(state, frame, pads);
  drawStatus(state, frame, status);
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
    if (x > rect.columns - 20) break;
  }

  const bar = state.playing && state.step >= 0 ? Math.floor(state.step / 4) + 1 : 1;
  const beat = state.playing && state.step >= 0 ? (state.step % 4) + 1 : 1;
  const right = `${state.playing ? "▶" : "■"}   ${state.bpm.toFixed(1)} BPM   ${bar}.${beat}`;
  const rx = Math.max(x + 1, rect.columns - right.length - 2);
  text(frame, rx, 0, right, {
    fg: state.playing ? C.play : C.muted,
    bold: true,
  });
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
    text(
      frame,
      info.x,
      info.y,
      `${sample.name.toUpperCase()}   pad ${state.cursor + 1}   ${(sample.sampleRate / 1000).toFixed(
        1,
      )}kHz ${ch}   ${sample.duration.toFixed(2)}s`,
      { fg: C.text, bold: true },
      info,
    );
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

  // baseline
  const mid = wave.y + Math.floor((wave.rows - 1) / 2);
  text(frame, wave.x, mid, "─".repeat(wave.columns), { fg: C.faint }, wave);

  if (!sample) return;
  const peaks = sample.peaks;
  const style: StyleInput = { fg: color, bold: true };
  for (let x = 0; x < wave.columns; x++) {
    const b = Math.min(peaks.length - 1, Math.floor((x / wave.columns) * peaks.length));
    const p = peaks[b] ?? 0;
    const half = Math.max(0, Math.round(p * (wave.rows / 2 - 0.4)));
    const top = Math.max(wave.y, mid - half);
    const bot = Math.min(wave.y + wave.rows - 1, mid + half);
    for (let y = top; y <= bot; y++) {
      text(frame, wave.x + x, y, "█", style);
    }
  }

  // TRIM start marker.
  const trim = state.knobs[0];
  if (trim > 0.01) {
    const mx = wave.x + Math.min(wave.columns - 1, Math.round(trim * wave.columns));
    for (let y = wave.y; y < wave.y + wave.rows; y++) {
      text(frame, mx, y, "│", { fg: C.accent });
    }
  }
}

function drawKnobs(state: State, frame: Frame, rect: Rect): void {
  const labels = ["TRIM", "TUNE", "FLTR"];
  const colorOfSelected = () => colorOf(sampleOf(state, state.cursor));

  if (rect.rows >= KNOB_COUNT * 2) {
    // Roomy: a label row plus meter rows for each knob.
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
        style: { fg: sel ? C.accent : colorOfSelected() },
        track: { fg: "#24262c" },
      });
    }
    return;
  }

  // Compact: one row per knob.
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
        style: { fg: sel ? C.accent : colorOfSelected() },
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
  const w = Math.max(3, Math.floor(rect.columns / STEPS));

  // Beat ruler.
  for (let i = 0; i < STEPS; i += 4) {
    text(frame, rect.x + i * w, rect.y, String(i / 4 + 1), { fg: C.faint }, rect);
  }

  const cy = rect.y + 1;
  for (let i = 0; i < STEPS; i++) {
    const x = rect.x + i * w;
    const on = seq[i];
    const isPlay = state.playing && i === state.step;
    const isCursor = i === state.stepCursor;
    const label = (on ? "███" : "···").slice(0, Math.max(1, w - 1));
    let style: StyleInput = on ? { fg: color, bold: true } : { fg: C.faint };
    if (isPlay) style = { fg: "#000000", bg: C.accent, bold: true };
    if (isCursor) style = { ...style, underline: true };
    if (x < rect.x + rect.columns) text(frame, x, cy, label, style, rect);
  }

  const cx = rect.x + state.stepCursor * w;
  if (cy + 1 < rect.y + rect.rows) text(frame, cx, cy + 1, "▲", { fg: C.accent }, rect);

  if (cy + 2 < rect.y + rect.rows && sample) {
    text(
      frame,
      rect.x,
      cy + 2,
      `PATTERN  pad ${pad + 1} ${sample.name.replace(".wav", "")}   step ${
        state.stepCursor + 1
      }/${STEPS}   ${state.playing ? "playing" : "stopped"}`,
      { fg: C.muted },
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
      const box: Rect = {
        x: rect.x + c * (padW + gap),
        y: rect.y + r * padH,
        columns: padW,
        rows: padH,
      };
      const sample = sampleOf(state, pad);
      const color = colorOf(sample);
      const selected = pad === state.cursor;
      const v = Math.min(1, Math.max(0, state.flash[pad].update(frame)));

      const inner = drawBox(frame.cells, box, {
        border: selected ? "heavy" : "rounded",
        style: frame.styles.style({ fg: selected ? C.selected : C.line }),
      });

      paint(frame, inner, { bg: v > 0.02 ? color : C.panel });
      const hot = v > 0.5;
      const nameFg = hot ? "#000000" : selected ? C.selected : color;
      text(frame, inner.x + 1, inner.y, String(pad + 1).padStart(2, " "), {
        fg: nameFg,
        bold: true,
      });
      text(frame, inner.x + 4, inner.y, (sample?.name.replace(".wav", "") ?? "—").toUpperCase(), {
        fg: nameFg,
        bold: selected || hot,
      });

      state.padHits.push({ ...box, pad });
    }
  }
}

function drawStatus(state: State, frame: Frame, rect: Rect): void {
  paint(frame, rect, { bg: C.panel });
  text(frame, 1, rect.y, state.status || "ready", { fg: C.text }, rect);
  const hint = "space:play  enter:step  , .:move  tab:knob  [ ]:adjust  n:sample  esc:quit";
  const hx = rect.columns - hint.length - 2;
  if (hx > 40) text(frame, hx, rect.y, hint, { fg: C.faint }, rect);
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
  app.press("space");
  app.press("enter");
  app.press(".");
  app.press("[");
  app.press("t");
  app.press("t");
  app.press("shift+a");
  app.press("n");
  app.press("ctrl+z");
  app.press("ctrl+y");
  const loc = app.find("1 KICK") ?? app.find("KICK");
  if (loc) app.click(loc.x + 2, loc.y);
  app.advance(50);
  const screen = app.screen();
  console.log(screen.join("\n"));
  const joined = screen.join("\n");
  const found = {
    title: joined.includes("term-mpc"),
    display: joined.includes("DISPLAY"),
    waveform: joined.includes("waveform"),
    pads: joined.includes("KICK"),
    knobs: joined.includes("K1"),
  };
  console.log("SMOKE:", JSON.stringify(found));
  if (!Object.values(found).every(Boolean)) process.exitCode = 1;
}

main();
