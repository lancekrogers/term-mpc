// The compact console for terminals under 88x36: a header, a row of panel
// buttons, the screen, the pads and the two bottom lines. Every function is
// still on the keyboard through the same binding table.
import { drawBox, paint, text, type Frame, type Rect } from "tui";
import { BY_ID, primaryKey } from "./bindings.ts";
import { link, rt } from "./ctx.ts";
import { drawGuideStrip } from "./guide.ts";
import { legendLine } from "./legend.ts";
import { armed } from "./modifiers.ts";
import { globalName } from "./screens/record.ts";
import { projectBadge } from "./session.ts";
import { tempoText } from "./screens/seqtools.ts";
import { BANK_NAMES, C, COLS, ROWS, type State } from "./state.ts";
import { padViews } from "./padview.ts";
import { liveSet } from "./live.ts";
import { capColors } from "./panelart.ts";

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
  // The first-song guide takes the button row (the same keys work without it) and one row of the screen.
  const top = state.guide.open ? 3 : 2;
  if (state.guide.open) drawGuideStrip(state, frame, { x: 0, y: 1, columns: rect.columns, rows: 2 });
  else drawButtonBar(state, frame, { x: 0, y: 1, columns: rect.columns, rows: 1 }, lit);
  drawMain({ x: 0, y: top, columns: rect.columns, rows: padsY - top });
  drawPads(state, frame, { x: 0, y: padsY, columns: rect.columns, rows: padsRows });
  paint(frame, { x: 0, y: statusY, columns: rect.columns, rows: 2 }, { bg: C.panel });
  let status = state.status;
  const rec = link.status?.rec;
  const sampling = rec?.state === "recording";
  if (rec && sampling) status = `● recording pad ${globalName(rec.pad)} · ${(rec.frames / 44100).toFixed(1)}s · tap it again to stop`;
  const row = (y: number): Rect => ({ x: 0, y, columns: rect.columns, rows: 1 });
  text(frame, 1, statusY, `${link.fallback ? `[${rt.backend.player}] ` : ""}${status || "ready"}`, { fg: state.seqRecord || sampling ? C.rec : C.text }, row(statusY));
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
    link.status?.rec?.state === "recording" ? "● SMP" : "",
    state.seqRecord ? "● REC" : "",
    link.fallback ? rt.backend.player.toUpperCase() : "",
    armed(state, "shift") ? "SHIFT" : "",
  ].filter(Boolean);
  const right = `${flags.join(" ")}${flags.length ? "  " : ""}${chain}BANK ${BANK_NAMES[state.bank]}  SEQ ${state.curSeq + 1}${queued}  ${tempoText(state)} BPM  ${state.playing ? "▶" : "■"} ${pos}`;
  const rx = Math.max(10, rect.columns - right.length - 1);
  const room = rx - 12;
  if (room >= 6) text(frame, 10, 0, projectBadge(state).slice(0, room), { fg: C.text }, rect);
  text(frame, rx, 0, right, { fg: state.playing ? C.play : C.muted, bold: true }, rect);
}

function drawButtonBar(state: State, frame: Frame, rect: Rect, lit: Set<string>): void {
  paint(frame, rect, { bg: "#0b0c0f" });
  const shift = armed(state, "shift");
  const live = liveSet(state);
  let x = 1;
  for (const [id, short] of BAR) {
    const b = BY_ID.get(id);
    if (!b) continue;
    const label = shift && b.shiftLabel ? b.shiftLabel : short;
    const cell = `${primaryKey(b)} ${label}`;
    if (x + cell.length > rect.columns) break;
    const light = lit.has(id) ? "lit" : live.has(id) ? "on" : "off";
    const c = capColors(id, light);
    paint(frame, { x, y: rect.y, columns: cell.length, rows: 1 }, { bg: c.bg });
    text(frame, x, rect.y, cell, { fg: shift && b.shiftLabel && light !== "off" ? 196 : c.fg, bg: c.bg, bold: light !== "off" });
    state.hits.push({ id, rect: { x, y: rect.y, columns: cell.length, rows: 1 } });
    x += cell.length + 1;
  }
}

function drawPads(state: State, frame: Frame, rect: Rect): void {
  const gap = 1;
  const padW = Math.floor((rect.columns - (COLS - 1) * gap) / COLS);
  const padH = 3;
  const { pads, cursor } = padViews(state);
  const shift = armed(state, "shift");

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const pad = (ROWS - 1 - r) * COLS + c; // pad 1 bottom-left
      const box: Rect = { x: rect.x + c * (padW + gap), y: rect.y + r * padH, columns: padW, rows: padH };
      const cell = pads[pad];
      const selected = pad === cursor;
      const color = cell.color;
      const v = Math.min(1, Math.max(0, cell.flash));

      const inner = drawBox(frame.cells, box, {
        border: selected || cell.marked ? "heavy" : "rounded",
        style: frame.styles.style({ fg: cell.marked ? C.rec : cell.live ? color : selected ? C.selected : cell.slice ? C.slice : C.line }),
      });

      const bg = v > 0.02 ? (cell.slice ? C.slice : color) : C.panel;
      paint(frame, inner, { bg });
      const hot = v > 0.5;
      const nameFg = hot ? "#000000" : cell.muted ? C.faint : selected ? C.selected : cell.slice ? C.slice : color;
      text(frame, inner.x + 1, inner.y, String(pad + 1).padStart(2, " "), { fg: nameFg, bg, bold: true });
      // SHIFT on: the pad shows its red SHIFT function instead of its name.
      const pb = BY_ID.get(`pad${pad + 1}`);
      // SHIFT on: the red name takes the tag's place too.
      const room = Math.max(0, inner.columns - (shift ? 4 : 6));
      const shiftName = !shift ? "" : (pb?.shiftLabel ?? "").length <= room ? (pb?.shiftLabel ?? "") : (pb?.short ?? "");
      text(frame, inner.x + 4, inner.y, (shiftName || cell.name).slice(0, room), shiftName ? { fg: 196, bg, bold: true } : { fg: nameFg, bg, bold: selected || hot || cell.slice });

      if (inner.columns > 6 && !shift) {
        const tag = cell.muted ? "M" : cell.loop ? "L" : cell.reverse ? "R" : cell.noteOn ? "H" : cell.used ? "▪" : " ";
        text(frame, inner.x + inner.columns - 2, inner.y, tag, { fg: hot ? "#000000" : cell.muted ? C.rec : cell.used || tag !== " " ? color : C.faint, bg, bold: cell.muted });
      }

      if (cell.level < 0.995 && box.columns > 4) {
        const barY = box.y + box.rows - 1;
        const filled = Math.max(1, Math.round(cell.level * (box.columns - 2)));
        for (let i = 0; i < filled; i++) text(frame, box.x + 1 + i, barY, "━", { fg: color });
      }

      state.hits.push({ id: `pad${pad + 1}`, rect: box });
    }
  }
}
