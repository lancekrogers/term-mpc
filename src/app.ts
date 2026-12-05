import { createTestApp, runApp } from "tui";
import { createStyles } from "../node_modules/tui/dist/cells/style.js";
import { createCells } from "../node_modules/tui/dist/cells/cells.js";
import { center, inset, paint, split, text } from "./app/frame.js";
import { defaultTheme } from "./app/theme.js";
import { drawBox } from "./draw/box.js";
import { createCanvas, drawCanvas } from "./draw/canvas.js";
import { createKeyReader, matchesShortcut } from "./terminal/keys.js";
import { bindTerminal } from "./terminal/terminal.js";
import { controllable } from "./primitive/primitive.js";
import { spawn } from "node:child_process";

// Sample files available
const SAMPLE_FILES = ["kick.wav", "snare.wav", "hihat.wav", "clap.wav"];

// Grid: 4 rows, 4 columns = 16 pads
const ROWS = 4;
const COLS = 4;

// Map pad index to sample file (cycles through available files)
const padSample = new Array(COLS * ROWS).fill(null);
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    const idx = r * COLS + c;
    padSample[idx] = SAMPLE_FILES[idx % SAMPLE_FILES.length];
  }
}

// Placeholder waveform values (one per pad, updated on keypress)
const waveformValues = new Array(COLS * ROWS).fill(0);

// Create the app
const app = createTestApp({ rows: ROWS, columns: COLS });

// Bind terminal (basic options)
bindTerminal({
  input: app.input,
  output: app.output,
  inline: false,
  plain: false,
  keyEvents: false,
  mouse: false,
  onKey: (item) => {
    // Simple key handling
    if (item.name === "char" && item.text === "a") {
      // Shift+A -> bank A
      if (item.ctrl || item.alt || item.shift) {
        console.log("Bank A pressed:", item.text);
      }
    } else if (item.name === "char" && item.text === "b") {
      console.log("Bank B pressed:", item.text);
    } else if (item.name === "char" && item.text === "c") {
      console.log("Bank C pressed:", item.text);
    } else if (item.name === "char" && item.text === "k") {
      // Play kick
      const idx = item.text.charCodeAt(0) - 97; // 'k' -> 0
      const file = SAMPLE_FILES[idx % SAMPLE_FILES.length];
      console.log("Playing", file);
      spawn("afplay", [file], { stdio: "ignore" });
    } else if (item.name === "char" && item.text === "s") {
      const file = SAMPLE_FILES[1 % SAMPLE_FILES.length];
      console.log("Playing", file);
      spawn("afplay", [file], { stdio: "ignore" });
    } else if (item.name === "char" && item.text === "h") {
      const file = SAMPLE_FILES[2 % SAMPLE_FILES.length];
      console.log("Playing", file);
      spawn("afplay", [file], { stdio: "ignore" });
    } else if (item.name === "char" && item.text === "cl") {
      const file = SAMPLE_FILES[3 % SAMPLE_FILES.length];
      console.log("Playing", file);
      spawn("afplay", [file], { stdio: "ignore" });
    } else if (item.name === "char" && item.text === "t") {
      console.log("Tap tempo");
    } else if (item.name === "char" && item.text === "z") {
      console.log("Undo/redo");
    } else if (item.name === "char" && item.text === "y") {
      console.log("Redo");
    } else if (item.name === "char" && item.text === "+" ) {
      console.log("Tap tempo");
    } else if (item.name === "char" && item.text === "a") {
      // Bank A
    } else if (item.name === "char" && item.text === "b") {
      // Bank B
    } else if (item.name === "char" && item.text === "c") {
      // Bank C
    } else if (item.name === "char" && item.text === "k") {
      // Kick
    } else if (item.name === "char" && item.text === "sn") {
      // Snare
    } else if (item.name === "char" && item.text === "hh") {
      // Hihat
    } else if (item.name === "char" && item.text === "cl") {
      // Clap
    } else if (item.name === "char" && item.text === "t") {
      // Tap tempo
    } else if (item.name === "char" && item.text === "z") {
      // Undo/redo
    } else {
      // Default: no action
    }
  },
});

// Set up the frame
const cells = createCells(COLS, ROWS);
const styles = createStyles();
const frame = createFrame(cells, styles, () => {}, defaultTheme);
frame.center = center(frame.rect, 4, 2); // center grid
frame.inset = inset(frame.rect, 1, 1); // slight inset
frame.paint = paint(frame.cells, frame.rect, styles);
frame.text = text(frame.cells, 0, 0, "Term-MPC");
frame.split = split(frame.rect, "rows", [4, 4]); // 4 rows
frame.setCell = (x: number, y: number, codePoint: number, style: number = 0) => {
  const cell = setCell(frame.cells, x, y, codePoint, style);
  frame.drawn.push(cell);
};

// Draw the grid border
drawBox(frame.cells, frame.rect, { border: "rounded" });

// Waveform view: simple sparkline using drawSparkline? We'll skip.

// Apply bank switching: maybe focus different rows.
// Knobs: K1-K3 mapped to trim/tune/filter labels. We'll just log.

// Undo/redo: not implemented.

// Tap tempo: maybe press 't' to toggle tempo.

// Step sequencer: maybe use a separate view.

// Finally, run the app
runApp();
