// term-mpc: a Terminal MPC-style sample device.
// 4x4 pad grid, waveform view, three banks (Shift+A/B/C), FX knobs K1-K3,
// undo/redo, tap tempo, and afplay one-shot playback of the WAV samples.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  createTestApp,
  drawBox,
  drawSparkline,
  runApp,
  text,
  type Key,
} from "tui";

const SAMPLES = ["kick.wav", "snare.wav", "hihat.wav", "clap.wav"];
const SAMPLE_DIR = join(import.meta.dirname, "..", "samples");
const ROWS = 4;
const COLS = 4;
const BANKS = 3;
const BANK_NAMES = ["A", "B", "C"];
const WAVE_HISTORY = 32;

interface State {
  bank: number;
  cursor: { r: number; c: number };
  /** Pad sample assignment per bank: [bank][pad] = sample index. */
  pads: number[][];
  /** Amplitude history for the waveform view, one value per trigger. */
  wave: number[];
  /** Selected FX knob index (0..2) and the knob values. */
  knob: number;
  knobs: number[];
  /** Tap tempo: recent tap timestamps and the derived BPM (0 = not tapping). */
  taps: number[];
  bpm: number;
  /** Undo/redo stacks of pad assignments. */
  undo: number[][][];
  redo: number[][][];
  /** Last action, for the status line. */
  status: string;
}

function makeState(): State {
  const pads = Array.from({ length: BANKS }, () =>
    Array.from({ length: ROWS * COLS }, (_, i) => i % SAMPLES.length),
  );
  return {
    bank: 0,
    cursor: { r: 0, c: 0 },
    pads,
    wave: new Array(WAVE_HISTORY).fill(0),
    knob: 0,
    knobs: [0.5, 0.5, 0.5],
    taps: [],
    bpm: 0,
    undo: [],
    redo: [],
    status: "",
  };
}

function playSample(name: string): void {
  const path = join(SAMPLE_DIR, name);
  if (!existsSync(path)) return;
  spawn("afplay", [path], { stdio: "ignore" });
}

function triggerPad(state: State): void {
  const idx = state.cursor.r * COLS + state.cursor.c;
  const sample = SAMPLES[state.pads[state.bank][idx]];
  playSample(sample);
  // A stable pseudo-amplitude so the waveform view has something to show.
  const amp = 0.4 + ((idx * 7 + state.bank * 3) % 10) / 20;
  state.wave = [...state.wave.slice(1), amp];
  state.status = `bank ${BANK_NAMES[state.bank]} pad ${idx + 1}: ${sample}`;
}

function cyclePad(state: State): void {
  const idx = state.cursor.r * COLS + state.cursor.c;
  state.undo.push(state.pads.map((row) => [...row]));
  state.redo = [];
  state.pads[state.bank][idx] =
    (state.pads[state.bank][idx] + 1) % SAMPLES.length;
  state.status = `assigned pad ${idx + 1} to ${SAMPLES[state.pads[state.bank][idx]]}`;
}

function undo(state: State): void {
  const prev = state.undo.pop();
  if (!prev) return;
  state.redo.push(state.pads.map((row) => [...row]));
  state.pads = prev;
  state.status = "undo";
}

function redo(state: State): void {
  const next = state.redo.pop();
  if (!next) return;
  state.undo.push(state.pads.map((row) => [...row]));
  state.pads = next;
  state.status = "redo";
}

function tapTempo(state: State): void {
  const now = Date.now();
  state.taps = [...state.taps.filter((t) => now - t < 4000), now];
  if (state.taps.length < 2) {
    state.status = "tap tempo: keep tapping";
    return;
  }
  const last = state.taps.length;
  const gaps: number[] = [];
  for (let i = 1; i < state.taps.length; i++) {
    gaps.push(state.taps[i] - state.taps[i - 1]);
  }
  const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  if (avg < 1) {
    state.status = "tap tempo: too fast, tap again";
    return;
  }
  state.bpm = Math.round(60000 / avg);
  state.status = `tap tempo: ${state.bpm} BPM (${last} taps)`;
}

function handleKey(state: State, key: Key): void {
  if (key.name === "char" || key.name === "escape") {
    if (key.text === "q" || key.name === "escape") {
      state.status = "quit";
      return;
    }
    if (key.shift && /^[ABC]$/.test(key.text)) {
      state.bank = BANK_NAMES.indexOf(key.text.toUpperCase());
      state.status = `bank ${BANK_NAMES[state.bank]}`;
      return;
    }
    if (key.text === " ") {
      triggerPad(state);
      return;
    }
    if (key.text === "a") {
      state.cursor.c = (state.cursor.c + COLS - 1) % COLS;
      return;
    }
    if (key.text === "d") {
      state.cursor.c = (state.cursor.c + 1) % COLS;
      return;
    }
    if (key.text === "w") {
      state.cursor.r = (state.cursor.r + ROWS - 1) % ROWS;
      return;
    }
    if (key.text === "s") {
      state.cursor.r = (state.cursor.r + 1) % ROWS;
      return;
    }
    if (key.text === "z") {
      undo(state);
      return;
    }
    if (key.text === "y") {
      redo(state);
      return;
    }
    if (key.text === "t") {
      tapTempo(state);
      return;
    }
    if (key.text >= "1" && key.text <= "3") {
      state.knob = Number(key.text) - 1;
      state.status = `knob K${key.text} selected`;
      return;
    }
    if (key.text === "[" || key.text === "]") {
      const step = key.text === "]" ? 0.1 : -0.1;
      state.knobs[state.knob] = Math.min(
        1,
        Math.max(0, state.knobs[state.knob] + step),
      );
      state.status = `K${state.knob + 1} = ${state.knobs[state.knob].toFixed(1)}`;
      return;
    }
  }
}

function view(state: State, frame: import("tui").Frame): void {
  const rect = frame.rect;
  const st = (input: import("tui").StyleInput) => frame.styles.style(input);

  text(frame, 0, 0, ` term-mpc  bank ${BANK_NAMES[state.bank]}  ${state.bpm ? `${state.bpm} BPM` : "-- BPM"} `, frame.theme.primary);

  // Pad grid: 4 rows x 4 columns on the left, each pad a small boxed cell.
  const padW = 10;
  const padH = 3;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const idx = r * COLS + c;
      const x = rect.x + c * (padW + 1);
      const y = rect.y + 1 + r * padH;
      const box = { x, y, columns: padW, rows: padH };
      const cursorHere = state.cursor.r === r && state.cursor.c === c;
      const inner = drawBox(frame.cells, box, {
        border: "rounded",
        style: st(cursorHere ? frame.theme.selected : frame.theme.muted),
      });
      text(
        frame,
        inner.x,
        inner.y,
        `${idx + 1} ${SAMPLES[state.pads[state.bank][idx]].replace(".wav", "")}`,
        cursorHere ? frame.theme.highlight : frame.theme.border,
        inner,
      );
    }
  }

  // Right of the grid: waveform, knobs, help.
  const rx = rect.x + COLS * (padW + 1);
  const rw = rect.x + rect.columns - rx - 1;
  if (rw > 6) {
    text(frame, rx, rect.y + 1, "waveform", frame.theme.muted);
    drawSparkline(
      frame,
      { x: rx, y: rect.y + 2, columns: rw, rows: 3 },
      state.wave,
      { style: st(frame.theme.primary) },
    );

    text(frame, rx, rect.y + 6, "FX knobs", frame.theme.muted);
    for (let k = 0; k < 3; k++) {
      const sel = state.knob === k ? ">" : " ";
      text(
        frame,
        rx,
        rect.y + 7 + k,
        `${sel}K${k + 1} ${"#".repeat(Math.round(state.knobs[k] * 8))}`,
        state.knob === k ? frame.theme.highlight : frame.theme.border,
        { x: rx, y: rect.y + 7 + k, columns: rw, rows: 1 },
      );
    }

    text(frame, rx, rect.y + 11, "keys", frame.theme.muted);
    const help = [
      "wsad move",
      "space play",
      "1-3  knob",
      "[ ]  tune",
      "A/B/C bank",
      "t    tap",
      "z/y  undo",
      "q    quit",
    ];
    help.forEach((line, i) =>
      text(frame, rx, rect.y + 12 + i, line, frame.theme.muted, {
        x: rx,
        y: rect.y + 12 + i,
        columns: rw,
        rows: 1,
      }),
    );
  }

  text(frame, 0, rect.y + rect.rows - 1, ` ${state.status || "ready"} `, frame.theme.muted);
}

function makeOptions() {
  const state = makeState();
  return {
    state,
    view: (frame: import("tui").Frame) => view(state, frame),
    keys: (key: Key, _frame: import("tui").Frame) => {
      const before = state.status;
      handleKey(state, key);
      if (state.status === "quit") {
        // Let the caller stop; signal via a thrown sentinel handled below.
        throw new Error("__quit__");
      }
      return state.status !== before;
    },
  };
}

function main(): void {
  if (process.env.TERM_MPC_SMOKE === "1") {
    smoke();
    return;
  }
  const options = makeOptions();
  const app = runApp({
    view: options.view,
    keys: options.keys,
    rows: 18,
    fps: 10,
  });
  try {
    // The keys handler throws on quit; nothing to do here.
    void app;
  } catch {
    /* unreachable */
  }
}

function smoke(): void {
  const options = makeOptions();
  const app = createTestApp({
    view: options.view,
    keys: (key, frame) => {
      try {
        return options.keys(key, frame);
      } catch (err) {
        if ((err as Error).message === "__quit__") {
          // Test app has no exit path here; record and continue.
          return true;
        }
        throw err;
      }
    },
    columns: 60,
    rows: 18,
  });
  app.press("space"); // trigger pad 1
  app.press("d"); // move right
  app.press("space"); // trigger pad 2
  app.press("t"); // tap tempo
  app.press("t");
  app.type("z"); // cycle? no: z is undo (nothing to undo, no error)
  app.type("y"); // redo
  app.type("A"); // bank A (already A)
  app.press("space");
  const screen = app.screen();
  console.log(screen.join("\n"));
  const found = {
    grid: screen.some((line) => line.includes("kick")),
    bank: screen.some((line) => line.includes("bank A")),
    wave: screen.some((line) => line.includes("waveform")),
    knobs: screen.some((line) => line.includes("K1")),
  };
  console.log("SMOKE:", JSON.stringify(found));
  if (Object.values(found).every(Boolean)) {
    console.log("SMOKE OK");
  } else {
    process.exitCode = 1;
  }
}

main();