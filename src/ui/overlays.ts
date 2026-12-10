import { center, drawBox, paint, text, type Frame } from "tui";
import { relative } from "node:path";
import { PROJECT_ROOT, RECORD_DIR, SAMPLE_DIR, STATE_PATH, link } from "./ctx.ts";
import { isSystemName } from "./screens/record.ts";
import { C, type State, padName } from "./state.ts";

export function drawIntro(state: State, frame: Frame): void {
  const lines: string[] = [
    "term-mpc is a sampler — like an Akai MPC Sample, in your terminal.",
    "",
    "  1.  Tap the pads to hear sounds (or click: higher = harder).",
    "      pads 1-16: z x c v / a s d f / q w e r / 1 2 3 4",
    "  2.  space plays the beat. F10 (or ctrl+r) records what you tap.",
    "  3.  tab is SHIFT: tab then a pad runs the function under it.",
    "      y/h u/j i/k turn K1-K3; 7 8 9 are B1-B3; F1 SAMPLE, F2 SEQ.",
    "",
    "  esc goes back · ? lists every key · ctrl+c quits",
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
