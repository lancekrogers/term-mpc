// Project data model (state.json version 3): types, defaults, validation,
// migration from the version 2 kit/step-grid format, and atomic save/load.
// No engine or UI imports beyond the effect parameter tables, so both sides can share it.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { KNOB_FX } from "./engine/fx/knobfx/specs.ts";
import { defaultParams } from "./engine/fx/params.ts";
import { padFxDefaults } from "./engine/fx/padspecs.ts";

export const PPQ = 960;
export const PADS_PER_BANK = 16;
export const BANKS = 8;
export const PAD_COUNT = PADS_PER_BANK * BANKS;
export const SEQUENCE_COUNT = 128;
/** Song export can join sequences past the 128 bars a sequence can be set to. */
export const MAX_SEQUENCE_BARS = 2048;
export const VOLUME_MIN_DB = -74;
export const VOLUME_MAX_DB = 6;

export type Division = "1/4" | "1/8" | "1/16" | "1/32" | "1/4T" | "1/8T" | "1/16T" | "1/32T";
export const DIVISIONS: Division[] = ["1/4", "1/4T", "1/8", "1/8T", "1/16", "1/16T", "1/32", "1/32T"];

export type FilterType = "off" | "classic" | "lpf2" | "lpf4" | "hpf2" | "hpf4" | "bpf2" | "bpf4";
export const FILTER_TYPES: FilterType[] = ["off", "classic", "lpf2", "lpf4", "hpf2", "hpf4", "bpf2", "bpf4"];
export type ChopType = "threshold" | "regions4" | "regions8" | "regions16" | "manual";
export const CHOP_TYPES: ChopType[] = ["threshold", "regions4", "regions8", "regions16", "manual"];
export type DecayFrom = "start" | "end";
export type FaderTarget = "padVolume" | "pan" | "tune" | "ampAttack" | "ampDecay" | "cutoff" | "kitVolume";
export const FADER_TARGETS: FaderTarget[] = ["padVolume", "pan", "tune", "ampAttack", "ampDecay", "cutoff", "kitVolume"];
export type Takeover = "pickup" | "scaled" | "instant";
export const TAKEOVERS: Takeover[] = ["pickup", "scaled", "instant"];
/** Knob FX effect name; the effect list itself belongs to the effects code. */
export type KnobFxType = string;
export type AutoParam =
  | "volume"
  | "pan"
  | "semi"
  | "fine"
  | "ampAttack"
  | "ampDecay"
  | "fenvAttack"
  | "fenvDecay"
  | "fenvDepth"
  | "velSens"
  | "offset"
  | "cutoff"
  | "reso";
export const AUTO_PARAMS: AutoParam[] = [
  "volume",
  "pan",
  "semi",
  "fine",
  "ampAttack",
  "ampDecay",
  "fenvAttack",
  "fenvDecay",
  "fenvDepth",
  "velSens",
  "offset",
  "cutoff",
  "reso",
];

export interface Chop {
  on: boolean;
  type: ChopType;
  threshold: number;
  /** Slice starts as fractions of the pad's [start, end] window, ascending, first is 0. */
  points: number[];
}

export interface Pad {
  sample: string | null;
  start: number;
  end: number;
  loopPoint: number;
  loop: boolean;
  loopLock: boolean;
  reverse: boolean;
  noteOn: boolean;
  mute: boolean;
  volumeDb: number;
  pan: number;
  ampAttack: number;
  ampDecay: number;
  ampDecayFrom: DecayFrom;
  velSens: number;
  semi: number;
  fine: number;
  warp: "off" | "seq" | number;
  warpMode: "stretch" | "pitch";
  beats: number;
  poly: "mono" | "poly";
  muteGroup: number;
  padLink: number;
  offset: number;
  cutoff: number;
  reso: number;
  filterType: FilterType;
  fenvAttack: number;
  fenvDecay: number;
  fenvDecayFrom: DecayFrom;
  fenvDepth: number;
  chop: Chop;
}

export interface NoteEvent {
  tick: number;
  pad: number;
  vel: number;
  dur: number;
  slice?: number;
}
export interface AutoEvent {
  tick: number;
  pad: number;
  param: AutoParam;
  value: number;
}
export interface Sequence {
  bars: number;
  bpm: number;
  events: NoteEvent[];
  automation: AutoEvent[];
}

export interface Project {
  version: 3;
  name: string;
  pads: Pad[];
  sequences: Sequence[];
  song: number[];
  bpm: number;
  bpmMode: "seq" | "gbl";
  timeSig: [number, number];
  q: Division;
  swing: number;
  rtSwing: number;
  recQuantize: boolean;
  metronome: "off" | "on" | "record";
  metroVolume: number;
  countIn: boolean;
  fullLevel: boolean;
  kitVolumeDb: number;
  mainVolume: number;
  fader: FaderTarget;
  faderOn: boolean;
  sixteenLevels: { on: boolean; type: "velocity" | "filter" | "tune"; pad: number };
  knobFx: { on: boolean; bypass: boolean; type: KnobFxType; params: number[]; pads: boolean[] };
  padFx: { params: number[][]; latch: boolean };
  flexBeat: { mode: "oneshot" | "loop"; quantize: boolean; mix: number };
  compressor: { bypass: boolean; color: boolean; attack: number; release: number; amount: number; inBoost: number };
  record: { source: string; length: "free" | "seq"; thresholdDb: number; monitor: "off" | "auto" | "on"; inputFx: boolean };
  takeover: { fader: Takeover; params: Takeover; knobFx: Takeover };
  library: { id: string; path: string }[];
}

// ---------------------------------------------------------------------------
// Parameter scales shared by the engine and the UI. The guide gives only the
// 0-127 / 0-100% ranges; these curves are this implementation's choice.
// ---------------------------------------------------------------------------

/** Filter cutoff 0..127 -> 20 Hz..20 kHz, exponential. */
export function cutoffHz(value: number): number {
  return 20 * Math.pow(1000, clamp(value, 0, 127) / 127);
}
/** Hz -> cutoff 0..127 (inverse of cutoffHz). */
export function cutoffValue(hz: number): number {
  return clamp((127 * Math.log(Math.max(20, hz) / 20)) / Math.log(1000), 0, 127);
}
/** Envelope stage 0..127 -> seconds: 0 is instant, 127 is 5 s, exponential between. */
export function envSeconds(value: number): number {
  const v = clamp(value, 0, 127);
  return v <= 0 ? 0 : 0.001 * Math.pow(5000, v / 127);
}
/** Resonance 0..127 -> filter Q 0.707..12. */
export function resoQ(value: number): number {
  return 0.707 * Math.pow(12 / 0.707, clamp(value, 0, 127) / 127);
}
/** Offset 0..1 is a fraction of one beat at the current tempo. */
export function offsetSeconds(offset: number, bpm: number): number {
  return (clamp(offset, 0, 1) * 60) / Math.max(1, bpm);
}
/** Gain for a hit: Vel Sens 0 always plays full; 127 follows velocity squared. */
export function velocityGain(vel: number, velSens: number): number {
  const v = clamp(vel, 1, 127) / 127;
  const s = clamp(velSens, 0, 127) / 127;
  return 1 - s * (1 - v * v);
}
export function dbToGain(db: number): number {
  return !Number.isFinite(db) || db <= -200 ? 0 : Math.pow(10, db / 20);
}
export function gainToDb(gain: number): number {
  return gain <= 0 ? -Infinity : 20 * Math.log10(gain);
}
/** Clamps a pad/kit volume to -INF or -74..+6 dB. */
export function clampVolumeDb(db: number): number {
  if (db === -Infinity || db < VOLUME_MIN_DB) return -Infinity;
  return clamp(db, VOLUME_MIN_DB, VOLUME_MAX_DB);
}

export function ticksPerBar(timeSig: [number, number]): number {
  return Math.round((timeSig[0] * PPQ * 4) / timeSig[1]);
}
export function divisionTicks(q: Division): number {
  const base: Record<string, number> = { "1/4": PPQ, "1/8": PPQ / 2, "1/16": PPQ / 4, "1/32": PPQ / 8 };
  const triplet = q.endsWith("T");
  const ticks = base[triplet ? q.slice(0, -1) : q] ?? PPQ / 4;
  return triplet ? Math.round((ticks * 2) / 3) : ticks;
}

/** Hardware pad number (1 = bottom-left) for a top-left-first grid index 0..15. */
export function gridToPad(grid: number): number {
  return (3 - Math.floor(grid / 4)) * 4 + (grid % 4) + 1;
}
export function bankOf(globalPad: number): number {
  return Math.floor(globalPad / PADS_PER_BANK);
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

export function defaultPad(): Pad {
  return {
    sample: null,
    start: 0,
    end: 1,
    loopPoint: 0,
    loop: false,
    loopLock: true,
    reverse: false,
    noteOn: false,
    mute: false,
    volumeDb: 0,
    pan: 0,
    ampAttack: 0,
    ampDecay: 0,
    ampDecayFrom: "end",
    velSens: 127,
    semi: 0,
    fine: 0,
    warp: "off",
    warpMode: "stretch",
    beats: 4,
    poly: "poly",
    muteGroup: 0,
    padLink: 0,
    offset: 0,
    cutoff: 127,
    reso: 0,
    filterType: "off",
    fenvAttack: 0,
    fenvDecay: 0,
    fenvDecayFrom: "end",
    fenvDepth: 0,
    chop: { on: false, type: "threshold", threshold: 50, points: [0] },
  };
}

export function defaultSequence(bpm = 120): Sequence {
  return { bars: 2, bpm, events: [], automation: [] };
}

export const KNOB_FX_PARAMS = 6;
export const PAD_FX_COUNT = 16;

export function newProject(name = "Untitled"): Project {
  return {
    version: 3,
    name,
    pads: Array.from({ length: PAD_COUNT }, defaultPad),
    sequences: Array.from({ length: SEQUENCE_COUNT }, () => defaultSequence()),
    song: [],
    bpm: 120,
    bpmMode: "gbl",
    timeSig: [4, 4],
    q: "1/16",
    swing: 50,
    rtSwing: 50,
    recQuantize: false,
    metronome: "off",
    metroVolume: 0.5,
    countIn: false,
    fullLevel: false,
    kitVolumeDb: 0,
    mainVolume: 1,
    fader: "padVolume",
    faderOn: true,
    sixteenLevels: { on: false, type: "velocity", pad: 0 },
    knobFx: { on: false, bypass: false, type: "Delay", params: knobDefaults("Delay"), pads: new Array(PAD_COUNT).fill(false) },
    padFx: { params: padFxDefaults().slice(0, PAD_FX_COUNT), latch: false },
    flexBeat: { mode: "oneshot", quantize: true, mix: 1 },
    compressor: { bypass: true, color: false, attack: 0.3, release: 0.3, amount: 0, inBoost: 0 },
    record: { source: "", length: "free", thresholdDb: -96, monitor: "auto", inputFx: false },
    takeover: { fader: "pickup", params: "scaled", knobFx: "scaled" },
    library: [],
  };
}

// ---------------------------------------------------------------------------
// Validation: every field is checked and clamped; anything malformed falls
// back to its default instead of throwing.
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback: number, lo: number, hi: number): number =>
  typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
const int = (v: unknown, fallback: number, lo: number, hi: number): number => Math.round(num(v, fallback, lo, hi));
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);
const pick = <T>(v: unknown, options: readonly T[], fallback: T): T => (options.includes(v as T) ? (v as T) : fallback);
const str = (v: unknown, fallback: string): string => (typeof v === "string" ? v : fallback);

/** JSON has no -Infinity; volumes are stored as this string when silent. */
const NEG_INF = "-inf";
function volume(v: unknown, fallback: number): number {
  if (v === NEG_INF || v === null || v === -Infinity) return -Infinity;
  return typeof v === "number" && Number.isFinite(v) ? clampVolumeDb(v) : fallback;
}

function validChop(raw: unknown): Chop {
  const d = defaultPad().chop;
  if (!isObj(raw)) return d;
  const points = Array.isArray(raw.points)
    ? raw.points
        .filter((p): p is number => typeof p === "number" && Number.isFinite(p))
        .map((p) => clamp(p, 0, 1))
        .sort((a, b) => a - b)
        .filter((p, i, all) => i === 0 || p > all[i - 1])
        .slice(0, 16)
    : d.points;
  if (points[0] !== 0) points.unshift(0);
  return {
    on: bool(raw.on, d.on),
    type: pick(raw.type, CHOP_TYPES, d.type),
    threshold: num(raw.threshold, d.threshold, 0, 100),
    points: points.slice(0, 16),
  };
}

export function validPad(raw: unknown): Pad {
  const d = defaultPad();
  if (!isObj(raw)) return d;
  const start = num(raw.start, d.start, 0, 1);
  const end = num(raw.end, d.end, 0, 1);
  const warp =
    raw.warp === "off" || raw.warp === "seq" ? raw.warp : typeof raw.warp === "number" ? int(raw.warp, 100, 50, 200) : d.warp;
  return {
    sample: typeof raw.sample === "string" && raw.sample ? raw.sample : null,
    start: Math.min(start, end),
    end: Math.max(start, end),
    loopPoint: num(raw.loopPoint, d.loopPoint, 0, 1),
    loop: bool(raw.loop, d.loop),
    loopLock: bool(raw.loopLock, d.loopLock),
    reverse: bool(raw.reverse, d.reverse),
    noteOn: bool(raw.noteOn, d.noteOn),
    mute: bool(raw.mute, d.mute),
    volumeDb: volume(raw.volumeDb, d.volumeDb),
    pan: int(raw.pan, d.pan, -50, 50),
    ampAttack: int(raw.ampAttack, d.ampAttack, 0, 127),
    ampDecay: int(raw.ampDecay, d.ampDecay, 0, 127),
    ampDecayFrom: pick(raw.ampDecayFrom, ["start", "end"] as const, d.ampDecayFrom),
    velSens: int(raw.velSens, d.velSens, 0, 127),
    semi: int(raw.semi, d.semi, -24, 24),
    fine: int(raw.fine, d.fine, -90, 90),
    warp,
    warpMode: pick(raw.warpMode, ["stretch", "pitch"] as const, d.warpMode),
    beats: num(raw.beats, d.beats, 0.25, 128),
    poly: pick(raw.poly, ["mono", "poly"] as const, d.poly),
    muteGroup: int(raw.muteGroup, d.muteGroup, 0, 16),
    padLink: int(raw.padLink, d.padLink, 0, 16),
    offset: num(raw.offset, d.offset, 0, 1),
    cutoff: int(raw.cutoff, d.cutoff, 0, 127),
    reso: int(raw.reso, d.reso, 0, 127),
    filterType: pick(raw.filterType, FILTER_TYPES, d.filterType),
    fenvAttack: int(raw.fenvAttack, d.fenvAttack, 0, 127),
    fenvDecay: int(raw.fenvDecay, d.fenvDecay, 0, 127),
    fenvDecayFrom: pick(raw.fenvDecayFrom, ["start", "end"] as const, d.fenvDecayFrom),
    fenvDepth: int(raw.fenvDepth, d.fenvDepth, 0, 127),
    chop: validChop(raw.chop),
  };
}

function validNote(raw: unknown, maxTick: number): NoteEvent | null {
  if (!isObj(raw)) return null;
  if (typeof raw.tick !== "number" || typeof raw.pad !== "number" || raw.tick > maxTick) return null;
  const tick = int(raw.tick, 0, 0, maxTick);
  const ev: NoteEvent = {
    tick,
    pad: int(raw.pad, 0, 0, PAD_COUNT - 1),
    vel: int(raw.vel, 100, 1, 127),
    dur: int(raw.dur, PPQ / 4, 1, maxTick),
  };
  if (typeof raw.slice === "number") ev.slice = int(raw.slice, 0, 0, 15);
  return ev;
}

function validAuto(raw: unknown, maxTick: number): AutoEvent | null {
  if (!isObj(raw) || !AUTO_PARAMS.includes(raw.param as AutoParam)) return null;
  if (typeof raw.tick !== "number" || typeof raw.pad !== "number" || typeof raw.value !== "number") return null;
  if (!Number.isFinite(raw.value)) return null;
  return { tick: int(raw.tick, 0, 0, maxTick), pad: int(raw.pad, 0, 0, PAD_COUNT - 1), param: raw.param as AutoParam, value: raw.value };
}

const byTick = (a: { tick: number }, b: { tick: number }) => a.tick - b.tick;

export function validSequence(raw: unknown, timeSig: [number, number]): Sequence {
  const d = defaultSequence();
  if (!isObj(raw)) return d;
  const bars = int(raw.bars, d.bars, 1, MAX_SEQUENCE_BARS);
  // A shortened sequence keeps its later events (they do not play); anything past 128 bars has no place.
  const maxTick = Math.max(bars, 128) * ticksPerBar(timeSig) - 1;
  const events = Array.isArray(raw.events)
    ? raw.events.map((e) => validNote(e, maxTick)).filter((e): e is NoteEvent => e !== null).sort(byTick)
    : [];
  const automation = Array.isArray(raw.automation)
    ? raw.automation.map((e) => validAuto(e, maxTick)).filter((e): e is AutoEvent => e !== null).sort(byTick)
    : [];
  return { bars, bpm: num(raw.bpm, d.bpm, 30, 300), events, automation };
}

function fill<T>(raw: unknown, length: number, make: (v: unknown, i: number) => T): T[] {
  const list = Array.isArray(raw) ? raw : [];
  return Array.from({ length }, (_, i) => make(list[i], i));
}

/** Normalised defaults of a Knob FX effect (0.5 each for an unknown name). */
export function knobDefaults(type: KnobFxType): number[] {
  const spec = KNOB_FX.find((s) => s.name === type);
  return spec ? defaultParams(spec, KNOB_FX_PARAMS) : new Array(KNOB_FX_PARAMS).fill(0.5);
}

export function validProject(raw: unknown): Project {
  const d = newProject();
  if (!isObj(raw)) return d;
  const ts = Array.isArray(raw.timeSig) ? raw.timeSig : [];
  const den = pick(ts[1], [2, 4, 8, 16], 4);
  const timeSig: [number, number] = [int(ts[0], 4, 1, 16), den];
  const library = Array.isArray(raw.library)
    ? raw.library.filter(
        (e): e is { id: string; path: string } => isObj(e) && typeof e.id === "string" && !!e.id && typeof e.path === "string",
      )
    : [];
  const ids = new Set(library.map((e) => e.id));
  const pads = fill(raw.pads, PAD_COUNT, validPad);
  for (const pad of pads) if (pad.sample && !ids.has(pad.sample)) pad.sample = null;
  const six = isObj(raw.sixteenLevels) ? raw.sixteenLevels : {};
  const kfx = isObj(raw.knobFx) ? raw.knobFx : {};
  const pfx = isObj(raw.padFx) ? raw.padFx : {};
  const flex = isObj(raw.flexBeat) ? raw.flexBeat : {};
  const comp = isObj(raw.compressor) ? raw.compressor : {};
  const kfxDefaults = knobDefaults(str(kfx.type, d.knobFx.type) || d.knobFx.type);
  const rec = isObj(raw.record) ? raw.record : {};
  const take = isObj(raw.takeover) ? raw.takeover : {};
  return {
    version: 3,
    name: str(raw.name, d.name).slice(0, 64) || d.name,
    pads,
    sequences: fill(raw.sequences, SEQUENCE_COUNT, (s) => validSequence(s, timeSig)),
    song: Array.isArray(raw.song)
      ? raw.song.filter((s): s is number => Number.isInteger(s) && (s as number) >= 0 && (s as number) < SEQUENCE_COUNT)
      : [],
    bpm: num(raw.bpm, d.bpm, 30, 300),
    bpmMode: pick(raw.bpmMode, ["seq", "gbl"] as const, d.bpmMode),
    timeSig,
    q: pick(raw.q, DIVISIONS, d.q),
    swing: num(raw.swing, d.swing, 50, 75),
    rtSwing: num(raw.rtSwing, d.rtSwing, 50, 75),
    recQuantize: bool(raw.recQuantize, d.recQuantize),
    metronome: pick(raw.metronome, ["off", "on", "record"] as const, d.metronome),
    metroVolume: num(raw.metroVolume, d.metroVolume, 0, 1),
    countIn: bool(raw.countIn, d.countIn),
    fullLevel: bool(raw.fullLevel, d.fullLevel),
    kitVolumeDb: volume(raw.kitVolumeDb, d.kitVolumeDb),
    mainVolume: num(raw.mainVolume, d.mainVolume, 0, 1),
    fader: pick(raw.fader, FADER_TARGETS, d.fader),
    faderOn: bool(raw.faderOn, d.faderOn),
    sixteenLevels: {
      on: bool(six.on, d.sixteenLevels.on),
      type: pick(six.type, ["velocity", "filter", "tune"] as const, d.sixteenLevels.type),
      pad: int(six.pad, 0, 0, PAD_COUNT - 1),
    },
    knobFx: {
      on: bool(kfx.on, d.knobFx.on),
      bypass: bool(kfx.bypass, d.knobFx.bypass),
      type: str(kfx.type, d.knobFx.type) || d.knobFx.type,
      params: fill(kfx.params, KNOB_FX_PARAMS, (v, i) => num(v, kfxDefaults[i] ?? 0.5, 0, 1)),
      pads: fill(kfx.pads, PAD_COUNT, (v) => bool(v, false)),
    },
    padFx: {
      params: fill(pfx.params, PAD_FX_COUNT, (row, p) => fill(row, 3, (v, i) => num(v, d.padFx.params[p][i], 0, 1))),
      latch: bool(pfx.latch, d.padFx.latch),
    },
    flexBeat: {
      mode: pick(flex.mode, ["oneshot", "loop"] as const, d.flexBeat.mode),
      quantize: bool(flex.quantize, d.flexBeat.quantize),
      mix: num(flex.mix, d.flexBeat.mix, 0, 1),
    },
    compressor: {
      bypass: bool(comp.bypass, d.compressor.bypass),
      color: bool(comp.color, d.compressor.color),
      attack: num(comp.attack, d.compressor.attack, 0, 1),
      release: num(comp.release, d.compressor.release, 0, 1),
      amount: num(comp.amount, d.compressor.amount, 0, 1),
      inBoost: num(comp.inBoost, d.compressor.inBoost, 0, 1),
    },
    record: {
      source: str(rec.source, d.record.source),
      length: pick(rec.length, ["free", "seq"] as const, d.record.length),
      thresholdDb: num(rec.thresholdDb, d.record.thresholdDb, -96, 0),
      monitor: pick(rec.monitor, ["off", "auto", "on"] as const, d.record.monitor),
      inputFx: bool(rec.inputFx, d.record.inputFx),
    },
    takeover: {
      fader: pick(take.fader, TAKEOVERS, d.takeover.fader),
      params: pick(take.params, TAKEOVERS, d.takeover.params),
      knobFx: pick(take.knobFx, TAKEOVERS, d.takeover.knobFx),
    },
    library,
  };
}

// ---------------------------------------------------------------------------
// Version 2 migration
// ---------------------------------------------------------------------------

const V2_PADS = 16;
const V2_SEQS = 8;
const V2_STEP_TICKS = PPQ / 4;

/** A library id from a file path: its base name, made unique. */
export function libraryId(path: string, taken: Set<string>): string {
  const base = (path.split("/").pop() ?? "sample").replace(/\.[^.]+$/, "") || "sample";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

const row = (kit: Raw, key: string): unknown[] => (Array.isArray(kit[key]) ? (kit[key] as unknown[]) : []);

/**
 * Maps a version 2 state.json (or the older version 1) onto a version 3
 * project. Version 2 numbered pads from the top-left; they are flipped to the
 * hardware order (pad 1 bottom-left) and placed in bank A.
 */
export function migrateV2(raw: unknown): Project {
  const p = newProject();
  if (!isObj(raw)) return p;
  const taken = new Set<string>();
  const libraryPaths = Array.isArray(raw.library) ? raw.library : [];
  const ids = libraryPaths.map((path) => (typeof path === "string" ? libraryId(path, taken) : null));
  libraryPaths.forEach((path, i) => {
    const id = ids[i];
    if (id && typeof path === "string") p.library.push({ id, path });
  });

  let kit: Raw = isObj(raw.kit) ? raw.kit : {};
  if (raw.version === 1 && Array.isArray(raw.pads)) {
    kit = {
      pads: Array.isArray(raw.pads[0]) ? raw.pads[0] : [],
      mute: Array.isArray(raw.mute) && Array.isArray(raw.mute[0]) ? raw.mute[0] : [],
      level: Array.isArray(raw.vel) && Array.isArray(raw.vel[0]) ? raw.vel[0] : [],
    };
  }
  const n = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  for (let g = 0; g < V2_PADS; g++) {
    const pad = p.pads[gridToPad(g) - 1];
    const sampleIndex = row(kit, "pads")[g];
    if (typeof sampleIndex === "number" && ids.length > 0) {
      const id = ids[((Math.round(sampleIndex) % ids.length) + ids.length) % ids.length];
      if (id) pad.sample = id;
    }
    const start = clamp(n(row(kit, "start")[g], 0), 0, 1);
    const end = clamp(n(row(kit, "end")[g], 1), 0, 1);
    pad.start = Math.min(start, end);
    pad.end = Math.max(start, end);
    // v2 tune 0..1 mapped to a 0.5x..2x rate (one octave each way).
    pad.semi = Math.round(clamp((n(row(kit, "tune")[g], 0.5) - 0.5) * 24, -24, 24));
    const filter = clamp(n(row(kit, "filter")[g], 1), 0, 1);
    if (filter < 0.995) {
      // v2 low-pass: 0..1 -> 200 Hz * 2^(6.64 * f).
      pad.filterType = "lpf2";
      pad.cutoff = Math.round(cutoffValue(200 * Math.pow(2, filter * 6.6439)));
    }
    pad.volumeDb = clampVolumeDb(Math.round(gainToDb(clamp(n(row(kit, "level")[g], 1), 0, 4)) * 10) / 10);
    pad.mute = row(kit, "mute")[g] === true;
    pad.reverse = row(kit, "reverse")[g] === true;
    pad.noteOn = row(kit, "noteOn")[g] === true;
  }

  p.bpm = clamp(n(raw.bpm, 120), 30, 300);
  // v2 swing stretched even steps by (1 + s): as a swing percentage, 50 + 50s.
  p.rtSwing = clamp(50 + n(raw.swing, 0) * 50, 50, 75);
  p.metronome = raw.metronome === true ? "on" : "off";
  if (raw.recLength === "seq") p.record.length = "seq";
  if (typeof raw.inputName === "string") p.record.source = raw.inputName;

  const patternLen = n(raw.patternLen, 16);
  const bars = Math.max(1, Math.ceil(patternLen / 16));
  const grids = Array.isArray(raw.patterns) ? raw.patterns : Array.isArray(raw.seq) ? raw.seq : [];
  for (let s = 0; s < V2_SEQS; s++) {
    const seq = p.sequences[s];
    seq.bars = bars;
    seq.bpm = p.bpm;
    const grid = grids[s];
    if (!Array.isArray(grid)) continue;
    for (let g = 0; g < Math.min(V2_PADS, grid.length); g++) {
      const steps = grid[g];
      if (!Array.isArray(steps)) continue;
      for (let i = 0; i < Math.min(steps.length, bars * 16); i++) {
        if (steps[i] === true) {
          seq.events.push({ tick: i * V2_STEP_TICKS, pad: gridToPad(g) - 1, vel: 100, dur: V2_STEP_TICKS });
        }
      }
    }
    seq.events.sort(byTick);
  }
  for (let s = V2_SEQS; s < SEQUENCE_COUNT; s++) p.sequences[s].bpm = p.bpm;
  if (Array.isArray(raw.chain)) {
    p.song = raw.chain.filter((s): s is number => Number.isInteger(s) && (s as number) >= 0 && (s as number) < V2_SEQS);
  }
  return p;
}

/** Parses any supported state.json shape into a version 3 project. */
export function parseProject(raw: unknown): { project: Project; migrated: boolean } {
  if (isObj(raw) && raw.version === 3) return { project: validProject(raw), migrated: false };
  return { project: validProject(migrateV2(raw)), migrated: true };
}

// ---------------------------------------------------------------------------
// Save / load
// ---------------------------------------------------------------------------

export interface LoadedProject {
  project: Project;
  /** Non-project keys stored beside it (app settings). */
  extra: Raw;
  /** False when the file was missing or unreadable (a new project was made). */
  loaded: boolean;
  migrated: boolean;
}

export function readProject(path: string): LoadedProject {
  if (!existsSync(path)) return { project: newProject(), extra: {}, loaded: false, migrated: false };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { project: newProject(), extra: {}, loaded: false, migrated: false };
  }
  const { project, migrated } = parseProject(raw);
  let extra: Raw = {};
  if (isObj(raw) && isObj(raw.app)) extra = raw.app;
  else if (migrated && isObj(raw)) {
    // Version 2 kept the app's own settings at the top level.
    for (const key of ["introSeen", "inputIndex", "inputName"]) if (key in raw) extra[key] = raw[key];
  }
  return { project, extra, loaded: true, migrated };
}

export function loadProject(path: string): Project {
  return readProject(path).project;
}

/** Writes the project atomically: a temp file beside it, then rename. */
export function saveProject(path: string, project: Project, extra?: Raw): void {
  const json = JSON.stringify(extra ? { ...project, app: extra } : project, (_key, value) =>
    value === -Infinity ? NEG_INF : value,
  );
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, json);
  renameSync(tmp, path);
}

export function cloneProject(project: Project): Project {
  return structuredClone(project);
}

// Sequence edits, song edits and undo history live beside this file.
export * from "./seqedit.ts";
