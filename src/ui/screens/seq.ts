import { text, type Frame, type Rect, type StyleInput } from "tui";
import { boxFor } from "./sample.ts";
import { BANK_NAMES, C, PADS, type State, clamp, clampI, colorOf, curSequence, globalPad, padAt, patternLen, sampleOf, stepOn } from "../state.ts";
import { moveStep, setBpm, setLength, stepBars, switchSeq, toggleStep } from "../edit.ts";
import { swingKnob } from "./knobs.ts";
import type { Screen } from "./types.ts";

export const seqScreen: Screen = {
  id: "seq",
  title: "SEQ",
  draw: (state, frame, rect) => drawSeqScreen(state, frame, rect),
  knobs: (state) => {
    const proj = state.project;
    const bars = curSequence(state).bars;
    return [
      {
        label: "BPM",
        display: proj.bpm.toFixed(0),
        meter: clamp((proj.bpm - 40) / 200, 0, 1),
        apply: (d) => {
          setBpm(state, proj.bpm + d);
          state.status = `BPM ${proj.bpm}`;
        },
        set: (v) => setBpm(state, 40 + v * 200),
      },
      swingKnob(state),
      {
        label: "LENGTH",
        display: `${bars} bar${bars === 1 ? "" : "s"}`,
        meter: Math.log2(bars) / 7,
        apply: (d) => setLength(state, stepBars(bars, d)),
      },
    ];
  },
  encoder: { label: "step", turn: (state, dir) => moveStep(state, dir) },
  push: { label: "step on/off", press: (state) => toggleStep(state) },
  minusPlus: { label: "sequence", press: (state, dir) => switchSeq(state, state.curSeq + dir) },
  enter: (state) => {
    state.status = `SEQ ${state.curSeq + 1}`;
  },
};

export function drawSeqScreen(state: State, frame: Frame, rect: Rect): void {
  const inside = boxFor(state, frame, rect, `SEQ ${state.curSeq + 1} · BANK ${BANK_NAMES[state.bank]}`);
  if (inside.rows < 3 || inside.columns < 20) return;
  const len = patternLen(state);

  const info =
    `${len} steps · ${state.playing ? "▶ play" : "■ stop"}${state.seqRecord ? " · ● REC" : ""}` +
    `   ⏎ step on/off  ←→ move  -/+ sequence`;
  text(frame, inside.x, inside.y, info, { fg: state.seqRecord ? C.rec : C.muted }, inside);

  const labelW = 11;
  const rulerY = inside.y + 1;
  const tracksY = inside.y + 2;
  const trackRows = inside.rows - 2;
  const avail = inside.columns - labelW;
  const cellW = Math.max(1, Math.floor(avail / len));

  for (let i = 0; i < len; i += 4) {
    text(frame, inside.x + labelW + i * cellW, rulerY, String(i / 4 + 1), { fg: C.faint }, inside);
  }
  if (state.playing && state.step >= 0) {
    text(frame, inside.x + labelW + state.step * cellW, rulerY, "▼", { fg: C.accent, bold: true }, inside);
  }

  let first = 0;
  if (trackRows < PADS) first = clampI(state.cursor - Math.floor(trackRows / 2), PADS - trackRows);
  const chars = Math.max(1, cellW - (cellW > 1 ? 1 : 0));
  for (let t = 0; t < trackRows; t++) {
    const pad = first + t;
    if (pad >= PADS) break;
    const y = tracksY + t;
    const sel = pad === state.cursor;
    const muted = padAt(state, pad).mute;
    const name = (sampleOf(state, pad)?.name ?? "—").replace(".wav", "").toUpperCase().slice(0, 6);
    const label = `${String(pad + 1).padStart(2, " ")} ${name}`;
    text(
      frame,
      inside.x,
      y,
      label,
      { fg: sel ? C.selected : muted ? C.faint : colorOf(sampleOf(state, pad)), bold: sel || muted },
      inside,
    );
    const gpad = globalPad(state, pad);
    for (let i = 0; i < len; i++) {
      const x = inside.x + labelW + i * cellW;
      if (x >= inside.x + inside.columns) break;
      const on = stepOn(state, state.curSeq, gpad, i);
      const isPlay = state.playing && i === state.step;
      const isCursor = sel && i === state.stepCursor;
      let style: StyleInput = on ? { fg: colorOf(sampleOf(state, pad)), bold: true } : { fg: C.faint };
      if (isPlay) style = { fg: "#000000", bg: state.seqRecord ? C.rec : C.accent, bold: true };
      if (isCursor) style = { ...style, underline: true };
      text(frame, x, y, (on ? "█" : "·").repeat(chars), style, inside);
    }
  }
}
