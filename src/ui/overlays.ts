import { center, drawBox, paint, text, type Frame } from "tui";
import { link, rt } from "./ctx.ts";
import { isSystemName } from "./screens/record.ts";
import { C, type State } from "./state.ts";

export function drawIntro(state: State, frame: Frame): void {
  const lines: string[] = [
    "term-mpc is a sampler — like an Akai MPC Sample, in your terminal.",
    "",
    "Two modes to learn first:",
    "  SAMPLE ^A  your sound palette: load or record a sound onto each pad,",
    "             then trim, tune, filter or chop it.",
    "  SEQ ^W     patterns of those sounds: each pad picks a sequence;",
    "             ^R arms, space plays and records what you tap, . stops.",
    "  SONG R     chains the sequences into a song and exports it.",
    "",
    "Pads: z x c v / a s d f / q w e r / 1 2 3 4 (pad 1 bottom-left).",
    "tab is SHIFT: tab then a pad runs the red function under it.",
    "ctrl+g opens the lessons: a first song, drums, chopping, sampling, more.",
    "",
    "  esc goes back · ? lists every key · ctrl+c quits",
  ];

  const width = Math.min(76, frame.rect.columns - 4);
  const box = center(frame.rect, width, lines.length + 3);
  state.introRect = box;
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
    return `no output sink${why} — ${rt.backend.player} one-shots, no live tone controls`;
  }
  const latency = st ? ` · ~${st.latencyMs.toFixed(0)} ms latency` : "";
  return `${link.host.sinkKind} sink · engine ${link.host.mode}${latency}`;
}
