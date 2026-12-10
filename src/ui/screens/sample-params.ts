// Sample Mode parameters as metadata (label, range, formatter), and the
// pages B1-B3 cycle through. Knob definitions, the encoder and -/+ are all
// built from this one table.
import { FILTER_TYPES, type Pad } from "../../model.ts";
import { zoomRange } from "../../sampleedit.ts";
import { link } from "../ctx.ts";
import { type State, clamp, dbFromMeter, dbMeter, stepDb } from "../state.ts";
import { editPad, sui, type ZoomAt } from "./sample-state.ts";
import type { KnobDef } from "./types.ts";

export interface Param {
  label: (s: State, p: Pad) => string;
  display: (s: State, p: Pad) => string;
  /** 0..1 position. */
  meter: (s: State, p: Pad) => number;
  step: (s: State, p: Pad, dir: number) => void;
  /** From a 0..1 drag; missing for stepped choices. */
  set?: (s: State, p: Pad, v: number) => void;
  /** Unavailable now (shown as --, turning does nothing). */
  off?: (s: State, p: Pad) => boolean;
}

type Get = (s: State, p: Pad) => number;
type Put = (s: State, p: Pad, v: number) => void;

const fixed = (label: string) => () => label;

/** A number between min and max in steps. */
export function num(o: { label: string | ((s: State, p: Pad) => string); min: number; max: number; step: number; get: Get; put: Put; fmt?: (v: number) => string; off?: Param["off"] }): Param {
  const fmt = o.fmt ?? ((v: number) => String(v));
  const snap = (v: number) => clamp(Math.round(v / o.step) * o.step, o.min, o.max);
  return {
    label: typeof o.label === "string" ? fixed(o.label) : o.label,
    display: (s, p) => fmt(o.get(s, p)),
    meter: (s, p) => (o.get(s, p) - o.min) / (o.max - o.min),
    step: (s, p, dir) => o.put(s, p, snap(o.get(s, p) + dir * o.step)),
    set: (s, p, v) => o.put(s, p, snap(o.min + clamp(v, 0, 1) * (o.max - o.min))),
    off: o.off,
  };
}

/** One of a list of values. */
export function list<T>(o: { label: string | ((s: State, p: Pad) => string); values: readonly T[]; get: (s: State, p: Pad) => T; put: (s: State, p: Pad, v: T) => void; fmt?: (v: T) => string; off?: Param["off"] }): Param {
  const fmt = o.fmt ?? ((v: T) => String(v).toUpperCase());
  const at = (s: State, p: Pad) => Math.max(0, o.values.indexOf(o.get(s, p)));
  const last = o.values.length - 1;
  return {
    label: typeof o.label === "string" ? fixed(o.label) : o.label,
    display: (s, p) => fmt(o.get(s, p)),
    meter: (s, p) => (last > 0 ? at(s, p) / last : 0),
    step: (s, p, dir) => o.put(s, p, o.values[clamp(at(s, p) + Math.sign(dir), 0, last)]),
    off: o.off,
  };
}

// ---- formatters ----

export const pct2 = (v: number) => `${(v * 100).toFixed(2)}%`;
export const dbFmt = (db: number) => (db === -Infinity ? "-INF" : `${db > 0 ? "+" : ""}${db.toFixed(2)}dB`);
export const panFmt = (v: number) => (v === 0 ? "C" : v < 0 ? `${-v}L` : `${v}R`);
const offOr = (v: number) => (v === 0 ? "OFF" : String(v));
const signed = (v: number) => `${v > 0 ? "+" : ""}${v}`;

// ---- trim points and zoom ----

/** Frames of the pad's sample (decoded audio, else the display copy), 0 when none. */
export function framesOf(state: State, p: Pad): number {
  if (!p.sample) return 0;
  const audio = link.buffers.get(p.sample);
  if (audio) return audio.frames;
  const s = link.sample(state.project, p.sample);
  return s ? Math.round(s.duration * 44100) : 0;
}

/** The 0..1 point the zoom is centred on. */
export function zoomPoint(state: State, p: Pad, at: ZoomAt): number {
  switch (at) {
    case "end":
      return p.end;
    case "loop":
      return p.loopLock ? p.start : p.loopPoint;
    case "sliceStart":
    case "sliceEnd": {
      const pts = p.chop.points;
      const i = clamp(state.cursor, 0, pts.length - 1);
      const f = at === "sliceStart" ? (pts[i] ?? 0) : (pts[i + 1] ?? 1);
      return p.start + f * (p.end - p.start);
    }
    default:
      return p.start;
  }
}

/** The visible part of the sample, as 0..1 fractions, at the current zoom. */
export function viewRange(state: State, p: Pad, point: number): [number, number] {
  const frames = framesOf(state, p);
  if (frames <= 0) return [0, 1];
  const [a, b] = zoomRange(frames, point * frames, sui(state).zoom);
  return [a / frames, b / frames];
}

/** One step of a trim point: a hundredth of what is on screen, at least one frame. */
function trimStep(state: State, p: Pad): number {
  const [a, b] = viewRange(state, p, 0.5);
  const frames = Math.max(1, framesOf(state, p));
  return Math.max(1 / frames, (b - a) / 100);
}

function point(label: string, get: Get, put: Put, at: ZoomAt): Param {
  const go = (s: State, p: Pad, v: number) => {
    sui(s).zoomAt = at;
    put(s, p, clamp(v, 0, 1));
    if (p.loopLock) p.loopPoint = p.start;
  };
  return {
    label: fixed(label),
    display: (s, p) => pct2(get(s, p)),
    meter: (s, p) => get(s, p),
    step: (s, p, dir) => go(s, p, get(s, p) + dir * trimStep(s, p)),
    set: (s, p, v) => go(s, p, v),
  };
}

export function zoomParam(label: string, at: ZoomAt): Param {
  return num({
    label,
    min: 0,
    max: 100,
    step: 2,
    get: (s) => sui(s).zoom,
    put: (s, _p, v) => {
      const ui = sui(s);
      ui.zoom = v;
      ui.zoomAt = at;
    },
    fmt: (v) => `${v}%`,
  });
}

const GAP = 0.001;
const noteOnLabel = (decay: string) => (_s: State, p: Pad) => (p.noteOn ? "RELEASE" : decay);
const pitchWarp = (_s: State, p: Pad) => p.warpMode === "pitch" && p.warp !== "off";
const env = (label: string | ((s: State, p: Pad) => string), field: "ampAttack" | "ampDecay" | "velSens" | "fenvAttack" | "fenvDecay" | "fenvDepth" | "cutoff" | "reso") =>
  num({ label, min: 0, max: 127, step: 1, get: (_s, p) => p[field], put: (_s, p, v) => (p[field] = v) });
const WARPS: ("off" | "seq" | number)[] = ["off", ...Array.from({ length: 151 }, (_, i) => 50 + i), "seq"];
const BEATS = [0.25, 0.5, ...Array.from({ length: 128 }, (_, i) => i + 1)];
const GROUPS = Array.from({ length: 17 }, (_, i) => i);
const FILTER_NAMES: Record<string, string> = { off: "OFF", classic: "CLASSIC" };

export const PARAMS = {
  start: point("START", (_s, p) => p.start, (_s, p, v) => (p.start = Math.min(v, p.end - GAP)), "start"),
  end: point("END", (_s, p) => p.end, (_s, p, v) => (p.end = Math.max(v, p.start + GAP)), "end"),
  loop: point(
    "LOOP",
    (_s, p) => (p.loopLock ? p.start : p.loopPoint),
    (_s, p, v) => {
      if (p.loopLock) p.start = Math.min(v, p.end - GAP);
      else p.loopPoint = Math.min(v, p.end - GAP);
    },
    "loop",
  ),
  zoomStart: zoomParam("ZOOM:START", "start"),
  zoomEnd: zoomParam("ZOOM:END", "end"),
  zoomLoop: zoomParam("ZOOM:LOOP", "loop"),
  volume: {
    label: fixed("VOLUME"),
    display: (_s, p) => dbFmt(p.volumeDb),
    meter: (_s, p) => dbMeter(p.volumeDb),
    step: (_s, p, dir) => (p.volumeDb = stepDb(p.volumeDb, dir)),
    set: (_s, p, v) => (p.volumeDb = dbFromMeter(v)),
  } satisfies Param,
  kitVolume: {
    label: fixed("KIT VOLUME"),
    display: (s) => dbFmt(s.project.kitVolumeDb),
    meter: (s) => dbMeter(s.project.kitVolumeDb),
    step: (s, _p, dir) => (s.project.kitVolumeDb = stepDb(s.project.kitVolumeDb, dir)),
    set: (s, _p, v) => (s.project.kitVolumeDb = dbFromMeter(v)),
  } satisfies Param,
  pan: num({ label: "PAN", min: -50, max: 50, step: 1, get: (_s, p) => p.pan, put: (_s, p, v) => (p.pan = v), fmt: panFmt }),
  ampAttack: env("ATTACK", "ampAttack"),
  ampDecay: env(noteOnLabel("DECAY"), "ampDecay"),
  ampDecayFrom: list({ label: "DECAY FROM", values: ["start", "end"] as const, get: (_s, p) => p.ampDecayFrom, put: (_s, p, v) => (p.ampDecayFrom = v) }),
  velSens: env("VEL SENS", "velSens"),
  semi: num({ label: "SEMI TUNE", min: -24, max: 24, step: 1, get: (_s, p) => p.semi, put: (_s, p, v) => (p.semi = v), fmt: signed, off: pitchWarp }),
  fine: num({ label: "FINE TUNE", min: -90, max: 90, step: 1, get: (_s, p) => p.fine, put: (_s, p, v) => (p.fine = v), fmt: signed, off: pitchWarp }),
  warp: list({ label: "WARP", values: WARPS, get: (_s, p) => p.warp, put: (_s, p, v) => (p.warp = v), fmt: (v) => (typeof v === "number" ? `${v}%` : v.toUpperCase()) }),
  beats: list({ label: "# BEATS", values: BEATS, get: (_s, p) => p.beats, put: (_s, p, v) => (p.beats = v), fmt: (v) => String(v) }),
  poly: list({ label: "POLYPHONY", values: ["mono", "poly"] as const, get: (_s, p) => p.poly, put: (_s, p, v) => (p.poly = v) }),
  muteGroup: list({ label: "MUTE GROUP", values: GROUPS, get: (_s, p) => p.muteGroup, put: (_s, p, v) => (p.muteGroup = v), fmt: offOr }),
  padLink: list({ label: "PAD LINK", values: GROUPS, get: (_s, p) => p.padLink, put: (_s, p, v) => (p.padLink = v), fmt: offOr }),
  offset: num({ label: "OFFSET", min: 0, max: 1, step: 0.01, get: (_s, p) => p.offset, put: (_s, p, v) => (p.offset = Math.round(v * 100) / 100), fmt: (v) => `${Math.round(v * 100)}%` }),
  cutoff: env("CUTOFF", "cutoff"),
  reso: env("RESO", "reso"),
  filterType: list({ label: "TYPE", values: FILTER_TYPES, get: (_s, p) => p.filterType, put: (_s, p, v) => (p.filterType = v), fmt: (v) => FILTER_NAMES[v] ?? v.toUpperCase() }),
  fenvAttack: env("ATTACK", "fenvAttack"),
  fenvDecay: env(noteOnLabel("DECAY"), "fenvDecay"),
  fenvDecayFrom: list({ label: "DECAY FROM", values: ["start", "end"] as const, get: (_s, p) => p.fenvDecayFrom, put: (_s, p, v) => (p.fenvDecayFrom = v) }),
  fenvDepth: env("DEPTH", "fenvDepth"),
} satisfies Record<string, Param>;

export type ParamId = keyof typeof PARAMS;
type Slot = Param | null;

export interface Page {
  name: string;
  /** B1, B2 or B3 cycles to it. */
  button: 0 | 1 | 2;
  knobs: [Slot, Slot, Slot];
  shift: [Slot, Slot, Slot];
}

const P = PARAMS;
export const PAGES: Page[] = [
  { name: "TRIM", button: 0, knobs: [P.start, P.end, P.loop], shift: [P.zoomStart, P.zoomEnd, P.zoomLoop] },
  { name: "MIX", button: 0, knobs: [P.volume, null, P.pan], shift: [null, P.kitVolume, null] },
  { name: "AMP ENV", button: 0, knobs: [P.ampAttack, P.ampDecay, P.velSens], shift: [null, P.ampDecayFrom, null] },
  { name: "TUNE", button: 1, knobs: [P.semi, P.fine, P.warp], shift: [null, null, P.beats] },
  { name: "PLAY", button: 1, knobs: [P.poly, P.muteGroup, P.offset], shift: [null, P.padLink, null] },
  { name: "FILTER", button: 2, knobs: [P.cutoff, P.reso, P.filterType], shift: [null, null, null] },
  { name: "FILT ENV", button: 2, knobs: [P.fenvAttack, P.fenvDecay, P.fenvDepth], shift: [null, P.fenvDecayFrom, null] },
];

/** A parameter as a knob on the edited pad. Turning it also makes it the encoder's parameter. */
export function knobOf(state: State, param: Param, k: number, shift: boolean, pad: Pad = editPad(state)): KnobDef {
  const off = param.off?.(state, pad) ?? false;
  const label = param.label(state, pad);
  const select = () => (sui(state).sel = { k, shift });
  return {
    label,
    display: off ? "--" : param.display(state, pad),
    meter: clamp(param.meter(state, pad), 0, 1),
    apply: (dir) => {
      select();
      if (off) {
        state.status = `${label} is unavailable with Pitch warp`;
        return;
      }
      param.step(state, pad, dir);
      state.status = `${label} ${param.display(state, pad)}`;
    },
    set: param.set
      ? (v) => {
          select();
          if (!off) param.set!(state, pad, v);
        }
      : undefined,
  };
}

export function pageKnobs(state: State, page: Page, shift: boolean): (KnobDef | null)[] {
  const slots = shift ? page.shift : page.knobs;
  return slots.map((param, k) => (param ? knobOf(state, param, k, shift) : null));
}

/** The parameters the encoder steps through on a page, in K order, plain before SHIFT. */
export function encoderSlots(page: Page): { k: number; shift: boolean }[] {
  const out: { k: number; shift: boolean }[] = [];
  page.knobs.forEach((p, k) => p && out.push({ k, shift: false }));
  page.shift.forEach((p, k) => p && out.push({ k, shift: true }));
  return out;
}

/** Encoder push: the next (SHIFT: previous) parameter on the page. */
export function cycleSel(state: State, page: Page, back: boolean): void {
  const slots = encoderSlots(page);
  if (slots.length === 0) return;
  const ui = sui(state);
  const at = slots.findIndex((s) => s.k === ui.sel.k && s.shift === ui.sel.shift);
  const next = slots[(Math.max(0, at) + (back ? -1 : 1) + slots.length) % slots.length];
  ui.sel = { ...next };
  state.knobSel = next.k;
  const param = (next.shift ? page.shift : page.knobs)[next.k]!;
  const pad = editPad(state);
  state.status = `${next.shift ? "SHIFT+" : ""}K${next.k + 1} ${param.label(state, pad)} ${param.display(state, pad)}`;
}

/** Encoder turn and -/+: the selected parameter. */
export function adjustSel(state: State, page: Page, dir: number): void {
  const ui = sui(state);
  let param = (ui.sel.shift ? page.shift : page.knobs)[ui.sel.k];
  if (!param) {
    const first = encoderSlots(page)[0];
    if (!first) return;
    ui.sel = { ...first };
    param = (first.shift ? page.shift : page.knobs)[first.k];
  }
  if (!param) return;
  knobOf(state, param, ui.sel.k, ui.sel.shift).apply(dir);
}
