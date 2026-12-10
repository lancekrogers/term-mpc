// Song Mode (SHIFT+PAD 12): a list of sequences played in order. Pads pick a
// sequence, B3 inserts it after the highlight, B2 removes, PLAY plays from the
// top and SHIFT+PLAY from the highlight; B1 exports the song as audio or as a
// new sequence.
import { text, type Frame, type Rect } from "tui";
import { songInsert as songInsertAt, songRemove as songRemoveAt, songToSequence } from "../../model.ts";
import { relative } from "node:path";
import { PROJECT_ROOT, RECORD_DIR, link, rt } from "../ctx.ts";
import { pushUndo } from "../edit.ts";
import { armed } from "../modifiers.ts";
import { C, type State, clampI, globalPad, seqHasNotes } from "../state.ts";
import { boxFor } from "./sample.ts";
import { clearName, deleteChar, moveCursor, nameOf, nameText, nextChar, turnChar } from "./nameentry.ts";
import { drawOverlays, drawPopup, sequenceName, sequencePadLook } from "./seqtools.ts";
import type { ButtonDef, Screen } from "./types.ts";

function pickSeq(state: State, seq: number): void {
  state.seqSel = clampI(seq, state.project.sequences.length - 1);
  state.status = `SEQ ${state.seqSel + 1} picked${seqHasNotes(state, state.seqSel) ? "" : " (empty)"} — B3 inserts it`;
}

function browse(state: State, dir: number): void {
  const song = state.project.song;
  state.songCursor = clampI(state.songCursor + dir, Math.max(0, song.length - 1));
  state.status = song.length ? `entry ${state.songCursor + 1}/${song.length}: SEQ ${song[state.songCursor] + 1}` : "the song is empty";
}

function stage(state: State, next: State["seqUi"]["exportStage"], status: string): void {
  state.seqUi.exportStage = next;
  state.status = status;
}

function buttons(state: State): (ButtonDef | null)[] {
  switch (state.seqUi.exportStage) {
    case "menu":
      return [
        { label: "CANCEL", press: () => stage(state, "none", "export cancelled") },
        { label: "AUDIO", press: () => openName(state) },
        { label: "SEQUENCE", press: () => (stage(state, "none", ""), exportSongSequence(state)) },
      ];
    case "name":
      return [
        { label: "CANCEL", press: () => stage(state, "none", "export cancelled") },
        { label: "DELETE", press: () => deleteChar(state.seqUi.name) },
        { label: "DO IT", press: () => exportSongAudio(state, nameText(state.seqUi.name)) },
      ];
    default:
      return [
        { label: "EXPORT", press: () => openExport(state) },
        { label: "REMOVE", press: () => songRemove(state) },
        { label: "INSERT", press: () => songInsert(state) },
      ];
  }
}

function openExport(state: State): void {
  if (state.project.song.length === 0) {
    state.status = "song is empty — nothing to export";
    return;
  }
  if (state.seqUi.progress !== null) {
    state.status = "an export is already rendering";
    return;
  }
  stage(state, "menu", "export the song: B2 audio mixdown · B3 new sequence · B1 cancel");
}

function openName(state: State): void {
  state.seqUi.name = nameOf(state.seqUi.name.chars.length ? nameText(state.seqUi.name) : "song");
  stage(state, "name", "name the song: ←→ letter (SHIFT capitals) · ⏎ next · -/+ move · B2 delete · B3 Do It");
}

const naming = (state: State) => state.seqUi.exportStage === "name";

export const songScreen: Screen = {
  id: "song",
  title: "SONG",
  draw: (state, frame, rect) => drawSongScreen(state, frame, rect),
  buttons,
  shiftButtons: (state) => (naming(state) ? [null, { label: "CLEAR", press: () => clearName(state.seqUi.name) }, null] : buttons(state)),
  encoder: {
    label: "entry/letter",
    turn: (state, dir, shift) => (naming(state) ? turnChar(state.seqUi.name, dir, shift || armed(state, "shift")) : browse(state, dir)),
  },
  push: { label: "insert/next", press: (state) => (naming(state) ? nextChar(state.seqUi.name) : songInsert(state)) },
  minusPlus: { label: "entry/move", press: (state, dir) => (naming(state) ? moveCursor(state.seqUi.name, dir) : browse(state, dir)) },
  pad: (state, local) => {
    pickSeq(state, globalPad(state, local));
    return true;
  },
  padLook: (state, local) => sequencePadLook(state, local, state.seqSel),
  enter: (state) => {
    state.seqUi.exportStage = "none";
    state.status = "pads pick a sequence · B3 inserts it · PLAY plays the song";
  },
  leave: (state) => {
    state.seqUi.exportStage = "none";
  },
};

/** B3: the picked sequence goes in after the highlighted entry. */
export function songInsert(state: State): void {
  pushUndo(state);
  const r = songInsertAt(state.project.song, state.songCursor, state.seqSel);
  state.project.song = r.song;
  state.songCursor = r.cursor;
  state.status = `SEQ ${state.seqSel + 1} inserted as entry ${r.cursor + 1}`;
}

/** B2: removes the highlighted entry. */
export function songRemove(state: State): void {
  if (state.project.song.length === 0) {
    state.status = "the song is empty";
    return;
  }
  pushUndo(state);
  const r = songRemoveAt(state.project.song, state.songCursor);
  state.project.song = r.song;
  state.songCursor = r.cursor;
  state.status = `entry removed — ${r.song.length} left`;
}

/** B1, B2, name, B3: the song as an audio mixdown, a WAV in the recordings folder. */
export function exportSongAudio(state: State, name: string): void {
  if (!name) {
    state.status = "type a name first";
    return;
  }
  state.seqUi.exportStage = "none";
  state.seqUi.progress = 0;
  state.status = `exporting ${name}… 0%`;
  link
    .exportSong(state.project, name, RECORD_DIR, (done, total) => {
      state.seqUi.progress = done / Math.max(1, total);
      state.status = `exporting ${name}… ${Math.round(state.seqUi.progress * 100)}%`;
      rt.appRef?.redraw();
    })
    .then((path) => (state.status = `song exported to ${relative(PROJECT_ROOT, path)}`))
    .catch((err: Error) => (state.status = `export failed: ${err.message}`))
    .finally(() => {
      state.seqUi.progress = null;
      rt.appRef?.redraw();
    });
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
  if (inside.rows < 2 || inside.columns < 20) return;
  const p = state.project;
  const song = p.song;
  const picked = p.sequences[state.seqSel];
  const bars = song.reduce((n, s) => n + (p.sequences[s]?.bars ?? 0), 0);
  text(frame, inside.x, inside.y, `SONG — ${song.length} parts · ${bars} bars`, { fg: C.text, bold: true }, inside);
  const pick = `pad: SEQ ${state.seqSel + 1} (${picked.bars} bars${seqHasNotes(state, state.seqSel) ? "" : ", empty"})`;
  const pickX = inside.x + Math.max(28, inside.columns - pick.length);
  if (pickX + pick.length <= inside.x + inside.columns) text(frame, pickX, inside.y, pick, { fg: C.accent }, inside);
  else if (inside.rows > 3) text(frame, inside.x, inside.y + 1, pick, { fg: C.accent }, inside);

  const top = inside.y + (pickX + pick.length <= inside.x + inside.columns || inside.rows <= 3 ? 1 : 2);
  const progressRow = state.seqUi.progress !== null ? 1 : 0;
  const room = inside.y + inside.rows - top - progressRow;
  if (song.length === 0) {
    text(frame, inside.x, top, `empty — a pad picks a sequence, B3 inserts it`, { fg: C.faint }, inside);
  } else if (room > 0) {
    const first = clampI(state.songCursor - Math.floor(room / 2), Math.max(0, song.length - room));
    for (let row = 0; row < room && first + row < song.length; row++) {
      const i = first + row;
      const seq = p.sequences[song[i]];
      const live = state.playing && state.playChain && i === state.songPos;
      const on = i === state.songCursor;
      const tempo = p.bpmMode === "seq" ? seq.bpm : p.bpm;
      const name = inside.columns >= 50 ? `${sequenceName(song[i]).padEnd(12)} ` : "";
      const line = `${live ? "▶" : " "}${String(i + 1).padStart(3)}  SEQ ${String(song[i] + 1).padStart(3)}  ${name}${String(seq.bars).padStart(3)} bars  ${tempo.toFixed(1)}`;
      const style = on ? { fg: "#000000", bg: C.accent, bold: true } : live ? { fg: C.play, bold: true } : { fg: C.text };
      text(frame, inside.x, top + row, line.padEnd(Math.min(inside.columns, line.length + 1)), style, inside);
    }
  }
  if (progressRow) {
    const pct = state.seqUi.progress ?? 0;
    const w = Math.max(4, inside.columns - 16);
    const fill = Math.round(pct * w);
    text(frame, inside.x, inside.y + inside.rows - 1, `RENDER ${"█".repeat(fill)}${"░".repeat(w - fill)} ${Math.round(pct * 100)}%`, { fg: C.play }, inside);
  }
  drawOverlays(state, frame, inside);
  drawExport(state, frame, inside);
}

function drawExport(state: State, frame: Frame, r: Rect): void {
  const ui = state.seqUi;
  if (ui.exportStage === "menu") {
    drawPopup(frame, r, "EXPORT SONG", [
      { text: "B2 audio mixdown (WAV)", style: { fg: C.text, bold: true } },
      { text: "B3 new sequence · B1 cancel", style: { fg: C.text } },
    ]);
  } else if (ui.exportStage === "name") {
    const n = ui.name;
    const shown = [...n.chars];
    while (shown.length <= n.at) shown.push(" ");
    const chars = shown.join("");
    const inner = drawPopup(frame, r, "SONG NAME", [
      { text: chars.padEnd(Math.max(16, chars.length)), style: { fg: C.selected, bold: true } },
      { text: "←→ letter ⏎ next B3 Do It", style: { fg: C.muted } },
    ]);
    const x = inner.x + n.at;
    if (x < inner.x + inner.columns) text(frame, x, inner.y, shown[n.at] === " " ? "_" : shown[n.at], { fg: "#000000", bg: C.accent, bold: true });
  }
}
