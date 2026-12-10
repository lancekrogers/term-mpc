import { drawBox, paint, text, type Frame, type Rect } from "tui";
import { drawDevice, type DeviceModel, type PadCell } from "../device.ts";
import { dbToGain } from "../model.ts";
import { link } from "./ctx.ts";
import { knobPages } from "./knobs.ts";
import { drawBrowser, drawHelp, drawIntro, drawPicker } from "./overlays.ts";
import { drawRecordScreen, globalName } from "./screens/record.ts";
import { drawSampleScreen } from "./screens/sample.ts";
import { drawSeqScreen } from "./screens/seq.ts";
import { drawSongScreen } from "./screens/song.ts";
import { BANK_NAMES, C, COLS, MODES, type Mode, PADS, ROWS, type State, colorOf, dbMeter, globalPad, padAt, padUsed, sampleOf, sixteenOn, stepOn } from "./state.ts";
import { releaseHeld, syncTransport } from "./transport.ts";

export function buildDeviceModel(state: State): DeviceModel {
  const chop = state.mode === "chop";
  const sliceCount = state.slices.length - 1;
  const pads: PadCell[] = [];
  for (let i = 0; i < PADS; i++) {
    const sample = sampleOf(state, chop ? state.chopSource : i);
    const name = (sample?.name.replace(/\.[a-z0-9]+$/i, "") ?? "—").toUpperCase().slice(0, 8);
    const pad = padAt(state, i);
    pads.push({
      label: chop ? `${i + 1}${i < sliceCount ? " SLC" : ""}` : `${i + 1} ${name}`,
      color: colorOf(sample),
      flash: state.flash[i]?.value ?? 0,
      level: Math.min(1, dbToGain(pad.volumeDb)),
      reverse: pad.reverse,
      noteOn: pad.noteOn,
      muted: pad.mute && !chop,
      used: !chop && padUsed(state, globalPad(state, i)),
      slice: chop && i < sliceCount,
    });
  }
  const cur = padAt(state, state.cursor);
  const pages = knobPages(state);
  const page = pages[Math.min(state.knobPage, Math.max(0, pages.length - 1))];
  const knobs = (page?.knobs ?? [])
    .slice(0, 3)
    .map((k, i) => ({ label: k.label, display: k.display, value: k.meter, active: i === state.knobSel }));
  while (knobs.length < 3) knobs.push({ label: `K${knobs.length + 1}`, display: "—", value: 0, active: false });
  const pos =
    state.playing && state.step >= 0 ? `${Math.floor(state.step / 4) + 1}.${(state.step % 4) + 1}` : "--.--";
  return {
    mode: state.mode,
    bank: state.bank,
    pads,
    cursor: state.cursor,
    knobs,
    masterVolume: state.project.mainVolume,
    dragging: state.dragId,
    sixteen: sixteenOn(state),
    noteOn: cur.noteOn,
    reverse: cur.reverse,
    knobTitle: page?.title ?? "KNOBS",
    knobPage: state.knobPage,
    knobPages: pages.length,
    transport: {
      playing: state.playing,
      recording: state.seqRecord,
      sampling: !!state.sampling,
      song: state.playChain,
      bpm: state.project.bpm,
      pos,
      seq: state.curSeq + 1,
    },
    fader: dbMeter(cur.volumeDb),
    shift: state.shift,
    muteMode: state.muteMode,
    status: link.fallback ? `[afplay] ${state.status}` : state.status,
    hint: MODE_HINTS[state.mode],
    audioError: state.audioError,
  };
}
// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export const MODE_HINTS: Record<Mode, string> = {
  sample: "tap pads · h/u/6 = note-on/reverse/16L · tab then [ ] knobs · F3 record · o load",
  chop: "tap pads = slices · F1 back to your kit · l = how many slices",
  record: "tap a pad to record · i = input · ctrl+t = test it · F1 back",
  seq: "space play · ctrl+r record taps · enter add a hit · F1 back",
  song: "arrows pick · enter add · space play (tab+space from here) · ctrl+x WAV · ctrl+n to a sequence",
};

export function view(state: State, frame: Frame): void {
  const rect = frame.rect;
  // Note On: release a held pad as soon as its key is let go.
  for (const [pad, by] of [...state.held]) {
    if (by !== "mouse" && !frame.held(by)) releaseHeld(state, pad);
  }
  if (rect.columns < 60 || rect.rows < 21) {
    text(frame, 1, 1, `term-mpc needs at least 60x21 (now ${rect.columns}x${rect.rows})`, { fg: C.muted });
    return;
  }

  paint(frame, rect, { bg: C.bg });
  syncTransport(state, frame);
  if (state.sampling) frame.animate();

  // The MPC Sample chassis when the terminal has room; a compact console otherwise.
  const drawn = drawDevice(frame, rect, buildDeviceModel(state));
  if (drawn) {
    state.deviceHits = drawn.controls;
    state.padHits = [];
    state.modeHits = [];
    const content: Rect = drawn.lcd;
    paint(frame, content, { bg: "#05070b" });
    drawMain(state, frame, content);
    if (state.help) drawHelp(state, frame);
    if (state.picking) drawPicker(state, frame);
    if (state.browsing) drawBrowser(state, frame);
    if (state.intro) drawIntro(state, frame);
    return;
  }
  state.deviceHits = [];

  const padsRows = ROWS * 3;
  const legendY = rect.rows - 1;
  const padsY = legendY - padsRows;
  const mainRect: Rect = { x: 0, y: 2, columns: rect.columns, rows: padsY - 2 };

  drawHeader(state, frame, { x: 0, y: 0, columns: rect.columns, rows: 1 });
  drawModeBar(state, frame, { x: 0, y: 1, columns: rect.columns, rows: 1 });
  drawMain(state, frame, mainRect);
  drawPads(state, frame, { x: 0, y: padsY, columns: rect.columns, rows: padsRows });
  drawLegend(state, frame, { x: 0, y: legendY, columns: rect.columns, rows: 1 });

  if (state.help) drawHelp(state, frame);
  if (state.picking) drawPicker(state, frame);
  if (state.browsing) drawBrowser(state, frame);
  if (state.intro) drawIntro(state, frame);
}

export function drawHeader(state: State, frame: Frame, rect: Rect): void {
  paint(frame, rect, { bg: C.panel });
  text(frame, 1, 0, "term-mpc", { fg: C.accent, bold: true });
  const pos =
    state.playing && state.step >= 0
      ? `${Math.floor(state.step / 4) + 1}.${(state.step % 4) + 1}`
      : "--.--";
  const song = state.project.song;
  const chain = state.playChain && song.length > 0 ? `SONG ${state.songPos + 1}/${song.length} · ` : "";
  const queued = link.status && link.status.queued >= 0 ? `→${link.status.queued + 1}` : "";
  const right = `${chain}BANK ${BANK_NAMES[state.bank]}  SEQ ${state.curSeq + 1}${queued}   ${state.project.bpm.toFixed(0)} BPM   ${state.playing ? "▶" : "■"} ${pos}`;
  const rx = Math.max(20, rect.columns - right.length - 2);
  text(frame, rx, 0, right, { fg: state.playing ? C.play : C.muted, bold: true });
}

export function drawModeBar(state: State, frame: Frame, rect: Rect): void {
  paint(frame, rect, { bg: "#0b0c0f" });
  state.modeHits = [];
  const wide = rect.columns >= 88;
  let x = 1;
  for (const mode of MODES) {
    const label = wide ? `${mode.key.toUpperCase()} ${mode.label}` : mode.label;
    const cell = ` ${label} `;
    const on = state.mode === mode.id;
    paint(frame, { x, y: rect.y, columns: cell.length, rows: 1 }, { bg: on ? C.accent : "#1b1d23" });
    text(frame, x, rect.y, cell, { fg: on ? "#000000" : C.muted, bold: on });
    state.modeHits.push({ x, y: rect.y, columns: cell.length, rows: 1, mode: mode.id });
    x += cell.length;
    if (x > rect.columns - 30) break;
  }

  const indicators: [string, (typeof C)[keyof typeof C]][] = [];
  if (state.audioError) indicators.push(["! AUDIO", C.rec]);
  if (state.sampling) indicators.push(["● SMP", C.rec]);
  if (state.seqRecord) indicators.push(["● REC", C.rec]);
  if (state.project.metronome !== "off") indicators.push(["MET", C.muted]);
  if (link.fallback) indicators.push(["AFPLAY", C.rec]);
  if (state.inputIndex !== null) indicators.push([`IN${state.inputIndex}`, C.faint]);

  // Always-visible essentials on the right, then status indicators left of them.
  const essentials = "? help   ctrl+c quit";
  let ix = rect.columns - essentials.length - 2;
  if (ix > x + 1) text(frame, ix, rect.y, essentials, { fg: C.muted });
  else ix = rect.columns - 2;
  for (const [label, color] of indicators) {
    ix -= label.length + 1;
    if (ix <= x + 1) break;
    text(frame, ix, rect.y, label, { fg: color, bold: label.startsWith("●") || label.startsWith("!") });
  }
}

export function drawMain(state: State, frame: Frame, rect: Rect): void {
  if (rect.rows < 4) return;
  switch (state.mode) {
    case "record":
      drawRecordScreen(state, frame, rect);
      break;
    case "seq":
      drawSeqScreen(state, frame, rect);
      break;
    case "song":
      drawSongScreen(state, frame, rect);
      break;
    case "chop":
      drawSampleScreen(state, frame, rect, true);
      break;
    default:
      drawSampleScreen(state, frame, rect, false);
  }
}
export function drawPads(state: State, frame: Frame, rect: Rect): void {
  const gap = 1;
  const padW = Math.floor((rect.columns - (COLS - 1) * gap) / COLS);
  const padH = 3;
  state.padHits = [];
  const chop = state.mode === "chop";
  const sliceCount = state.slices.length - 1;

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const pad = (ROWS - 1 - r) * COLS + c; // pad 1 bottom-left
      const box: Rect = { x: rect.x + c * (padW + gap), y: rect.y + r * padH, columns: padW, rows: padH };
      const sample = sampleOf(state, chop ? state.chopSource : pad);
      const color = colorOf(sample);
      const selected = pad === state.cursor;
      const kitPad = padAt(state, pad);
      const gpad = globalPad(state, pad);
      const muted = kitPad.mute && !chop;
      const sliceHere = chop && pad < sliceCount;
      const v = Math.min(1, Math.max(0, state.flash[pad].update(frame)));
      const live =
        state.playing && !muted && stepOn(state, state.curSeq, gpad, Math.max(0, state.step)) && !(chop && sliceHere);

      const inner = drawBox(frame.cells, box, {
        border: selected ? "heavy" : "rounded",
        style: frame.styles.style({ fg: live ? color : selected ? C.selected : sliceHere ? C.slice : C.line }),
      });

      paint(frame, inner, { bg: v > 0.02 ? (sliceHere ? C.slice : color) : C.panel });
      const hot = v > 0.5;
      const nameFg = hot ? "#000000" : muted ? C.faint : selected ? C.selected : sliceHere ? C.slice : color;
      text(frame, inner.x + 1, inner.y, String(pad + 1).padStart(2, " "), { fg: nameFg, bold: true });
      const name = chop
        ? sliceHere
          ? "SLICE"
          : "—"
        : (sample?.name.replace(".wav", "") ?? "—").toUpperCase();
      text(frame, inner.x + 4, inner.y, name, { fg: nameFg, bold: selected || hot || sliceHere });

      if (inner.columns > 6 && !chop) {
        const used = padUsed(state, gpad);
        const markColor = muted ? C.rec : used ? color : C.faint;
        text(frame, inner.x + inner.columns - 2, inner.y, muted ? "M" : used ? "▪" : " ", { fg: markColor, bold: muted });
      }

      const level = Math.min(1, dbToGain(kitPad.volumeDb));
      if (level < 0.995 && box.columns > 4) {
        const barY = box.y + box.rows - 1;
        const filled = Math.max(1, Math.round(level * (box.columns - 2)));
        for (let i = 0; i < filled; i++) text(frame, box.x + 1 + i, barY, "━", { fg: color });
      }

      state.padHits.push({ ...box, pad });
    }
  }
}

export function drawLegend(state: State, frame: Frame, rect: Rect): void {
  paint(frame, rect, { bg: C.panel });
  let status = state.status;
  if (state.sampling) {
    const el = ((Date.now() - state.samplingStart) / 1000).toFixed(1);
    status = `● recording pad ${globalName(state.recPad)} · ${el}s · tap it again to stop`;
  }
  text(frame, 1, rect.y, status || "ready", { fg: state.seqRecord || state.sampling ? C.rec : C.text }, rect);
  const hint = MODE_HINTS[state.mode];
  const hx = rect.columns - hint.length - 2;
  if (hx > 40) text(frame, hx, rect.y, hint, { fg: C.faint }, rect);
}
