import { drawBox, split, text, type Frame, type Rect } from "tui";
import { songInsert as songInsertAt, songRemove as songRemoveAt, songToSequence } from "../../model.ts";
import { join, relative } from "node:path";
import { PROJECT_ROOT, RECORD_DIR, link, rt } from "../ctx.ts";
import { pushUndo } from "../edit.ts";
import { boxFor } from "./sample.ts";
import { C, SEQS, type State, seqHasNotes } from "../state.ts";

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
  if (inside.rows < 3 || inside.columns < 30) return;
  const [left, right] = split(inside, "columns", [-1, -1], 1);

  text(frame, left.x, left.y, "SEQUENCES  —  enter adds to the song", { fg: C.muted }, left);
  const boxW = Math.min(12, Math.max(7, Math.floor((left.columns - 3) / 4)));
  const boxH = 3;
  const gridY = left.y + 1;
  for (let i = 0; i < SEQS; i++) {
    const bx = left.x + (i % 4) * (boxW + 1);
    const by = gridY + Math.floor(i / 4) * (boxH + 1);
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
    text(frame, left.x, gridY + 2 * (boxH + 1) + 1, "arrows: pick   enter: add   space: play song", { fg: C.faint }, left);
  }

  const song = state.project.song;
  text(frame, right.x, right.y, `SONG — ${song.length} parts`, { fg: C.muted }, right);
  const lineY = right.y + 2;
  let x = right.x;
  if (song.length === 0) {
    text(frame, right.x, right.y + 1, "empty — enter adds SEQ " + (state.seqSel + 1), { fg: C.faint }, right);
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
  text(frame, right.x, hintY, ", .:position  backspace:remove  space:play", { fg: C.faint }, right);
}
