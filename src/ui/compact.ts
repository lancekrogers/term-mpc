// The compact console for terminals under 88x36: a header, a row of panel
// buttons, the screen, the pads and the two bottom lines. Every function is
// still on the keyboard through the same binding table.
import { drawBox, paint, text, type Frame, type Rect } from "tui";
import { dbToGain } from "../model.ts";
import { BY_ID, primaryKey } from "./bindings.ts";
import { link } from "./ctx.ts";
import { legendLine } from "./legend.ts";
import { armed } from "./modifiers.ts";
import { currentScreen } from "./screens/index.ts";
import { globalName } from "./screens/record.ts";
import { tempoText } from "./screens/seqtools.ts";
import { BANK_NAMES, C, COLS, ROWS, type State, colorOf, globalPad, padAt, padUsed, sampleOf, stepOn } from "./state.ts";

/** Panel buttons shown in the compact button row, most used first. */
const BAR: [string, string][] = [
  ["sample", "SAMPLE"],
  ["seq", "SEQ"],
  ["chop", "CHOP"],
  ["shift", "SHIFT"],
  ["erase", "ERASE"],
  ["padbank", "BANK"],
  ["noterepeat", "N.REP"],
  ["mute", "MUTE"],
  ["loop", "LOOP"],
  ["16levels", "16LV"],
  ["samplerecord", "S.REC"],
  ["seqrecord", "REC"],
  ["padfx", "PAD FX"],
  ["knobfx", "KNB FX"],
];

export function drawCompact(state: State, frame: Frame, lit: Set<string>, drawMain: (rect: Rect) => void): void {
  const rect = frame.rect;
  state.hits = [];
  const padsRows = ROWS * 3;
  const legendY = rect.rows - 1;
  const statusY = rect.rows - 2;
  const padsY = statusY - padsRows;
  drawHeader(state, frame, { x: 0, y: 0, columns: rect.columns, rows: 1 });
  drawButtonBar(state, frame, { x: 0, y: 1, columns: rect.columns, rows: 1 }, lit);
  drawMain({ x: 0, y: 2, columns: rect.columns, rows: padsY - 2 });
  drawPads(state, frame, { x: 0, y: padsY, columns: rect.columns, rows: padsRows });
  paint(frame, { x: 0, y: statusY, columns: rect.columns, rows: 2 }, { bg: C.panel });
  let status = state.status;
  if (state.sampling) {
    const el = ((Date.now() - state.samplingStart) / 1000).toFixed(1);
    status = `● recording pad ${globalName(state.recPad)} · ${el}s · tap it again to stop`;
  }
  const row = (y: number): Rect => ({ x: 0, y, columns: rect.columns, rows: 1 });
  text(frame, 1, statusY, `${link.fallback ? "[afplay] " : ""}${status || "ready"}`, { fg: state.seqRecord || state.sampling ? C.rec : C.text }, row(statusY));
  text(frame, 1, legendY, legendLine(state), { fg: C.muted }, row(legendY));
}

function drawHeader(state: State, frame: Frame, rect: Rect): void {
  paint(frame, rect, { bg: C.panel });
  text(frame, 1, 0, "term-mpc", { fg: C.accent, bold: true });
  const pos = state.playing && state.step >= 0 ? `${Math.floor(state.step / 4) + 1}.${(state.step % 4) + 1}` : "--.--";
  const song = state.project.song;
  const chain = state.playChain && song.length > 0 ? `SONG ${state.songPos + 1}/${song.length} · ` : "";
  const queued = link.status && link.status.queued >= 0 ? `→${link.status.queued + 1}` : "";
  const flags = [
    state.audioError ? "! AUDIO" : "",
    state.sampling ? "● SMP" : "",
    state.seqRecord ? "● REC" : "",
    link.fallback ? "AFPLAY" : "",
    armed(state, "shift") ? "SHIFT" : "",
  ].filter(Boolean);
  const right = `${flags.join(" ")}${flags.length ? "  " : ""}${chain}BANK ${BANK_NAMES[state.bank]}  SEQ ${state.curSeq + 1}${queued}  ${tempoText(state)} BPM  ${state.playing ? "▶" : "■"} ${pos}`;
  const rx = Math.max(10, rect.columns - right.length - 1);
  text(frame, rx, 0, right, { fg: state.playing ? C.play : C.muted, bold: true }, rect);
}

function drawButtonBar(state: State, frame: Frame, rect: Rect, lit: Set<string>): void {
  paint(frame, rect, { bg: "#0b0c0f" });
  const shift = armed(state, "shift");
  let x = 1;
  for (const [id, short] of BAR) {
    const b = BY_ID.get(id);
    if (!b) continue;
    const label = shift && b.shiftLabel ? b.shiftLabel : short;
    const cell = `${primaryKey(b)} ${label}`;
    if (x + cell.length > rect.columns) break;
    const on = lit.has(id);
    paint(frame, { x, y: rect.y, columns: cell.length, rows: 1 }, { bg: on ? C.accent : "#1b1d23" });
    text(frame, x, rect.y, cell, { fg: on ? "#000000" : shift && b.shiftLabel ? C.rec : C.muted, bold: on });
    state.hits.push({ id, rect: { x, y: rect.y, columns: cell.length, rows: 1 } });
    x += cell.length + 1;
  }
}

function drawPads(state: State, frame: Frame, rect: Rect): void {
  const gap = 1;
  const padW = Math.floor((rect.columns - (COLS - 1) * gap) / COLS);
  const padH = 3;
  const chop = state.mode === "chop";
  const sliceCount = state.slices.length - 1;

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const pad = (ROWS - 1 - r) * COLS + c; // pad 1 bottom-left
      const box: Rect = { x: rect.x + c * (padW + gap), y: rect.y + r * padH, columns: padW, rows: padH };
      const sample = sampleOf(state, chop ? state.chopSource : pad);
      const look = currentScreen(state).padLook?.(state, pad) ?? null;
      const face = look ? null : (currentScreen(state).padFace?.(state, pad) ?? null);
      const color = look?.color ?? face?.color ?? colorOf(sample);
      const selected = look ? look.selected : pad === state.cursor;
      const kitPad = padAt(state, pad);
      const gpad = globalPad(state, pad);
      const muted = kitPad.mute && !chop && !face?.bare;
      const sliceHere = chop && pad < sliceCount;
      const v = look ? (look.hot ? 1 : 0) : face ? (face.lit ? 1 : 0) : Math.min(1, Math.max(0, state.flash[pad].value));
      const live =
        state.playing && !muted && stepOn(state, state.curSeq, gpad, Math.max(0, state.step)) && !(chop && sliceHere);

      const inner = drawBox(frame.cells, box, {
        border: selected ? "heavy" : "rounded",
        style: frame.styles.style({ fg: look?.marked ? C.rec : live ? color : selected ? C.selected : sliceHere ? C.slice : C.line }),
      });

      paint(frame, inner, { bg: v > 0.02 ? (sliceHere ? C.slice : color) : C.panel });
      const hot = v > 0.5;
      const nameFg = hot ? "#000000" : muted ? C.faint : selected ? C.selected : sliceHere ? C.slice : color;
      text(frame, inner.x + 1, inner.y, String(pad + 1).padStart(2, " "), { fg: nameFg, bold: true });
      const name = look
        ? look.label
        : face
        ? face.label.slice(0, Math.max(0, inner.columns - 6))
        : chop
        ? sliceHere
          ? "SLICE"
          : "—"
        : (sample?.name.replace(".wav", "") ?? "—").toUpperCase();
      text(frame, inner.x + 4, inner.y, name, { fg: nameFg, bold: selected || hot || sliceHere });

      if (inner.columns > 6 && !chop && !face?.bare) {
        const used = look ? look.lit : padUsed(state, gpad);
        const markColor = muted ? C.rec : used ? color : C.faint;
        text(frame, inner.x + inner.columns - 2, inner.y, muted ? "M" : used ? "▪" : " ", { fg: markColor, bold: muted });
      }

      const level = face?.bare ? 1 : Math.min(1, dbToGain(kitPad.volumeDb));
      if (level < 0.995 && box.columns > 4) {
        const barY = box.y + box.rows - 1;
        const filled = Math.max(1, Math.round(level * (box.columns - 2)));
        for (let i = 0; i < filled; i++) text(frame, box.x + 1 + i, barY, "━", { fg: color });
      }

      state.hits.push({ id: `pad${pad + 1}`, rect: box });
    }
  }
}
