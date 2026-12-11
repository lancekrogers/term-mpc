// Pieces shared by the Sequence, Step Edit, Time Correct and Song screens:
// tempo, the sequence knobs, positions, sequence pads, Sample/Seq mode,
// the B1 Cancel / B3 Do It prompt and ERASE + knob/fader automation.
import { drawBox, text, type Frame, type Rect, type StyleInput } from "tui";
import {
  AUTO_PARAMS,
  DIVISIONS,
  PPQ,
  divisionTicks,
  eraseAutomation,
  setBars,
  stepBars,
  ticksPerBar,
  type AutoParam,
  type FaderTarget,
  type Pad,
} from "../../model.ts";
import { link } from "../ctx.ts";
import { pushUndo, setBpm } from "../edit.ts";
import { armed } from "../modifiers.ts";
import { BANK_NAMES, C, type State, clamp, clampI, curSequence, globalPad, padName, seqHasNotes } from "../state.ts";
import { autoField } from "../../engine/timing.ts";
import type { ButtonDef, KnobDef, PadLook } from "./types.ts";
import { bigWidth, drawBig } from "./lcd.ts";
import { setScreen } from "./index.ts";

// ---- tempo ----

/** The tempo the current sequence plays at (its own in SEQ mode, the global one in GBL). */
export function tempo(state: State): number {
  const p = state.project;
  return p.bpmMode === "seq" ? curSequence(state).bpm : p.bpm;
}

export function tempoText(state: State): string {
  return tempo(state).toFixed(1);
}

export function setTempo(state: State, bpm: number): void {
  const v = setBpm(state, bpm);
  state.status = `BPM ${v.toFixed(1)} (${state.project.bpmMode.toUpperCase()})`;
}

/** One encoder detent of tempo: a whole BPM, or a tenth in the window's decimal mode. */
export function nudgeTempo(state: State, dir: number, fine = state.seqUi.bpmFine): void {
  const step = fine ? 0.1 : 1;
  const now = tempo(state);
  setTempo(state, fine ? now + dir * step : Math.round(now) + dir);
}

export function toggleBpmWindow(state: State): void {
  const ui = state.seqUi;
  ui.bpmWindow = !ui.bpmWindow;
  if (!ui.bpmWindow) ui.bpmFine = false;
  state.status = ui.bpmWindow ? `BPM ${tempoText(state)}: encoder sets it · ⏎ whole/decimal · B1 closes` : `BPM ${tempoText(state)}`;
}

export function toggleBpmFine(state: State): void {
  state.seqUi.bpmFine = !state.seqUi.bpmFine;
  state.status = `BPM encoder: ${state.seqUi.bpmFine ? "decimals" : "whole numbers"}`;
}

export function toggleBpmMode(state: State): void {
  const p = state.project;
  p.bpmMode = p.bpmMode === "seq" ? "gbl" : "seq";
  state.status = p.bpmMode === "seq" ? "BPM: each sequence has its own (SEQ)" : "BPM: one tempo for every sequence (GBL)";
}

/** Whether the encoder sets the tempo now (BPM window open, or TAP TEMPO held). */
export function tempoEncoder(state: State): boolean {
  return state.seqUi.bpmWindow || armed(state, "tapTempo");
}

// ---- knobs shared by the screens ----

export const TIME_SIGS: [number, number][] = [
  [2, 4], [3, 4], [4, 4], [5, 4], [6, 4], [7, 4], [3, 8], [5, 8], [6, 8], [7, 8], [9, 8], [12, 8],
];

const barsText = (bars: number) => `${bars} bar${bars === 1 ? "" : "s"}`;

/** K1 LENGTH: 1, 2, 4 … 128 bars; `any` (SHIFT) steps one bar at a time. */
export function lengthKnob(state: State, any: boolean): KnobDef {
  const bars = curSequence(state).bars;
  return {
    label: any ? "LENGTH ±1" : "LENGTH",
    display: barsText(bars),
    meter: Math.log2(Math.min(bars, 128)) / 7,
    apply: (d) => {
      const seq = curSequence(state);
      const next = setBars(seq, any ? seq.bars + d : stepBars(seq.bars, d));
      if (next === seq) {
        state.status = `SEQ ${state.curSeq + 1} is ${barsText(seq.bars)} (from a song) — its length is fixed`;
        return;
      }
      state.project.sequences[state.curSeq] = next;
      state.status = `length ${barsText(next.bars)}`;
    },
  };
}

export function qKnob(state: State, after?: () => void): KnobDef {
  const p = state.project;
  return {
    label: "Q",
    display: p.q,
    meter: DIVISIONS.indexOf(p.q) / (DIVISIONS.length - 1),
    apply: (d) => {
      p.q = DIVISIONS[clampI(DIVISIONS.indexOf(p.q) + d, DIVISIONS.length - 1)];
      after?.();
      state.status = `Q ${p.q}`;
    },
  };
}

export function timeSigKnob(state: State): KnobDef {
  const p = state.project;
  const at = TIME_SIGS.findIndex(([n, d]) => n === p.timeSig[0] && d === p.timeSig[1]);
  return {
    label: "TIME SIG",
    display: `${p.timeSig[0]}/${p.timeSig[1]}`,
    meter: Math.max(0, at) / (TIME_SIGS.length - 1),
    apply: (d) => {
      const next = TIME_SIGS[clampI((at < 0 ? 2 : at) + d, TIME_SIGS.length - 1)];
      p.timeSig = [next[0], next[1]];
      state.status = `time signature ${next[0]}/${next[1]} (every sequence)`;
    },
  };
}

export function rtSwingKnob(state: State): KnobDef {
  const p = state.project;
  return {
    label: "RT SWING",
    display: `${p.rtSwing}%`,
    meter: (p.rtSwing - 50) / 25,
    apply: (d) => {
      p.rtSwing = clamp(p.rtSwing + d, 50, 75);
      state.status = `RT swing ${p.rtSwing}%`;
    },
    set: (v) => (p.rtSwing = Math.round(50 + clamp(v, 0, 1) * 25)),
  };
}

export function metroVolumeKnob(state: State): KnobDef {
  const p = state.project;
  return {
    label: "METRO VOL",
    display: `${Math.round(p.metroVolume * 100)}%`,
    meter: p.metroVolume,
    apply: (d) => {
      p.metroVolume = clamp(Math.round(p.metroVolume * 100 + d * 5) / 100, 0, 1);
      state.status = `metronome volume ${Math.round(p.metroVolume * 100)}%`;
    },
    set: (v) => (p.metroVolume = clamp(Math.round(v * 100) / 100, 0, 1)),
  };
}

// ---- positions ----

export function beatTicks(state: State): number {
  return (PPQ * 4) / state.project.timeSig[1];
}

/** "bar.beat.tick", counted from 1.1.000. */
export function formatTick(state: State, tick: number): string {
  const bar = ticksPerBar(state.project.timeSig);
  const beat = beatTicks(state);
  const t = Math.max(0, Math.round(tick));
  const inBar = t % bar;
  return `${Math.floor(t / bar) + 1}.${Math.floor(inBar / beat) + 1}.${String(inBar % beat).padStart(3, "0")}`;
}

/** The engine's playhead in the current sequence. */
export function playhead(state: State): number {
  return link.status?.tick ?? 0;
}

/** ENCODER on the Sequence screen: the playhead by a beat, or by Q with SHIFT. */
export function movePlayhead(state: State, dir: number, byQ: boolean): void {
  const step = byQ ? divisionTicks(state.project.q) : beatTicks(state);
  link.locate(dir * step);
  state.status = `playhead ${dir > 0 ? "+" : "−"}1 ${byQ ? state.project.q : "beat"}`;
}

// ---- sequences on the pads ----

/** Sample/Seq mode, or SEQ RECORD armed: the pads play samples under the Sequence display. */
export function padsPlaySamples(state: State): boolean {
  return state.seqUi.sampleSeq || state.seqRecord;
}

/** SEQ held + SAMPLE (or the reverse). */
export function enterSampleSeq(state: State): void {
  if (state.mode !== "seq") setScreen(state, "seq");
  state.seqUi.sampleSeq = true;
  state.status = "SAMPLE/SEQ: pads play samples under the Sequence display · SEQ or SAMPLE leaves";
}

/** SEQ or SAMPLE alone: that mode, leaving Sample/Seq. */
export function leaveSampleSeq(state: State, to: "seq" | "sample"): void {
  const was = state.seqUi.sampleSeq;
  state.seqUi.sampleSeq = false;
  if (state.mode !== to) setScreen(state, to);
  else if (was) state.status = "SEQ: pads pick sequences";
}

export function selectSequence(state: State, index: number): void {
  const i = clampI(index, state.project.sequences.length - 1);
  if (state.playing && state.playChain) {
    state.status = "the song is playing — stop it to pick a sequence";
    return;
  }
  link.selectSequence(i);
  if (state.playing) {
    state.status = i === state.curSeq ? `SEQ ${i + 1} keeps playing` : `SEQ ${i + 1} queued — plays after SEQ ${state.curSeq + 1}`;
    return;
  }
  state.curSeq = i;
  state.status = `SEQ ${i + 1}${seqHasNotes(state, i) ? "" : " (empty)"}`;
}

/** The stopped current sequence's flash: on for one phase, off for the next. */
export const BLINK_MS = 500;

/** A pad standing for a sequence of the current bank: lit with events, filled while playing, blinking while queued, flashing while stopped as the current one. */
export function sequencePadLook(state: State, local: number, current = state.curSeq): PadLook {
  const i = globalPad(state, local);
  const queued = state.playing ? (link.status?.queued ?? -1) : -1;
  const blink = Math.floor(state.clock() / 250) % 2 === 0;
  const flash = state.mode === "seq" && !state.playing && i === current && Math.floor(state.clock() / BLINK_MS) % 2 === 0;
  return {
    label: `S${i + 1}`,
    lit: seqHasNotes(state, i),
    hot: (state.playing && i === state.curSeq) || (i === queued && blink) || flash,
    selected: i === current,
    marked: !!state.copy?.to.includes(i),
    color: seqHasNotes(state, i) ? C.play : C.line,
  };
}

export function sequenceName(i: number): string {
  return `Sequence ${String(i + 1).padStart(2, "0")}`;
}

export function padLabel(pad: number): string {
  return `${BANK_NAMES[Math.floor(pad / 16)] ?? "?"}${String((pad % 16) + 1).padStart(2, "0")}`;
}

// ---- B1 Cancel / B3 Do It ----

export function ask(state: State, title: string, run: () => void): void {
  state.seqUi.confirm = { title, run };
  state.status = `${title} — B3 Do It · B1 Cancel`;
}

export function confirmButtons(state: State): (ButtonDef | null)[] {
  const c = state.seqUi.confirm;
  if (!c) return [null, null, null];
  return [
    {
      label: "CANCEL",
      press: () => {
        state.seqUi.confirm = null;
        state.status = "cancelled";
      },
    },
    null,
    {
      label: "DO IT",
      press: () => {
        state.seqUi.confirm = null;
        c.run();
      },
    },
  ];
}

// ---- ERASE + knob / fader: automation ----

const FADER_PARAM: Record<FaderTarget, AutoParam | null> = {
  padVolume: "volume",
  pan: "pan",
  tune: "semi",
  ampAttack: "ampAttack",
  ampDecay: "ampDecay",
  cutoff: "cutoff",
  kitVolume: null,
};

export function faderParam(state: State): AutoParam | null {
  return FADER_PARAM[state.project.fader];
}

/** Screens whose knobs drive no pad parameter. */
const NO_PAD_KNOBS = new Set<string>(["seq", "stepedit", "timecorrect", "song"]);

/**
 * The automatable parameter a knob moves on the selected pad, found by
 * turning it once (the other way if it is at its end) and putting the whole
 * project and these screens' state back.
 */
export function knobParam(state: State, apply: (dir: number) => void, dir: number): AutoParam | null {
  if (NO_PAD_KNOBS.has(state.mode)) return null;
  const g = globalPad(state, state.cursor);
  const project = state.project;
  if (!project.pads[g]) return null;
  const saved = structuredClone(project);
  const savedJson = JSON.stringify(project);
  const ui = { ...state.seqUi };
  const status = state.status;
  let moved: AutoParam | null = null;
  for (const d of [dir || 1, -(dir || 1)]) {
    const before = structuredClone(project.pads[g]);
    apply(d);
    const now = state.project.pads[g];
    moved = AUTO_PARAMS.find((p) => now[autoField(p) as keyof Pad] !== before[autoField(p) as keyof Pad]) ?? null;
    const changed = state.project !== project || JSON.stringify(project) !== savedJson;
    state.project = project;
    Object.assign(project, structuredClone(saved));
    if (moved || changed) break;
  }
  Object.assign(state.seqUi, ui);
  state.status = status;
  return moved;
}

export function askEraseAutomation(state: State, param: AutoParam | null): void {
  const pad = globalPad(state, state.cursor);
  const seq = curSequence(state);
  if (!param) {
    state.status = "ERASE: that control records no automation";
    return;
  }
  const has = seq.automation.some((a) => a.pad === pad && a.param === param);
  if (!has) {
    state.status = `no ${param} automation on pad ${padName(state, state.cursor)} in SEQ ${state.curSeq + 1}`;
    return;
  }
  const index = state.curSeq;
  ask(state, `ERASE ${param.toUpperCase()} automation on pad ${padName(state, state.cursor)}`, () => {
    pushUndo(state);
    state.project.sequences[index] = eraseAutomation(state.project.sequences[index], pad, param);
    state.status = `${param} automation erased from SEQ ${index + 1}`;
  });
}

// ---- esc ----

/** esc closes the prompt, the BPM window or the export, innermost first. Returns whether it did. */
export function cancelSeqUi(state: State): boolean {
  const ui = state.seqUi;
  if (ui.confirm) {
    ui.confirm = null;
    state.status = "cancelled";
    return true;
  }
  if (ui.bpmWindow) {
    ui.bpmWindow = false;
    ui.bpmFine = false;
    state.status = `BPM ${tempoText(state)}`;
    return true;
  }
  if (ui.exportStage !== "none" && state.mode === "song") {
    ui.exportStage = "none";
    state.status = "export cancelled";
    return true;
  }
  return false;
}

// ---- drawing ----

export interface Chip {
  text: string;
  style: StyleInput;
}

/** Lays chips out left to right, wrapping; returns the rows used. */
export function flowChips(frame: Frame, rect: Rect, y: number, chips: Chip[], maxRows: number): number {
  let x = rect.x;
  let row = 0;
  for (const chip of chips) {
    if (!chip.text) continue;
    if (x > rect.x && x + chip.text.length > rect.x + rect.columns) {
      if (++row >= maxRows) break;
      x = rect.x;
    }
    text(frame, x, y + row, chip.text, chip.style, rect);
    x += chip.text.length + 1;
  }
  return row + 1;
}

/** A centred box over the screen with a few lines (the BPM window, a confirm prompt). */
export function drawPopup(frame: Frame, rect: Rect, title: string, lines: Chip[]): Rect {
  const width = Math.min(rect.columns, Math.max(title.length + 4, ...lines.map((l) => l.text.length + 2)));
  const height = Math.min(rect.rows, lines.length + 2);
  const box: Rect = {
    x: rect.x + Math.floor((rect.columns - width) / 2),
    y: rect.y + Math.floor((rect.rows - height) / 2),
    columns: width,
    rows: height,
  };
  for (let y = 0; y < box.rows; y++) text(frame, box.x, box.y + y, " ".repeat(box.columns), { bg: "#05070b" });
  const inner = drawBox(frame.cells, box, {
    border: "heavy",
    style: frame.styles.style({ fg: C.accent }),
    title: ` ${title} `,
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
  lines.forEach((l, i) => text(frame, inner.x, inner.y + i, l.text, l.style, inner));
  return inner;
}

/** The BPM window or a confirm prompt, when one is open. */
export function drawOverlays(state: State, frame: Frame, rect: Rect): void {
  const ui = state.seqUi;
  if (ui.confirm) {
    drawPopup(frame, rect, "CONFIRM", [
      { text: ui.confirm.title, style: { fg: C.text, bold: true } },
      { text: "B3 Do It · B1 Cancel", style: { fg: C.muted } },
    ]);
    return;
  }
  if (tempoEncoder(state)) {
    const value = tempo(state).toFixed(2);
    const hint = `${state.project.bpmMode === "seq" ? "SEQ" : "GBL"} · ${ui.bpmFine ? "decimal" : "whole"} · ${ui.bpmWindow ? "←→ BPM · ⏎ whole/dec · B1 close" : "TAP TEMPO + ←→ BPM"}`;
    const big = rect.rows >= 7 && rect.columns >= bigWidth(value) + 4;
    const width = Math.min(rect.columns, Math.max(big ? bigWidth(value) + 6 : 0, 30));
    const inner = drawPopup(frame, rect, "BPM", big ? [{ text: " ".repeat(width - 2), style: {} }, { text: "", style: {} }, { text: "", style: {} }, { text: hint, style: { fg: C.muted } }] : [
      { text: value, style: { fg: C.slice, bold: true } },
      { text: hint, style: { fg: C.muted } },
    ]);
    if (big) drawBig(frame, inner.x + inner.columns - bigWidth(value) - 1, inner.y, value, C.slice, inner);
  }
}
