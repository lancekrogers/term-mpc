import { createSpring, type Rect, type Spring } from "tui";
import { cutoffHz, libraryId, newProject, PADS_PER_BANK, History, ticksPerBar, type Division, type NoteEvent, type Pad, type Project } from "../model.ts";
import { type AudioDevice, type Recording } from "../sampler.ts";
import { type Sample } from "../wav.ts";
import { join, relative } from "node:path";
import { PROJECT_ROOT, SAMPLE_DIR, SAMPLE_FILES, link } from "./ctx.ts";
import { newMods, type ModHost } from "./modifiers.ts";
import { newFxUi, type FxUi } from "./fxstate.ts";

export const ROWS = 4;
export const COLS = 4;
export const PADS = ROWS * COLS;
/** Sequences shown on the interim SONG screen's grid at a time. */
export const SEQS = 8;
/** A second STOP within this long stops all audio. */
export const DOUBLE_STOP_MS = 400;
export const STEP_TICKS = 240;
export const REGION_COUNTS = [4, 8, 16];
export const BANK_NAMES = "ABCDEFGH";
export const KEY_VELOCITY = 100;

export type ScreenId =
  | "sample"
  | "chop"
  | "record"
  | "seq"
  | "song"
  | "padfx"
  | "flexbeat"
  | "knobfx"
  | "fxselect"
  | "compressor"
  | "timecorrect"
  | "stepedit"
  | "fader"
  | "midiconfig"
  | "project";

export const SAMPLE_COLORS: Record<string, number> = {
  "kick.wav": 9,
  "snare.wav": 11,
  "hihat.wav": 14,
  "clap.wav": 13,
  "tick.wav": 10,
};
export const PALETTE = [9, 11, 14, 13, 10, 12, 6, 5];

export const C = {
  bg: "default",
  panel: 0,
  line: 8,
  text: 7,
  muted: 8,
  faint: 8,
  accent: 11,
  play: 10,
  rec: 9,
  slice: 14,
  selected: 15,
} as const;
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const clampI = (v: number, hi: number) => Math.min(hi, Math.max(0, v));

/** A clickable control drawn this frame; ids are binding-table ids. */
export interface Control {
  id: string;
  rect: Rect;
}

export interface BrowseEntry {
  path: string;
  label: string;
  where: string;
}

export interface State extends ModHost {
  mode: ScreenId;
  /** Selected pad in the current bank, 0 = pad 1 (bottom-left). In CHOP mode also the selected slice. */
  cursor: number;
  /** Current pad bank, 0..7 = A..H. */
  bank: number;
  project: Project;
  curSeq: number;
  stepCursor: number;
  // transport
  taps: number[];
  playing: boolean;
  playChain: boolean;
  /** Armed, counting in or recording. */
  seqRecord: boolean;
  /** 16th step under the playhead, -1 when stopped. */
  step: number;
  /** Engine frame of the last status mirrored into this state. */
  statusFrame: number;
  lastStop: number;
  noteRepeat: boolean;
  nrDivision: Division;
  /** Which three straight divisions B1-B3 offer: 0 = 1/4..1/16, 1 = 1/8..1/32. */
  nrWindow: number;
  // chop
  chopSource: number;
  chopType: "regions" | "threshold";
  regions: number;
  threshold: number;
  /** Slice boundaries as fractions of the [start,end] window. */
  slices: number[];
  // record mode
  sampling: Recording | null;
  samplingStart: number;
  samplingTimer: ReturnType<typeof setTimeout> | null;
  recPad: number;
  inputIndex: number | null;
  inputName: string;
  devices: AudioDevice[];
  picking: boolean;
  pickMode: "record" | "choose";
  deviceCursor: number;
  loadingDevices: boolean;
  // song
  seqSel: number;
  songCursor: number;
  songPos: number;
  /** B1 on the SONG screen: B2 exports audio, B3 a sequence, B1 cancels. */
  songExport: boolean;
  // ui
  knobPage: number;
  /** Last knob turned (highlighted). */
  knobSel: number;
  help: boolean;
  helpPage: number;
  status: string;
  history: History;
  flash: Spring[];
  /** Controls drawn this frame (chassis or compact), for the mouse. */
  hits: Control[];
  /** SHIFT+ERASE: the copy source and the pads tapped as destinations. */
  copy: { kind: "pad" | "seq"; from: number; to: number[] } | null;
  /** Control id being dragged with the mouse. */
  dragId: string | null;
  /** Pad pressure from a vertical drag (0..1), for the effects screens. */
  pressure: { pad: number; value: number };
  /** Velocity of the last pad hit. */
  lastVel: number;
  /** The last control dispatched, for the smoke test and the status line. */
  lastControl: { id: string; action: string; shifted: boolean } | null;
  /** Output peaks from the engine (0..1), and the input peak while sampling. */
  meters: { l: number; r: number; input: number };
  /** True while an input self-test is running. */
  testing: boolean;
  /** Pads held down by a key or the mouse (global index -> key), released on let-go. */
  held: Map<number, string>;
  /** Pads whose events a held ERASE is wiping while they are held. */
  erasing: Set<number>;
  // onboarding + diagnostics
  intro: boolean;
  introSeen: boolean;
  audioError: string | null;
  // sample browser
  browsing: boolean;
  browseFiles: BrowseEntry[];
  browseCursor: number;
  // effects screens and MIDI Config
  fx: FxUi;
}

/** The built-in kit for a first run: the four drums across bank A. */
export function defaultProject(): Project {
  const p = newProject("Untitled");
  const taken = new Set<string>();
  for (const file of SAMPLE_FILES) p.library.push({ id: libraryId(file, taken), path: relative(PROJECT_ROOT, join(SAMPLE_DIR, file)) });
  for (let i = 0; i < PADS_PER_BANK; i++) p.pads[i].sample = p.library[i % p.library.length]?.id ?? null;
  return p;
}

export function makeState(clock: () => number = () => performance.now()): State {
  return {
    mode: "sample",
    cursor: 0,
    bank: 0,
    project: defaultProject(),
    curSeq: 0,
    stepCursor: 0,
    taps: [],
    playing: false,
    playChain: false,
    seqRecord: false,
    step: -1,
    statusFrame: -1,
    lastStop: 0,
    noteRepeat: false,
    nrDivision: "1/16",
    nrWindow: 1,
    chopSource: 0,
    chopType: "regions",
    regions: 8,
    threshold: 0.4,
    slices: [0, 1],
    sampling: null,
    samplingStart: 0,
    samplingTimer: null,
    recPad: 0,
    inputIndex: envInputIndex(),
    inputName: "",
    devices: [],
    picking: false,
    pickMode: "choose",
    deviceCursor: 0,
    loadingDevices: false,
    seqSel: 0,
    songCursor: 0,
    songPos: 0,
    songExport: false,
    knobPage: 0,
    knobSel: 0,
    help: false,
    helpPage: 0,
    status: "space play · tab SHIFT · ? help",
    history: new History(),
    flash: Array.from({ length: PADS }, () => createSpring(0, { stiffness: 320, damping: 26 })),
    hits: [],
    copy: null,
    dragId: null,
    pressure: { pad: -1, value: 0 },
    lastVel: 0,
    lastControl: null,
    meters: { l: 0, r: 0, input: 0 },
    testing: false,
    held: new Map(),
    erasing: new Set(),
    intro: false,
    introSeen: false,
    audioError: null,
    browsing: false,
    browseFiles: [],
    browseCursor: 0,
    fx: newFxUi(),
    mods: newMods(),
    releases: false,
    clock,
  };
}

export function envInputIndex(): number | null {
  const spec = process.env.TERM_MPC_INPUT;
  if (!spec) return null;
  const match = /^:?(\d+)$/.exec(spec.trim());
  return match ? Number(match[1]) : null;
}
/** Global pad index (0..127) of a pad in the current bank. */
export function globalPad(state: State, local: number): number {
  return state.bank * PADS_PER_BANK + local;
}
export function padAt(state: State, local: number): Pad {
  return state.project.pads[globalPad(state, local)];
}
/** "A1".."H16": bank letter and hardware pad number. */
export function padName(state: State, local: number): string {
  return `${BANK_NAMES[state.bank]}${local + 1}`;
}
export function sixteenOn(state: State): boolean {
  return state.project.sixteenLevels.on;
}

export function sampleOf(state: State, local: number): Sample | undefined {
  // In 16 Levels every pad shows (and plays) the one source sample.
  const six = state.project.sixteenLevels;
  const pad = six.on ? state.project.pads[six.pad] : padAt(state, local);
  return link.sample(state.project, pad?.sample ?? null);
}

export function colorOf(sample: Sample | undefined): number {
  if (!sample) return 8;
  if (SAMPLE_COLORS[sample.name]) return SAMPLE_COLORS[sample.name];
  let h = 0;
  for (let i = 0; i < sample.name.length; i++) h = (h * 31 + sample.name.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

export function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}
export function dbText(db: number): string {
  return db === -Infinity ? "-INF" : `${db > 0 ? "+" : ""}${db.toFixed(1)}dB`;
}
/** 0..1 slider position for -INF, -74..+6 dB. */
export function dbMeter(db: number): number {
  return db === -Infinity ? 0 : clamp((db + 74) / 80, 0, 1);
}
export function dbFromMeter(v: number): number {
  return v <= 0.005 ? -Infinity : Math.round((-74 + v * 80) * 10) / 10;
}
export function stepDb(db: number, dir: number): number {
  if (db === -Infinity) return dir > 0 ? -74 : -Infinity;
  const next = db + dir;
  return next < -74 ? -Infinity : Math.min(6, next);
}
export function semiText(pad: Pad): string {
  return `${pad.semi > 0 ? "+" : ""}${pad.semi}st`;
}
export function cutoffText(pad: Pad): string {
  return pad.filterType === "off" ? "open" : `${Math.round(cutoffHz(pad.cutoff))}`;
}
// ---------------------------------------------------------------------------
// Sequences: the engine's sequencer plays and records 960 PPQ events; these
// screens show them on a 16th-note grid.
// ---------------------------------------------------------------------------

export function curSequence(state: State) {
  return state.project.sequences[state.curSeq];
}
/** Steps (16ths) in the current sequence. */
export function patternLen(state: State): number {
  return Math.max(1, Math.floor((curSequence(state).bars * ticksPerBar(state.project.timeSig)) / STEP_TICKS));
}
export function stepOn(state: State, seq: number, pad: number, step: number): boolean {
  const lo = step * STEP_TICKS;
  return state.project.sequences[seq].events.some((e) => e.pad === pad && e.tick >= lo && e.tick < lo + STEP_TICKS);
}
export function addEvent(state: State, pad: number, step: number, vel: number): void {
  const seq = curSequence(state);
  const tick = step * STEP_TICKS;
  if (seq.events.some((e) => e.pad === pad && e.tick === tick)) return;
  const ev: NoteEvent = { tick, pad, vel, dur: STEP_TICKS };
  const at = seq.events.findIndex((e) => e.tick > tick);
  seq.events.splice(at < 0 ? seq.events.length : at, 0, ev);
}
export function removeEvents(state: State, pad: number, step: number): void {
  const seq = curSequence(state);
  const lo = step * STEP_TICKS;
  seq.events = seq.events.filter((e) => !(e.pad === pad && e.tick >= lo && e.tick < lo + STEP_TICKS));
}
export function padUsed(state: State, pad: number): boolean {
  const end = patternLen(state) * STEP_TICKS;
  return curSequence(state).events.some((e) => e.pad === pad && e.tick < end);
}
export function seqHasNotes(state: State, seq: number): boolean {
  return state.project.sequences[seq].events.length > 0;
}
