// The bottom line and the help screen, both read from the binding table.
import { center, drawBox, paint, text, type Frame } from "tui";
import { join, relative } from "node:path";
import { BINDINGS, BY_ID, keyLabel, type Binding, type Group } from "./bindings.ts";
import { buttonFor, knobFor } from "./controls.ts";
import { PROJECT_ROOT, RECORD_DIR, SAMPLE_DIR } from "./ctx.ts";
import { LAYOUT, currentName, overrideFile } from "./session.ts";
import { armed } from "./modifiers.ts";
import { engineLine } from "./overlays.ts";
import { currentScreen } from "./screens/index.ts";
import { C, type State } from "./state.ts";

/** "y/h" for a turnable control, "7" for a button. */
export function keysOf(b: Binding, shift: boolean): string {
  if (b.turn) {
    const up = shift ? b.turn.shiftUp?.[0] : b.turn.up[0];
    const down = shift ? b.turn.shiftDown?.[0] : b.turn.down[0];
    return up && down ? `${keyLabel(up)}/${keyLabel(down)}` : "";
  }
  const k = shift ? b.shiftKeys?.[0] : b.keys[0];
  return k ? keyLabel(k) : "";
}

const bind = (id: string) => BY_ID.get(id) as Binding;

/** What K1-K3, B1-B3, the encoder and -/+ do right now, with their keys. */
export function legendLine(state: State): string {
  const shift = armed(state, "shift");
  const screen = currentScreen(state);
  const parts: string[] = [];
  if (state.copy) return "COPY: tap destination pads · ERASE copies · esc cancels";
  if (screen.legend) return screen.legend(state);
  if (armed(state, "erase")) parts.push("ERASE: tap a pad");
  if (shift) parts.push("SHIFT:");
  for (let i = 0; i < 3; i++) {
    const knob = knobFor(state, i, shift);
    if (knob) parts.push(`${keysOf(bind(`k${i + 1}`), shift)} ${knob.label}`);
  }
  for (let i = 0; i < 3; i++) {
    const button = buttonFor(state, i, shift);
    if (button) parts.push(`${keysOf(bind(`b${i + 1}`), shift)} ${button.label}`);
  }
  const enc = bind("encoder");
  if (screen.encoder) parts.push(`${keysOf(enc, false)} ${screen.encoder.label}`);
  if (screen.push) parts.push(`${keyLabel(enc.keys[0])} ${screen.push.label}`);
  if (screen.minusPlus && !state.noteRepeat) parts.push(`${keyLabel(bind("minus").keys[0])}/${keyLabel(bind("plus").keys[0])} ${screen.minusPlus.label}`);
  if (state.noteRepeat) parts.push(`${keyLabel(bind("minus").keys[0])}/${keyLabel(bind("plus").keys[0])} divisions`);
  parts.push("? help");
  return parts.join("  ");
}

const GROUPS: [Group, string][] = [
  ["pad", "PADS (hardware numbering: pad 1 bottom-left; shifted key = SHIFT+pad)"],
  ["screen", "SCREEN CONTROLS"],
  ["mode", "MODE"],
  ["padplay", "PAD PLAY"],
  ["record", "RECORD AND TRANSPORT"],
  ["util", "BUTTONS"],
  ["app", "KEYBOARD ONLY"],
];

export interface HelpRow {
  keys: string;
  label: string;
  shift: string;
  about: string;
}

/** Every binding as a help row, grouped as the panel is. */
export function helpRows(): (HelpRow | { title: string })[] {
  const rows: (HelpRow | { title: string })[] = [];
  for (const [group, title] of GROUPS) {
    rows.push({ title });
    for (const b of BINDINGS.filter((x) => x.group === group)) {
      const keys = b.turn ? keysOf(b, false) : b.keys.map(keyLabel).join(" ");
      const push = b.turn && b.keys.length ? ` ${b.keys.map(keyLabel).join(" ")}` : "";
      const shiftKeys = b.turn ? keysOf(b, true) : (b.shiftKeys ?? []).map(keyLabel).join(" ");
      rows.push({
        keys: keys + push,
        label: b.label,
        shift: b.shiftLabel ? [shiftKeys, b.shiftLabel].filter(Boolean).join(" ") : b.turn?.shiftUp ? `${shiftKeys} SHIFT+${b.label}` : "",
        about: b.help ?? "",
      });
    }
  }
  return rows;
}

/** A path relative to the app when it is inside it. */
const where = (path: string) => (relative(PROJECT_ROOT, path).startsWith("..") ? path : relative(PROJECT_ROOT, path) || ".");

function footer(): string[] {
  return [
    "SHIFT, ERASE: tap once to arm, the next control uses it (or hold, where the terminal reports key release).",
    "MUTE, NOTE REPEAT: tap to toggle.  PAD BANK, SAMPLE, SEQ, TAP TEMPO: hold, then the pad/encoder.",
    "Mouse: click higher on a pad = harder; drag on a pad = pressure; drag knobs/fader; wheel turns them.",
    `samples: ${where(SAMPLE_DIR)}/  new recordings: ${where(RECORD_DIR)}/  project: ${where(overrideFile() ?? join(LAYOUT.projectsDir, currentName()))}`,
    `audio: ${engineLine()}`,
  ];
}

export function drawHelp(state: State, frame: Frame): void {
  const lines: (HelpRow | { title: string } | string)[] = [...helpRows(), "", ...footer()];
  if (state.audioError) lines.push(`last audio error: ${state.audioError.slice(0, 60)}`);
  const width = Math.min(110, frame.rect.columns - 2);
  const perPage = Math.max(3, frame.rect.rows - 4);
  const pages = Math.max(1, Math.ceil(lines.length / perPage));
  state.helpPage = Math.min(state.helpPage, pages - 1);
  const shown = lines.slice(state.helpPage * perPage, (state.helpPage + 1) * perPage);
  const box = center(frame.rect, width, Math.min(frame.rect.rows, shown.length + 2));
  paint(frame, box, { bg: C.bg });
  const inner = drawBox(frame.cells, box, {
    border: "double",
    style: frame.styles.style({ fg: C.accent }),
    title: ` HELP ${state.helpPage + 1}/${pages} — →/← page, any other key closes `,
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
  const keyW = 12;
  const labelW = 14;
  const shiftW = Math.min(24, Math.max(0, inner.columns - keyW - labelW - 20));
  shown.forEach((row, i) => {
    const y = inner.y + i;
    if (typeof row === "string") {
      text(frame, inner.x, y, row, { fg: C.muted }, inner);
      return;
    }
    if ("title" in row) {
      text(frame, inner.x, y, row.title, { fg: C.accent, bold: true }, inner);
      return;
    }
    text(frame, inner.x, y, row.keys.slice(0, keyW - 1), { fg: C.text, bold: true }, inner);
    text(frame, inner.x + keyW, y, row.label.slice(0, labelW - 1), { fg: C.accent }, inner);
    if (shiftW > 0) text(frame, inner.x + keyW + labelW, y, row.shift.slice(0, shiftW - 1), { fg: C.rec }, inner);
    text(frame, inner.x + keyW + labelW + shiftW, y, row.about, { fg: C.muted }, inner);
  });
}
