// The row of B1-B3 tabs across the top of the display, as the hardware shows
// the page or function under each button, the one in effect highlighted.
import { paint, text, type Frame, type Rect } from "tui";
import { buttonFor } from "./controls.ts";
import { armed } from "./modifiers.ts";
import { C, type State } from "./state.ts";

export function drawTabs(state: State, frame: Frame, rect: Rect): void {
  const shift = armed(state, "shift");
  const w = Math.floor(rect.columns / 3);
  for (let i = 0; i < 3; i++) {
    const def = buttonFor(state, i, shift);
    if (!def) continue;
    const label = def.tab ?? def.label;
    const cw = i === 2 ? rect.columns - 2 * w : w;
    const tw = Math.min(cw - 2, label.length + 2);
    const tx = rect.x + i * w + Math.floor((cw - tw) / 2);
    const cell: Rect = { x: tx, y: rect.y, columns: tw, rows: 1 };
    if (def.active) paint(frame, cell, { bg: C.selected });
    text(frame, tx + 1, rect.y, label, { fg: def.active ? 0 : shift ? C.rec : C.text, bg: def.active ? C.selected : undefined, bold: true }, cell);
  }
}
