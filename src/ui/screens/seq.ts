// Sequence Mode: the pads pick sequences across the eight sequence banks;
// the display shows the playhead, length, tempo, Q, swing, time signature,
// the record/quantize/metronome/count-in state and an overview of the events.
import { paint, text, type Frame, type Rect, type StyleInput } from "tui";
import { ticksPerBar } from "../../model.ts";
import { link } from "../ctx.ts";
import { armed } from "../modifiers.ts";
import { C, type State, colorOf, curSequence, globalPad } from "../state.ts";
import { drawParamRow, type ParamCell } from "./lcd.ts";
import { knobCells } from "./sample.ts";
import {
  drawOverlays,
  formatTick,
  lengthKnob,
  metroVolumeKnob,
  movePlayhead,
  nudgeTempo,
  padLabel,
  padsPlaySamples,
  playhead,
  qKnob,
  rtSwingKnob,
  selectSequence,
  sequenceName,
  sequencePadLook,
  tempoEncoder,
  tempo,
  timeSigKnob,
  toggleBpmFine,
  toggleBpmMode,
  toggleBpmWindow,
} from "./seqtools.ts";
import type { Screen } from "./types.ts";

export const seqScreen: Screen = {
  id: "seq",
  title: "SEQ",
  draw: (state, frame, rect) => drawSeqScreen(state, frame, rect),
  knobs: (state) => [lengthKnob(state, false), qKnob(state), rtSwingKnob(state)],
  shiftKnobs: (state) => [lengthKnob(state, true), timeSigKnob(state), metroVolumeKnob(state)],
  buttons: (state) => [
    { label: "BPM", tab: tempo(state).toFixed(2), press: () => toggleBpmWindow(state), active: state.seqUi.bpmWindow },
    { label: state.project.bpmMode === "seq" ? "SEQ BPM" : "GBL BPM", tab: state.project.bpmMode.toUpperCase(), press: () => toggleBpmMode(state), active: state.project.bpmMode === "seq" },
    {
      label: "REC QNT",
      tab: "Rec Quant",
      press: () => {
        state.project.recQuantize = !state.project.recQuantize;
        state.status = `rec quantize ${state.project.recQuantize ? `on (${state.project.q})` : "off"}`;
      },
      active: state.project.recQuantize,
    },
  ],
  encoder: {
    label: "playhead",
    turn: (state, dir, shift) => (tempoEncoder(state) ? nudgeTempo(state, dir) : movePlayhead(state, dir, shift)),
  },
  push: {
    label: "BPM whole/dec",
    press: (state) => (state.seqUi.bpmWindow ? toggleBpmFine(state) : (state.status = "B1 opens the BPM window")),
  },
  minusPlus: {
    label: "sequence",
    press: (state, dir) => (state.seqUi.bpmWindow ? nudgeTempo(state, dir) : selectSequence(state, state.curSeq + dir)),
  },
  padRole: (state) => (padsPlaySamples(state) ? "play the sample" : "pick a sequence"),
  pad: (state, local) => {
    if (padsPlaySamples(state)) return false;
    selectSequence(state, globalPad(state, local));
    return true;
  },
  padLook: (state, local) => (padsPlaySamples(state) ? null : sequencePadLook(state, local)),
  enter: (state) => {
    state.status = `${sequenceName(state.curSeq)} · pads pick a sequence · SEQ REC arms`;
  },
  leave: (state) => {
    state.seqUi.sampleSeq = false;
    state.seqUi.bpmWindow = false;
    state.seqUi.bpmFine = false;
  },
};

const BARS = " ▁▂▃▄▅▆▇█";

/** "001 . 01 . 000": bar, beat and tick as the hardware shows the playhead. */
export function positionText(state: State, tick: number): string {
  const [bar, beat, t] = formatTick(state, tick).split(".");
  return `${bar.padStart(3, "0")} . ${beat.padStart(2, "0")} . ${t}`;
}

/**
 * The Sequence page as the hardware draws it: the sequence name, the time
 * signature with the metronome and count-in, the playhead bar, and the
 * length, Q and swing along the bottom. Pad lanes fill any room between.
 */
export function drawSeqScreen(state: State, frame: Frame, rect: Rect): void {
  if (rect.rows < 3 || rect.columns < 20) return;
  const p = state.project;
  const st = link.status;
  const row = (y: number): Rect => ({ x: rect.x, y, columns: rect.columns, rows: 1 });
  const bottom = rect.y + rect.rows;
  let y = rect.y;

  // Seq A01, what is queued next, and Sample/Seq.
  const queued = state.playing && st && st.queued >= 0 ? `next Seq ${padLabel(st.queued)}` : "";
  text(frame, rect.x, y, `Seq ${padLabel(state.curSeq)}`, { fg: C.accent, bold: true }, row(y));
  const right = [state.seqUi.sampleSeq ? "SAMPLE/SEQ" : "", queued].filter(Boolean).join("  ");
  text(frame, rect.x + rect.columns - right.length, y, right, { fg: C.play, bold: true }, row(y));
  y++;

  // 4/4, the metronome setting, the count-in icon (red when on).
  const metro = p.metronome === "off" ? "Off" : p.metronome === "on" ? "On" : "Rec";
  text(frame, rect.x, y, `${p.timeSig[0]}/${p.timeSig[1]}`, { fg: C.accent, bold: true }, row(y));
  const met = `♩ ${metro}`;
  text(frame, rect.x + Math.floor((rect.columns - met.length) / 2), y, met, { fg: p.metronome === "off" ? C.faint : C.text, bold: true }, row(y));
  text(frame, rect.x + rect.columns - 4, y, "1234", p.countIn ? { fg: C.rec, bold: true } : { fg: C.faint });
  if (armed(state, "erase")) text(frame, rect.x + 6, y, "ERASE: pad = sequence", { fg: C.rec }, { x: rect.x + 6, y, columns: Math.floor(rect.columns / 2) - 10, rows: 1 });
  y++;

  // The playhead bar: stopped, playing or recording, then bar . beat . tick.
  const params = bottom - y >= 4 ? 2 : bottom - y >= 2 ? 1 : 0;
  const free = bottom - params - y;
  // The pad lanes get room first: a full bar with a gap around the lanes, then a thin bar, then no gaps.
  const [barRows, gap] = free >= 7 ? [3, 1] : free >= 4 ? [1, 1] : free >= 3 ? [1, 0] : [free >= 1 ? 1 : 0, 0];
  // Without room for the pad lanes the bar sits in the middle of the space, as on the hardware.
  if (free - barRows - 2 * gap < 2) y += Math.floor((free - barRows) / 2);
  if (barRows > 0) {
    const rec = state.seqRecord;
    const blink = Math.floor(state.clock() / 400) % 2 === 0;
    const recText = !rec ? "" : st?.countIn ? "COUNT-IN" : st?.recording ? "● REC" : "● ARMED";
    const bar: Rect = { x: rect.x, y, columns: rect.columns, rows: barRows };
    const bg = rec && (st?.recording || blink) ? 124 : 25;
    paint(frame, bar, { bg });
    const mid = y + Math.floor(barRows / 2);
    const icon = rec ? "●" : state.playing ? "▶" : "■";
    text(frame, rect.x + 2, mid, icon, { fg: C.selected, bg, bold: true });
    const pos = positionText(state, playhead(state));
    text(frame, rect.x + Math.floor((rect.columns - pos.length) / 2), mid, pos, { fg: C.selected, bg, bold: true });
    if (recText) text(frame, rect.x + rect.columns - recText.length - 2, mid, recText, { fg: C.selected, bg, bold: true });
    y += barRows;
  }

  if (params > 0) {
    const shift = armed(state, "shift");
    const cells: (ParamCell | null)[] = shift
      ? knobCells([lengthKnob(state, true), timeSigKnob(state), metroVolumeKnob(state)], -1)
      : [
          { label: `${curSequence(state).bars} Bars` },
          { label: `Q ${p.q}` },
          { label: "RT Swing", value: `${p.rtSwing}%`, meter: (p.rtSwing - 50) / 25 },
        ];
    drawParamRow(frame, { x: rect.x, y: bottom - params, columns: rect.columns, rows: params }, cells, !shift);
  }
  const lanes: Rect = { x: rect.x, y: y + gap, columns: rect.columns, rows: bottom - params - y - 2 * gap };
  if (lanes.rows >= 2) drawOverview(state, frame, lanes);
  drawOverlays(state, frame, rect);
  // A locate while stopped changes no transport state the link reports: draw again once the engine answers.
  if (!link.transportSettled) frame.animate();
}

/** Pad lanes over the sequence's length: each column the loudest hit in its span, the playhead highlighted. */
export function drawOverview(state: State, frame: Frame, r: Rect): void {
  const seq = curSequence(state);
  const bar = ticksPerBar(state.project.timeSig);
  const len = seq.bars * bar;
  const pads = [...new Set(seq.events.filter((e) => e.tick < len).map((e) => e.pad))].sort((a, b) => a - b);
  if (pads.length === 0) {
    text(frame, r.x, r.y, padsPlaySamples(state) ? "empty — the pads play samples; PLAY records" : "empty — SEQ REC, then PLAY, then play the pads", { fg: C.faint }, r);
    return;
  }
  const labelW = 4;
  const cols = Math.max(1, r.columns - labelW);
  const per = len / cols;
  const head = state.playing ? Math.floor(((link.status?.tick ?? 0) % len) / per) : -1;
  // Ruler: bar numbers where they fit.
  const showRuler = r.rows > Math.min(4, pads.length + 1);
  if (showRuler) {
    let last = -99;
    for (let b = 0; b < seq.bars; b++) {
      const x = Math.floor((b * bar) / per);
      const label = String(b + 1);
      if (x < last + label.length + 1) continue;
      text(frame, r.x + labelW + x, r.y, label, { fg: C.faint }, r);
      last = x;
    }
  }
  const top = r.y + (showRuler ? 1 : 0);
  const rows = r.y + r.rows - top;
  const shown = pads.length > rows ? pads.slice(0, Math.max(0, rows - 1)) : pads;
  shown.forEach((pad, row) => {
    const y = top + row;
    const color = colorOf(link.sample(state.project, state.project.pads[pad]?.sample ?? null));
    text(frame, r.x, y, padLabel(pad), { fg: color, bold: true }, r);
    const vel = new Array<number>(cols).fill(0);
    for (const e of seq.events) {
      if (e.pad !== pad || e.tick >= len) continue;
      const c = Math.min(cols - 1, Math.floor(e.tick / per));
      vel[c] = Math.max(vel[c], e.vel);
    }
    for (let c = 0; c < cols; c++) {
      const v = vel[c];
      const onBar = c === 0 || Math.floor((c * per) / bar) !== Math.floor(((c - 1) * per) / bar);
      const ch = v > 0 ? BARS[Math.max(1, Math.ceil((v / 127) * 8))] : onBar ? "┊" : "·";
      let style: StyleInput = v > 0 ? { fg: color, bold: true } : { fg: C.faint };
      if (c === head) style = { ...style, bg: state.seqRecord ? C.rec : C.line };
      text(frame, r.x + labelW + c, y, ch, style, r);
    }
  });
  if (shown.length < pads.length) {
    text(frame, r.x, top + shown.length, `+${pads.length - shown.length} more pads`, { fg: C.faint }, r);
  }
}
