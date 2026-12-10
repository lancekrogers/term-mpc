// Pieces the hardware display repeats from screen to screen: the K1-K3 row
// along the bottom with a value bar under each, large digits, and the
// display's title-case wording.
import { drawMeter, text, type Frame, type Rect } from "tui";
import { C, clamp } from "../state.ts";

/** "RT SWING" -> "RT Swing", "START" -> "Start": words of one or two letters stay as they are. */
export function titleCase(s: string): string {
  return s.replace(/[A-Za-z][A-Za-z']*/g, (w) => (w.length <= 2 ? w : w[0].toUpperCase() + w.slice(1).toLowerCase()));
}

export interface ParamCell {
  label: string;
  value?: string;
  /** 0..1, drawn as a bar under the label; left out for no bar. */
  meter?: number;
  selected?: boolean;
}

/** The three knob parameters across the bottom of the display: two rows, the selected one bracketed. */
export function drawParamRow(frame: Frame, rect: Rect, cells: (ParamCell | null)[], shiftIcon = false): void {
  if (rect.rows < 1 || rect.columns < 12) return;
  const icon = shiftIcon ? 2 : 0;
  const w = Math.floor((rect.columns - icon) / 3);
  cells.slice(0, 3).forEach((cell, i) => {
    if (!cell) return;
    const x = rect.x + i * w;
    const cw = i === 2 ? rect.columns - icon - 2 * w : w;
    const inner = cw - 2;
    const sel = !!cell.selected;
    const value = cell.value ?? "";
    // The name wins: the value is shown only when both fit, as the hardware shows names and bars.
    const room = inner - value.length - 1;
    const line = value && cell.label.length <= room ? `${cell.label.padEnd(room)} ${value}` : cell.label;
    const fg = sel ? C.selected : C.text;
    if (sel) {
      text(frame, x, rect.y, "[", { fg: C.accent, bold: true });
      text(frame, x + cw - 1, rect.y, "]", { fg: C.accent, bold: true });
    }
    text(frame, x + 1, rect.y, line, { fg, bold: sel }, { x: x + 1, y: rect.y, columns: inner, rows: 1 });
    if (cell.meter !== undefined && rect.rows > 1) {
      drawMeter(frame, { x: x + 1, y: rect.y + 1, columns: inner, rows: 1 }, clamp(cell.meter, 0, 1), {
        style: { fg: sel ? C.accent : C.text },
        track: { fg: "#24262c" },
      });
    }
  });
  if (shiftIcon) text(frame, rect.x + rect.columns - 1, rect.y, "⇧", { fg: C.muted });
}

const DIGITS: Record<string, [string, string, string]> = {
  "0": ["█▀█", "█ █", "▀▀▀"],
  "1": [" ▀█", "  █", "  ▀"],
  "2": ["▀▀█", "█▀▀", "▀▀▀"],
  "3": ["▀▀█", " ▀█", "▀▀▀"],
  "4": ["█ █", "▀▀█", "  ▀"],
  "5": ["█▀▀", "▀▀█", "▀▀▀"],
  "6": ["█▀▀", "█▀█", "▀▀▀"],
  "7": ["▀▀█", "  █", "  ▀"],
  "8": ["█▀█", "█▀█", "▀▀▀"],
  "9": ["█▀█", "▀▀█", "▀▀▀"],
  ".": [" ", " ", "▀"],
};

/** Width of `s` in large digits. */
export function bigWidth(s: string): number {
  return [...s].reduce((n, ch) => n + (DIGITS[ch]?.[0].length ?? 1) + 1, -1);
}

/** Three-row digits ("138.00"), left edge at x. */
export function drawBig(frame: Frame, x: number, y: number, s: string, fg: number, clip: Rect): void {
  let at = x;
  for (const ch of s) {
    const g = DIGITS[ch] ?? [" ", ch, " "];
    g.forEach((row, r) => text(frame, at, y + r, row, { fg, bold: true }, clip));
    at += g[0].length + 1;
  }
}
