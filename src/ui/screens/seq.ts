// Sequence Mode: the pads pick sequences across the eight sequence banks;
// the display shows the playhead, length, tempo, Q, swing, time signature,
// the record/quantize/metronome/count-in state and an overview of the events.
import { text, type Frame, type Rect, type StyleInput } from "tui";
import { ticksPerBar } from "../../model.ts";
import { link } from "../ctx.ts";
import { armed } from "../modifiers.ts";
import { BANK_NAMES, C, type State, colorOf, curSequence, globalPad } from "../state.ts";
import { boxFor } from "./sample.ts";
import {
  type Chip,
  drawOverlays,
  flowChips,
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
  tempoText,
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
    { label: "BPM", press: () => toggleBpmWindow(state), active: state.seqUi.bpmWindow },
    { label: state.project.bpmMode === "seq" ? "SEQ BPM" : "GBL BPM", press: () => toggleBpmMode(state), active: state.project.bpmMode === "seq" },
    {
      label: "REC QNT",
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

export function drawSeqScreen(state: State, frame: Frame, rect: Rect): void {
  const p = state.project;
  const seq = curSequence(state);
  const title = `SEQ ${state.curSeq + 1}${state.seqUi.sampleSeq ? " · SAMPLE/SEQ" : ""} · BANK ${BANK_NAMES[state.bank]}`;
  const inside = boxFor(state, frame, rect, title);
  if (inside.rows < 2 || inside.columns < 20) return;
  const st = link.status;
  const rec = state.seqRecord;
  const recText = !rec ? "" : st?.countIn ? "● COUNT-IN" : st?.recording ? "● REC" : "● ARMED";
  const blink = Math.floor(state.clock() / 400) % 2 === 0;
  const chips: Chip[] = [
    { text: `${state.playing ? "▶" : "■"} ${formatTick(state, playhead(state))}`, style: { fg: state.playing ? C.play : C.text, bold: true } },
    { text: sequenceName(state.curSeq), style: { fg: C.selected } },
    { text: `LEN ${seq.bars}`, style: { fg: C.text } },
    { text: `♩${tempoText(state)} ${p.bpmMode.toUpperCase()}`, style: { fg: C.accent, bold: true } },
    { text: `Q ${p.q}`, style: { fg: C.text } },
    { text: `SW ${p.rtSwing}%`, style: { fg: C.text } },
    { text: `${p.timeSig[0]}/${p.timeSig[1]}`, style: { fg: C.text } },
  ];
  const queued = state.playing && st && st.queued >= 0 ? `→ SEQ ${st.queued + 1}` : "";
  const icons: Chip[] = [
    { text: recText, style: { fg: C.rec, bold: true, ...(st?.armed && !blink ? { dim: true } : {}) } },
    { text: p.recQuantize ? "RQ" : "", style: { fg: C.accent, bold: true } },
    { text: `MET ${p.metronome === "off" ? "Off" : p.metronome === "on" ? "On" : "Rec"}`, style: { fg: p.metronome === "off" ? C.faint : C.accent } },
    { text: "1234", style: p.countIn ? { fg: C.rec, bold: true } : { fg: C.faint } },
    { text: queued, style: { fg: C.play, bold: true } },
    { text: armed(state, "erase") ? "ERASE: pad = sequence" : "", style: { fg: C.rec } },
  ];
  const narrow = inside.columns < 60;
  let y = inside.y;
  y += flowChips(frame, inside, y, narrow ? chips : [...chips, ...icons], 2);
  if (narrow && y < inside.y + inside.rows) y += flowChips(frame, inside, y, icons, 1);
  const lanes: Rect = { x: inside.x, y, columns: inside.columns, rows: inside.y + inside.rows - y };
  if (lanes.rows > 0) drawOverview(state, frame, lanes);
  drawOverlays(state, frame, inside);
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
  const showRuler = r.rows > 2;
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
