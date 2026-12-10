import { drawBox, split, text, type Frame, type Rect } from "tui";
import { songInsert as songInsertAt, songRemove as songRemoveAt, songToSequence } from "../../model.ts";
import { join, relative } from "node:path";
import { PROJECT_ROOT, RECORD_DIR, link, rt } from "../ctx.ts";
import { pushUndo } from "../edit.ts";
import { boxFor } from "./sample.ts";
import { C, SEQS, type State, clampI, globalPad, seqHasNotes } from "../state.ts";
import type { Screen } from "./types.ts";

function pickSeq(state: State, seq: number): void {
  state.seqSel = clampI(seq, state.project.sequences.length - 1);
  state.status = `SEQ ${state.seqSel + 1} picked — B3 inserts it`;
}

function exportMenu(state: State, on: boolean): void {
  state.songExport = on;
  state.status = on ? "export the song: B2 audio (WAV) · B3 new sequence · B1 cancel" : "export cancelled";
}

export const songScreen: Screen = {
  id: "song",
  title: "SONG",
  draw: (state, frame, rect) => drawSongScreen(state, frame, rect),
  buttons: (state) =>
    state.songExport
      ? [
          { label: "CANCEL", press: () => exportMenu(state, false) },
          { label: "AUDIO", press: () => ((state.songExport = false), exportSongAudio(state)) },
          { label: "SEQUENCE", press: () => ((state.songExport = false), exportSongSequence(state)) },
        ]
      : [
          { label: "EXPORT", press: () => exportMenu(state, true) },
          { label: "REMOVE", press: () => songRemove(state) },
          { label: "INSERT", press: () => songInsert(state) },
        ],
  encoder: {
    label: "entry",
    turn: (state, dir) => {
      state.songCursor = clampI(state.songCursor + dir, Math.max(0, state.project.song.length - 1));
      state.status = `entry ${state.songCursor + 1}/${state.project.song.length}`;
    },
  },
  push: { label: "insert", press: (state) => songInsert(state) },
  minusPlus: { label: "sequence", press: (state, dir) => pickSeq(state, state.seqSel + dir) },
  pad: (state, local) => {
    pickSeq(state, globalPad(state, local));
    return true;
  },
  enter: (state) => {
    state.songExport = false;
    state.status = "pads pick a sequence · B3 inserts it · space plays the song";
  },
};

// ---------------------------------------------------------------------------
// Song
// ---------------------------------------------------------------------------

/** B3: the picked sequence goes in after the highlighted entry. */
export function songInsert(state: State): void {
  pushUndo(state);
  const r = songInsertAt(state.project.song, state.songCursor, state.seqSel);
  state.project.song = r.song;
  state.songCursor = r.cursor;
  state.status = `song: ${r.song.map((s) => s + 1).join(" → ")}`;
}

/** B2: removes the highlighted entry. */
export function songRemove(state: State): void {
  if (state.project.song.length === 0) return;
  pushUndo(state);
  const r = songRemoveAt(state.project.song, state.songCursor);
  state.project.song = r.song;
  state.songCursor = r.cursor;
  state.status = `song: ${r.song.length} parts`;
}

/** B1 then B2: the song as an audio mixdown, a 24-bit WAV in the recordings folder. */
export function exportSongAudio(state: State): void {
  if (state.project.song.length === 0) {
    state.status = "song is empty — nothing to export";
    return;
  }
  const name = `song-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
  state.status = "exporting song… 0%";
  link
    .exportSong(state.project, name, RECORD_DIR, (done, total) => {
      state.status = `exporting song… ${Math.round((100 * done) / Math.max(1, total))}%`;
      rt.appRef?.redraw();
    })
    .then((path) => (state.status = `song exported to ${relative(PROJECT_ROOT, path)}`))
    .catch((err: Error) => (state.status = `export failed: ${err.message}`))
    .finally(() => rt.appRef?.redraw());
}

/** B1 then B3: the song joined into a new sequence in the next free slot. */
export function exportSongSequence(state: State): void {
  const out = songToSequence(state.project);
  if (!out) {
    state.status = state.project.song.length === 0 ? "song is empty — nothing to export" : "no free sequence slot";
    return;
  }
  pushUndo(state);
  state.project = out.project;
  const bars = out.project.sequences[out.index].bars;
  state.status = `song → SEQ ${out.index + 1} (${bars} bars${bars > 128 ? ", length fixed" : ""})`;
}
export function drawSongScreen(state: State, frame: Frame, rect: Rect): void {
  const inside = boxFor(state, frame, rect, "SONG");
  if (inside.rows < 3) return;
  if (inside.columns < 70) {
    drawNarrowSong(state, frame, inside);
    return;
  }
  const [left, right] = split(inside, "columns", [-1, -1], 1);

  text(frame, left.x, left.y, "SEQUENCES — pads pick, B3 inserts", { fg: C.muted }, left);
  const boxW = Math.min(12, Math.max(7, Math.floor((left.columns - 3) / 4)));
  const boxH = 3;
  const gridY = left.y + 1;
  const base = Math.floor(state.seqSel / SEQS) * SEQS;
  for (let n = 0; n < SEQS; n++) {
    const i = base + n;
    if (i >= state.project.sequences.length) break;
    const bx = left.x + (n % 4) * (boxW + 1);
    const by = gridY + Math.floor(n / 4) * (boxH + 1);
    if (by + boxH >= left.y + left.rows) break;
    const on = state.seqSel === i;
    const has = seqHasNotes(state, i);
    const inChain = state.project.song.filter((c) => c === i).length;
    const b: Rect = { x: bx, y: by, columns: boxW, rows: boxH };
    const inner = drawBox(frame.cells, b, {
      border: on ? "heavy" : "rounded",
      style: frame.styles.style({ fg: on ? C.selected : has ? C.accent : C.line }),
    });
    text(
      frame,
      inner.x,
      inner.y,
      `${i + 1}${has ? " ●" : " ·"}${inChain > 0 ? ` x${inChain}` : ""}`,
      { fg: on ? C.selected : has ? C.accent : C.faint, bold: on },
      inner,
    );
  }
  if (gridY + 2 * (boxH + 1) + 1 < left.y + left.rows) {
    text(frame, left.x, gridY + 2 * (boxH + 1) + 1, "-/+ pick · ⏎/B3 insert · space play", { fg: C.faint }, left);
  }

  const song = state.project.song;
  text(frame, right.x, right.y, `SONG — ${song.length} parts`, { fg: C.muted }, right);
  const lineY = right.y + 2;
  let x = right.x;
  if (song.length === 0) {
    text(frame, right.x, right.y + 1, "empty — B3 inserts SEQ " + (state.seqSel + 1), { fg: C.faint }, right);
  } else {
    for (let i = 0; i < song.length; i++) {
      const on = i === state.songCursor;
      const live = state.playing && state.playChain && i === state.songPos;
      const label = `[${song[i] + 1}]`;
      if (x + label.length > right.x + right.columns) break;
      text(
        frame,
        x,
        lineY,
        label,
        live ? { fg: "#000000", bg: C.play, bold: true } : on ? { fg: "#000000", bg: C.accent, bold: true } : { fg: C.text },
        right,
      );
      x += label.length + 1;
    }
  }
  const hintY = Math.min(right.y + right.rows - 1, lineY + 2);
  text(frame, right.x, hintY, state.songExport ? "EXPORT: B2 audio · B3 sequence · B1 cancel" : "←→ entry · B2 remove · B1 export", { fg: C.faint }, right);
}

/** Narrow screens: one line of sequences, then the song, then the hint. */
function drawNarrowSong(state: State, frame: Frame, inside: Rect): void {
  const song = state.project.song;
  let y = inside.y;
  text(frame, inside.x, y++, `SONG — ${song.length} parts · pads pick`, { fg: C.muted }, inside);
  const base = Math.floor(state.seqSel / SEQS) * SEQS;
  let x = inside.x;
  for (let n = 0; n < SEQS; n++) {
    const i = base + n;
    if (i >= state.project.sequences.length) break;
    const has = seqHasNotes(state, i);
    const on = state.seqSel === i;
    const cell = `${i + 1}${has ? "●" : "·"}`;
    if (x + cell.length > inside.x + inside.columns) break;
    text(frame, x, y, cell, on ? { fg: "#000000", bg: C.accent, bold: true } : { fg: has ? C.accent : C.faint }, inside);
    x += cell.length + 1;
  }
  y += 2;
  x = inside.x;
  if (song.length === 0) text(frame, x, y, "empty — B3 inserts SEQ " + (state.seqSel + 1), { fg: C.faint }, inside);
  for (let i = 0; i < song.length; i++) {
    const label = `[${song[i] + 1}]`;
    if (x + label.length > inside.x + inside.columns) {
      x = inside.x;
      y++;
    }
    const on = i === state.songCursor;
    const live = state.playing && state.playChain && i === state.songPos;
    text(frame, x, y, label, live ? { fg: "#000000", bg: C.play, bold: true } : on ? { fg: "#000000", bg: C.accent, bold: true } : { fg: C.text }, inside);
    x += label.length + 1;
  }
  const hint = state.songExport ? "EXPORT: B2 audio · B3 sequence · B1 cancel" : "←→ entry · ⏎/B3 insert · B2 remove · B1 export";
  if (y + 2 < inside.y + inside.rows) text(frame, inside.x, y + 2, hint, { fg: C.faint }, inside);
}
