// Screens and functions whose behaviour arrives later: they open, say so,
// and do nothing else.
import { text } from "tui";
import { C, type ScreenId, type State } from "../state.ts";
import { boxFor } from "./sample.ts";
import type { Screen } from "./types.ts";

/** A function that is not built yet: names it on the status line. */
export function placeholder(state: State, name: string, arrivesWith: string): void {
  state.status = `${name} arrives with ${arrivesWith}`;
}

export function placeholderScreen(id: ScreenId, title: string, arrivesWith: string, about: string): Screen {
  return {
    id,
    title,
    draw: (_state, frame, rect) => {
      const inside = boxFor(_state, frame, rect, title);
      text(frame, inside.x + 1, inside.y, about, { fg: C.text }, inside);
      text(frame, inside.x + 1, inside.y + 2, `This screen arrives with ${arrivesWith}.`, { fg: C.muted }, inside);
      text(frame, inside.x + 1, inside.y + 3, "esc goes back.", { fg: C.faint }, inside);
    },
    enter: (state) => {
      state.status = `${title} arrives with ${arrivesWith}`;
    },
  };
}
