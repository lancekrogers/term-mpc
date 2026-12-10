import { center, drawBox, paint, text, type Frame } from "tui";
import { relative } from "node:path";
import { PROJECT_ROOT, RECORD_DIR, SAMPLE_DIR, STATE_PATH, link } from "./ctx.ts";
import { isSystemName } from "./screens/record.ts";
import { C, type State, padName } from "./state.ts";

export function drawHelp(state: State, frame: Frame): void {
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

export function drawIntro(state: State, frame: Frame): void {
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

export function drawBrowser(state: State, frame: Frame): void {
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

export function drawPicker(state: State, frame: Frame): void {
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
export function engineLine(): string {
  const st = link.status;
  if (!link.host) return "engine not started";
  if (link.fallback) {
    const why = link.host.sinkError ? ` (${link.host.sinkError.slice(0, 40)})` : "";
    return `no output sink${why} — afplay one-shots, no live tone controls`;
  }
  const latency = st ? ` · ~${st.latencyMs.toFixed(0)} ms latency` : "";
  return `${link.host.sinkKind} sink · engine ${link.host.mode}${latency}`;
}
