// The hardware's look in terminal cells: filled button caps in the panel's
// colours (bright = in effect, normal = available, dark = nothing to do
// here), round knobs, the encoder wheel, the five-LED meters and the one
// large bank letter.
import { text, type Frame, type Rect } from "tui";

export type Light = "lit" | "on" | "off";
/** Cap background and text, per light. */
type Cap = Record<Light, [bg: number, fg: number]>;

const GREY: Cap = { lit: [254, 16], on: [245, 16], off: [236, 241] };
const MODE: Cap = { lit: [252, 16], on: [238, 255], off: [235, 241] };
const ORANGE: Cap = { lit: [208, 16], on: [130, 230], off: [52, 95] };
const BLUE: Cap = { lit: [39, 16], on: [25, 195], off: [17, 60] };
const SHIFT: Cap = { lit: [160, 231], on: [234, 250], off: [234, 241] };

const CAPS: Record<string, Cap> = {
  sample: MODE,
  seq: MODE,
  padfx: ORANGE,
  knobfx: ORANGE,
  chop: BLUE,
  mute: BLUE,
  loop: BLUE,
  "16levels": BLUE,
  shift: SHIFT,
};
/** A coloured bar on the cap: red record pair, white STOP, green PLAY. */
const BARS: Record<string, Record<Light, number>> = {
  samplerecord: { lit: 196, on: 160, off: 52 },
  seqrecord: { lit: 196, on: 160, off: 52 },
  stop: { lit: 231, on: 252, off: 240 },
  play: { lit: 46, on: 34, off: 22 },
};

export function capColors(id: string, light: Light): { bg: number; fg: number; key: number; bar: number | null } {
  const [bg, fg] = (CAPS[id] ?? GREY)[light];
  return { bg, fg, key: light === "off" ? fg : light === "lit" ? 240 : fg === 16 ? 238 : 245, bar: BARS[id]?.[light] ?? null };
}

/** One filled cap on row `rect.y`: [bar] LABEL ... key. */
export function drawCap(frame: Frame, rect: Rect, id: string, label: string, key: string, light: Light): void {
  const c = capColors(id, light);
  const row: Rect = { ...rect, rows: 1 };
  text(frame, rect.x, rect.y, " ".repeat(rect.columns), { bg: c.bg }, row);
  let x = rect.x;
  if (c.bar !== null) {
    text(frame, x, rect.y, "▌", { fg: c.bar, bg: c.bg, bold: true }, row);
    x += 1;
  } else x += 1;
  text(frame, x, rect.y, label, { fg: c.fg, bg: c.bg, bold: light !== "off" }, row);
  if (key && x - rect.x + label.length + key.length + 1 <= rect.columns)
    text(frame, rect.x + rect.columns - key.length, rect.y, key, { fg: c.key, bg: c.bg }, row);
}

/** The knob's arc, bottom-left round to bottom-right, as (x, y) offsets in a 7x3 cell. */
const ARC: [number, number][] = [[1, 2], [0, 1], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 1], [5, 2]];

/** A round knob, 7 columns by 3 rows: the arc lit up to the value, the position as ●. */
export function drawDial(frame: Frame, x: number, y: number, value: number, color: number, live: boolean): void {
  const at = Math.round(Math.max(0, Math.min(1, value)) * (ARC.length - 1));
  ARC.forEach(([dx, dy], i) => {
    const mark = i === at;
    const lit = live && i <= at;
    text(frame, x + dx, y + dy, mark ? "●" : lit ? "•" : "·", { fg: !live ? 238 : mark ? 15 : lit ? color : 240, bold: mark && live });
  });
  text(frame, x + 3, y + 1, "◯", { fg: live ? 250 : 238 });
}

/** The encoder: a round wheel with its turn and push marks. */
export function drawWheel(frame: Frame, rect: Rect, color: number, live: boolean): void {
  const w = rect.columns;
  const fg = live ? color : 238;
  text(frame, rect.x + 1, rect.y, `╭${"─".repeat(w - 4)}╮`, { fg });
  text(frame, rect.x, rect.y + 1, "(", { fg });
  text(frame, rect.x + w - 1, rect.y + 1, ")", { fg });
  const marks = "←  ⏎  →";
  text(frame, rect.x + Math.floor((w - marks.length) / 2), rect.y + 1, marks, { fg: live ? 15 : 240, bold: live });
  text(frame, rect.x + 1, rect.y + 2, `╰${"─".repeat(w - 4)}╯`, { fg });
}

/** Five LEDs, bottom to top: green, green, green, orange, red; lit by the peak. */
const LEDS: [db: number, on: number, off: number][] = [
  [-36, 46, 22],
  [-24, 46, 22],
  [-12, 46, 22],
  [-6, 214, 94],
  [-1, 196, 52],
];

export function drawLedMeter(frame: Frame, x: number, top: number, rows: number, peak: number): void {
  const db = peak > 0 ? 20 * Math.log10(peak) : -96;
  const span = Math.max(1, rows - 1);
  LEDS.forEach(([at, on, off], i) => {
    const y = top + Math.round(((LEDS.length - 1 - i) * span) / (LEDS.length - 1));
    text(frame, x, y, "■", { fg: db >= at ? on : off, bold: db >= at });
  });
}

const BIG: Record<string, [string, string, string]> = {
  A: ["╭─╮", "├─┤", "╵ ╵"],
  B: ["┌─╮", "├─┤", "└─╯"],
  C: ["╭─╴", "│  ", "╰─╴"],
  D: ["┌─╮", "│ │", "└─╯"],
  E: ["┌─╴", "├─ ", "└─╴"],
  F: ["┌─╴", "├─ ", "╵  "],
  G: ["╭─╴", "│ ┐", "╰─╯"],
  H: ["╷ ╷", "├─┤", "╵ ╵"],
};

/** The current bank as one large letter, three rows tall. */
export function drawBankLetter(frame: Frame, x: number, y: number, letter: string): void {
  (BIG[letter] ?? ["   ", ` ${letter} `, "   "]).forEach((row, i) => text(frame, x, y + i, row, { fg: 15, bold: true }));
}
