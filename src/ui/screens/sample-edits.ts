// Edits that write audio: Trim Sample, Normalize, Extract, Save Sample and
// Resample. Each writes a new 24-bit WAV in the recordings folder (a source
// file is never replaced), points the pad at it and loads it into the engine.
import { text } from "tui";
import { relative } from "node:path";
import { type Audio } from "../../audiofile.ts";
import { defaultPad, type Pad } from "../../model.ts";
import { assignSample, extractSlice, nextFreePad, normalizeSample, peakLevel, saveSample, trimSample } from "../../sampleedit.ts";
import { PROJECT_ROOT, RECORD_DIR, link, rt } from "../ctx.ts";
import { pushUndo, syncEngine } from "../edit.ts";
import { C, type ScreenId, type State, clamp, globalPad, padAt, padName, sampleOf } from "../state.ts";
import { globalName } from "./record.ts";
import { setScreen } from "./index.ts";
import { editIndex, editPad, sui } from "./sample-state.ts";
import { boxFor } from "./sample.ts";
import type { Screen } from "./types.ts";

/** Pad settings for a brand-new sample: whole sample, slices given or none. */
export function freshPatch(points: number[] = [0]): Partial<Pad> {
  const d = defaultPad();
  return { start: 0, end: 1, loopPoint: 0, chop: { ...d.chop, on: points.length > 1, type: points.length > 1 ? "manual" : d.chop.type, points } };
}

/** Writes `audio` as `<name>.wav`, puts it on `pad` with `patch`, and loads it into the engine. Returns the path as stored. */
export function storeAudio(state: State, pad: number, audio: Audio, name: string, patch: Partial<Pad>): string {
  const path = saveSample(RECORD_DIR, name, audio);
  const rel = relative(PROJECT_ROOT, path);
  const { project, id } = assignSample(state.project, pad, rel, patch);
  state.project = project;
  link.loadAudio(id, audio);
  syncEngine(state);
  return rel;
}

function audioOf(p: Pad): Audio | undefined {
  return p.sample ? link.buffers.get(p.sample) : undefined;
}

function baseName(state: State, p: Pad): string {
  const s = link.sample(state.project, p.sample);
  return (s?.name ?? p.sample ?? "sample").replace(/\.[a-z0-9]+$/i, "");
}

/** SHIFT+PAD 13 TRIM SAMPLE: discards the audio outside Start..End. */
export function trim(state: State): void {
  const pad = editIndex(state);
  const p = state.project.pads[pad];
  const audio = audioOf(p);
  if (!audio) {
    state.status = "TRIM SAMPLE: no sample on this pad";
    return;
  }
  if (Math.min(p.start, p.end) <= 0 && Math.max(p.start, p.end) >= 1) {
    state.status = "TRIM SAMPLE: nothing outside Start and End";
    return;
  }
  pushUndo(state);
  const edit = trimSample(audio, p);
  const rel = storeAudio(state, pad, edit.audio, `${baseName(state, p)}-trim`, edit.pad);
  state.status = `TRIM SAMPLE: ${(edit.audio.frames / 44100).toFixed(2)}s kept → ${rel}`;
}

/** SHIFT+B2 NORMALIZE: the peak between Start and End to 0 dB. */
export function normalize(state: State): void {
  const pad = editIndex(state);
  const p = state.project.pads[pad];
  const audio = audioOf(p);
  if (!audio) {
    state.status = "NORMALIZE: no sample on this pad";
    return;
  }
  const edit = normalizeSample(audio, p);
  const before = peakLevel(audio);
  if (before <= 0) {
    state.status = "NORMALIZE: the sample is silent";
    return;
  }
  pushUndo(state);
  const rel = storeAudio(state, pad, edit.audio, `${baseName(state, p)}-norm`, edit.pad);
  state.status = `NORMALIZE: peak to 0 dB → ${rel}`;
}

/** SHIFT+B1 in CHOP: the selected slice as a new sample on the next free pad. */
export function extract(state: State): void {
  const p = padAt(state, state.chopSource);
  const audio = audioOf(p);
  if (!audio) {
    state.status = "EXTRACT: no sample on this pad";
    return;
  }
  const target = nextFreePad(state.project.pads, globalPad(state, 0));
  if (target < 0) {
    state.status = "EXTRACT: no free pad";
    return;
  }
  pushUndo(state);
  const slice = clamp(state.cursor, 0, p.chop.points.length - 1);
  const edit = extractSlice(audio, p, p.chop.points, slice);
  storeAudio(state, target, edit.audio, `${baseName(state, p)}-slice${slice + 1}`, edit.pad);
  state.status = `EXTRACT: slice ${slice + 1} → pad ${globalName(target)}`;
}

/** SHIFT+PAD 15 WARP: Time Stretch or Pitch. */
export function toggleWarpMode(state: State): void {
  const p = editPad(state);
  p.warpMode = p.warpMode === "pitch" ? "stretch" : "pitch";
  state.status = `warp mode ${p.warpMode === "pitch" ? "PITCH (Semi/Fine unavailable)" : "TIME STRETCH"}${p.warp === "off" ? " — set Warp on the TUNE page (K3)" : ""}`;
}

/** Opens a menu screen that returns to the screen it came from. */
export function openFrom(state: State, id: ScreenId): void {
  const ui = sui(state);
  if (!MENUS.has(state.mode)) ui.back = state.mode;
  setScreen(state, id);
}
export const MENUS = new Set<ScreenId>(["savesample", "resample", "fader", "inputconfig"]);

export function goBackFrom(state: State): void {
  setScreen(state, MENUS.has(sui(state).back) ? "sample" : sui(state).back);
}

// ---- Save Sample: a name, then B3 Do It ----

const CHARS = " ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const MAX_NAME = 32;

function turnChar(state: State, dir: number): void {
  const ui = sui(state);
  const chars = [...ui.name.padEnd(ui.nameAt + 1, " ")];
  const at = Math.max(0, CHARS.indexOf(chars[ui.nameAt]));
  chars[ui.nameAt] = CHARS[(at + dir + CHARS.length) % CHARS.length];
  ui.name = chars.join("").trimEnd();
}

function doSave(state: State): void {
  const ui = sui(state);
  const pad = editIndex(state);
  const p = state.project.pads[pad];
  const audio = audioOf(p);
  const name = ui.name.trim();
  if (!audio || !name) {
    state.status = audio ? "SAVE SAMPLE: type a name first" : "SAVE SAMPLE: no sample on this pad";
    return;
  }
  pushUndo(state);
  const rel = storeAudio(state, pad, audio, name, {});
  goBackFrom(state);
  state.status = `saved ${rel}`;
}

export const saveSampleScreen: Screen = {
  id: "savesample",
  title: "SAVE SAMPLE",
  draw: (state, frame, rect) => {
    const inside = boxFor(state, frame, rect, "SAVE SAMPLE");
    const ui = sui(state);
    const name = ui.name.padEnd(Math.max(ui.name.length, ui.nameAt + 1), " ");
    text(frame, inside.x + 1, inside.y, `pad ${padName(state, state.cursor)}  ${sampleOf(state, state.cursor)?.name ?? "(empty)"}`, { fg: C.muted }, inside);
    text(frame, inside.x + 1, inside.y + 1, "NAME ", { fg: C.muted }, inside);
    for (let i = 0; i < name.length; i++) {
      const at = i === ui.nameAt;
      text(frame, inside.x + 6 + i, inside.y + 1, name[i] === " " && at ? "_" : name[i], { fg: at ? "#000000" : C.text, bg: at ? C.accent : undefined, bold: true }, inside);
    }
    if (inside.rows > 3) text(frame, inside.x + 1, inside.y + 3, "encoder letter · push next · -/+ move · B2 erase (SHIFT: all) · B3 Do It", { fg: C.faint }, inside);
  },
  buttons: (state) => [
    { label: "CANCEL", press: () => goBackFrom(state) },
    {
      label: "ERASE",
      press: () => {
        const ui = sui(state);
        ui.name = ui.name.slice(0, ui.nameAt) + ui.name.slice(ui.nameAt + 1);
      },
    },
    { label: "DO IT!", press: () => doSave(state) },
  ],
  shiftButtons: (state) => [
    null,
    {
      label: "ERASE ALL",
      press: () => {
        sui(state).name = "";
        sui(state).nameAt = 0;
      },
    },
    null,
  ],
  encoder: { label: "letter", turn: (state, dir) => turnChar(state, dir) },
  push: { label: "next", press: (state) => (sui(state).nameAt = Math.min(MAX_NAME - 1, sui(state).nameAt + 1)) },
  minusPlus: { label: "move", press: (state, dir) => (sui(state).nameAt = clamp(sui(state).nameAt + dir, 0, Math.min(MAX_NAME - 1, sui(state).name.length))) },
  enter: (state) => {
    const ui = sui(state);
    const p = editPad(state);
    ui.name = p.sample ? baseName(state, p).slice(0, MAX_NAME) : "";
    ui.nameAt = Math.min(MAX_NAME - 1, ui.name.length);
    state.status = p.sample ? "SAVE SAMPLE: name it, then B3 Do It (B1 cancels)" : "SAVE SAMPLE: this pad has no sample";
  },
};

// ---- Resample: render the current sequence onto a chosen pad ----

export function resamplePick(state: State, local: number): void {
  const ui = sui(state);
  if (ui.rendering >= 0) return;
  const pad = globalPad(state, local);
  const seq = state.curSeq;
  ui.rendering = pad;
  state.status = `RESAMPLE: rendering SEQ ${seq + 1} → pad ${globalName(pad)}…`;
  link
    .render(state.project, { sequence: seq })
    .then((res) => {
      pushUndo(state);
      const audio: Audio = { l: res.l, r: res.r, frames: res.frames };
      const rel = storeAudio(state, pad, audio, `resample-seq${seq + 1}`, freshPatch());
      if (state.mode === "resample") goBackFrom(state);
      state.status = `RESAMPLE: SEQ ${seq + 1} → pad ${globalName(pad)} · ${(res.frames / 44100).toFixed(2)}s · ${rel}`;
    })
    .catch((err: Error) => {
      state.status = `RESAMPLE failed: ${err.message}`;
    })
    .finally(() => {
      ui.rendering = -1;
      rt.appRef?.redraw();
    });
}

export const resampleScreen: Screen = {
  id: "resample",
  title: "RESAMPLE",
  draw: (state, frame, rect) => {
    const inside = boxFor(state, frame, rect, "RESAMPLE");
    const ui = sui(state);
    const busy = ui.rendering >= 0;
    text(frame, inside.x + 1, inside.y, busy ? `rendering SEQ ${state.curSeq + 1} → pad ${globalName(ui.rendering)}…` : `Tap the pad that gets SEQ ${state.curSeq + 1} as a new sample.`, { fg: busy ? C.accent : C.text, bold: true }, inside);
    if (inside.rows > 2) text(frame, inside.x + 1, inside.y + 2, "One pass of the sequence, rendered offline. esc cancels.", { fg: C.muted }, inside);
  },
  pad: (state, local) => {
    resamplePick(state, local);
    return true;
  },
  buttons: (state) => [{ label: "CANCEL", press: () => goBackFrom(state) }, null, null],
  enter: (state) => {
    state.status = `RESAMPLE: tap a pad for SEQ ${state.curSeq + 1}`;
  },
};
