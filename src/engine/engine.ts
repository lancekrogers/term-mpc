// Engine: the whole signal path, pure and synchronous. Driven by plain
// commands (`apply`) and `process`; no I/O, timers or globals, so every
// behaviour renders offline in tests exactly as it does live.
import {
  bankOf,
  defaultPad,
  offsetSeconds,
  PAD_COUNT,
  PADS_PER_BANK,
  velocityGain,
  type FilterType,
  type Pad,
  type Project,
} from "../model.ts";
import { dbToGain, SR } from "./dsp.ts";
import { timeStretch } from "./stretch.ts";
import { Voice, type VoiceStart } from "./voice.ts";

export const MAX_VOICES = 32;
/** Extra slots so fading voices never block a new one. */
const POOL = MAX_VOICES + 8;
export const MAX_BLOCK = 4096;
const INPUT_RING = 1 << 16;
const MAX_TRIGGERS = 512;
const WARP_CACHE = 8;
const LIMIT = 4;

// ---------------------------------------------------------------------------
// Commands, status, events
// ---------------------------------------------------------------------------

export type SixteenType = "velocity" | "filter" | "tune";

export type EngineCommand =
  | { type: "loadSample"; id: string; l: Float32Array; r: Float32Array }
  | { type: "freeSample"; id: string }
  | { type: "setProject"; project: Project }
  | { type: "setPad"; pad: number; params: Partial<Pad> }
  | { type: "padDown"; pad: number; vel: number; slice?: number }
  | { type: "padUp"; pad: number }
  | { type: "preview"; id: string; gainDb?: number }
  | { type: "stopAll" }
  | { type: "mainVolume"; value: number }
  | { type: "kitVolume"; db: number }
  | { type: "bpm"; bpm: number }
  | { type: "sixteenLevels"; on: boolean; kind: SixteenType; pad: number }
  | { type: "fullLevel"; on: boolean }
  | { type: "knobFxPads"; on: boolean; pads: boolean[] }
  | { type: "monitor"; on: boolean; fx: boolean }
  | { type: string; [key: string]: unknown };

export interface EngineStatus {
  frame: number;
  tick: number;
  playing: boolean;
  recording: boolean;
  countIn: boolean;
  sequence: number;
  queued: number;
  songPos: number;
  peakL: number;
  peakR: number;
  inputPeak: number;
  /** 128-bit mask of pads with a sounding voice, as four uint32 words. */
  activePads: [number, number, number, number];
  voices: number;
  /** Seconds of input held for Recall. */
  recall: number;
}

export type EngineEvent =
  | { type: "note"; seq: number; tick: number; pad: number; vel: number; dur: number; slice?: number }
  | { type: "auto"; seq: number; tick: number; pad: number; param: string; value: number }
  | { type: "capture"; id: string; l: Float32Array; r: Float32Array }
  | { type: string; [key: string]: unknown };

// ---------------------------------------------------------------------------
// Seams for the sequencer, effects, input and capture
// ---------------------------------------------------------------------------

/** Where a sequencer sends pad hits for the current block. */
export interface TriggerSink {
  padDown(offset: number, pad: number, vel: number, slice?: number): void;
  padUp(offset: number, pad: number): void;
}

export interface SequencerState {
  tick: number;
  playing: boolean;
  recording: boolean;
  countIn: boolean;
  sequence: number;
  queued: number;
  songPos: number;
}

/** Called once per block with the absolute frame range it covers. */
export interface Sequencer {
  block(startFrame: number, frames: number, out: TriggerSink): void;
  state(): SequencerState;
}

export interface FxContext {
  sampleRate: number;
  bpm: number;
  frame: number;
  playing: boolean;
  tick: number;
}

/** An in-place stereo effect on one point of the signal path. */
export interface FxSlot {
  process(l: Float32Array, r: Float32Array, frames: number, ctx: FxContext): void;
  reset?(): void;
}

export type SlotName = "knobFx" | "padFx" | "flexBeat" | "compressor";

/** Receives every block of input (Recall ring, recorder, threshold detector). */
export interface InputTap {
  input(l: Float32Array, r: Float32Array, frames: number): void;
}
/** Receives every block of final output (Resample, output Recall). */
export interface CaptureTap {
  capture(l: Float32Array, r: Float32Array, frames: number): void;
}

export type CommandHandler = (cmd: EngineCommand) => boolean;

const IDLE: SequencerState = {
  tick: 0,
  playing: false,
  recording: false,
  countIn: false,
  sequence: 0,
  queued: -1,
  songPos: -1,
};
const NO_SEQUENCER: Sequencer = { block() {}, state: () => IDLE };

// ---------------------------------------------------------------------------

interface SampleBuf {
  l: Float32Array;
  r: Float32Array;
  gen: number;
}
interface WarpRender {
  key: string;
  l: Float32Array;
  r: Float32Array;
}

export class Engine {
  readonly pads: Pad[] = Array.from({ length: PAD_COUNT }, defaultPad);
  private samples = new Map<string, SampleBuf>();
  private sampleGen = 0;
  private voices: Voice[] = Array.from({ length: POOL }, () => new Voice());
  private age = 0;
  private frame = 0;

  bpm = 120;
  private mainVolume = 1;
  private kitDb = 0;
  private gainNow = 1;
  private fullLevel = false;
  private sixteen = { on: false, kind: "velocity" as SixteenType, pad: 0 };
  private knobOn = false;
  private knobPads: boolean[] = new Array(PAD_COUNT).fill(false);
  private monitorOn = false;
  private monitorFx = false;

  private sequencer: Sequencer = NO_SEQUENCER;
  private slots: Record<SlotName, FxSlot | null> = { knobFx: null, padFx: null, flexBeat: null, compressor: null };
  private inputTaps: InputTap[] = [];
  private captureTaps: CaptureTap[] = [];
  private handlers: CommandHandler[] = [];
  private events: EngineEvent[] = [];
  private warpCache: WarpRender[] = [];
  recallSeconds = 0;

  private dryL = new Float32Array(MAX_BLOCK);
  private dryR = new Float32Array(MAX_BLOCK);
  private busL = new Float32Array(MAX_BLOCK);
  private busR = new Float32Array(MAX_BLOCK);
  private inL = new Float32Array(MAX_BLOCK);
  private inR = new Float32Array(MAX_BLOCK);
  private ringL = new Float32Array(INPUT_RING);
  private ringR = new Float32Array(INPUT_RING);
  private ringRead = 0;
  private ringWrite = 0;

  private trigOffset = new Int32Array(MAX_TRIGGERS);
  private trigPad = new Int16Array(MAX_TRIGGERS);
  private trigVel = new Int16Array(MAX_TRIGGERS);
  private trigSlice = new Int16Array(MAX_TRIGGERS);
  private trigCount = 0;
  private readonly sink: TriggerSink;
  private readonly ctx: FxContext = { sampleRate: SR, bpm: 120, frame: 0, playing: false, tick: 0 };
  private readonly start: VoiceStart = {
    pad: 0,
    params: defaultPad(),
    l: new Float32Array(1),
    r: new Float32Array(1),
    segStart: 0,
    segEnd: 1,
    loopStart: 0,
    loop: false,
    reverse: false,
    rate: 1,
    velGain: 1,
    delay: 0,
    cutoff: -1,
    filterType: null,
  };

  private peakL = 0;
  private peakR = 0;
  private inputPeak = 0;

  constructor() {
    const queue = (offset: number, pad: number, vel: number, slice: number) => {
      if (this.trigCount >= MAX_TRIGGERS) return;
      const n = this.trigCount++;
      this.trigOffset[n] = offset;
      this.trigPad[n] = pad;
      this.trigVel[n] = vel;
      this.trigSlice[n] = slice;
    };
    this.sink = {
      padDown: (offset, pad, vel, slice) => queue(offset, pad, vel, slice ?? -1),
      padUp: (offset, pad) => queue(offset, pad, 0, -1),
    };
  }

  // ---- seams ----

  setSequencer(seq: Sequencer | null): void {
    this.sequencer = seq ?? NO_SEQUENCER;
  }
  setSlot(name: SlotName, slot: FxSlot | null): void {
    this.slots[name] = slot;
  }
  addInputTap(tap: InputTap): void {
    this.inputTaps.push(tap);
  }
  addCaptureTap(tap: CaptureTap): void {
    this.captureTaps.push(tap);
  }
  removeTap(tap: InputTap | CaptureTap): void {
    this.inputTaps = this.inputTaps.filter((t) => t !== tap);
    this.captureTaps = this.captureTaps.filter((t) => t !== tap);
  }
  /** Commands the engine does not know go to these, in order, until one returns true. */
  addCommandHandler(handler: CommandHandler): void {
    this.handlers.push(handler);
  }
  emit(event: EngineEvent): void {
    this.events.push(event);
  }
  hasSample(id: string): boolean {
    return this.samples.has(id);
  }
  sampleFrames(id: string): number {
    return this.samples.get(id)?.l.length ?? 0;
  }

  // ---- commands ----

  apply(cmd: EngineCommand): void {
    switch (cmd.type) {
      case "loadSample": {
        const c = cmd as Extract<EngineCommand, { type: "loadSample" }>;
        this.samples.set(c.id, { l: c.l, r: c.r, gen: ++this.sampleGen });
        return;
      }
      case "freeSample": {
        const id = (cmd as { id: string }).id;
        for (const v of this.voices) if (v.active && v.params?.sample === id) v.kill();
        this.samples.delete(id);
        return;
      }
      case "setProject":
        this.setProject((cmd as { project: Project }).project);
        return;
      case "setPad": {
        const c = cmd as Extract<EngineCommand, { type: "setPad" }>;
        const pad = this.pads[c.pad];
        if (!pad) return;
        Object.assign(pad, c.params);
        if (c.params.mute === true) this.cutPad(c.pad);
        return;
      }
      case "padDown": {
        const c = cmd as Extract<EngineCommand, { type: "padDown" }>;
        this.trigger(c.pad, c.vel, c.slice ?? -1, 0, false);
        return;
      }
      case "padUp":
        this.releasePad((cmd as { pad: number }).pad);
        return;
      case "preview": {
        const c = cmd as Extract<EngineCommand, { type: "preview" }>;
        this.preview(c.id, c.gainDb ?? 0);
        return;
      }
      case "stopAll":
        for (const v of this.voices) v.fadeOut();
        return;
      case "mainVolume":
        this.mainVolume = clamp01((cmd as { value: number }).value);
        return;
      case "kitVolume":
        this.kitDb = (cmd as { db: number }).db;
        return;
      case "bpm":
        this.bpm = Math.max(1, (cmd as { bpm: number }).bpm);
        return;
      case "sixteenLevels": {
        const c = cmd as Extract<EngineCommand, { type: "sixteenLevels" }>;
        this.sixteen = { on: c.on, kind: c.kind, pad: c.pad };
        return;
      }
      case "fullLevel":
        this.fullLevel = (cmd as { on: boolean }).on;
        return;
      case "knobFxPads": {
        const c = cmd as Extract<EngineCommand, { type: "knobFxPads" }>;
        this.knobOn = c.on;
        this.knobPads = c.pads.slice(0, PAD_COUNT);
        return;
      }
      case "monitor": {
        const c = cmd as Extract<EngineCommand, { type: "monitor" }>;
        this.monitorOn = c.on;
        this.monitorFx = c.fx;
        return;
      }
      default:
        for (const handler of this.handlers) if (handler(cmd)) return;
    }
  }

  private setProject(p: Project): void {
    for (let i = 0; i < PAD_COUNT; i++) Object.assign(this.pads[i], p.pads[i] ?? defaultPad());
    this.bpm = p.bpm;
    this.mainVolume = p.mainVolume;
    this.kitDb = p.kitVolumeDb;
    this.fullLevel = p.fullLevel;
    this.sixteen = { on: p.sixteenLevels.on, kind: p.sixteenLevels.type, pad: p.sixteenLevels.pad };
    this.knobOn = p.knobFx.on && !p.knobFx.bypass;
    this.knobPads = p.knobFx.pads.slice(0, PAD_COUNT);
    this.monitorOn = p.record.monitor === "on";
    this.monitorFx = p.record.inputFx;
    for (let i = 0; i < PAD_COUNT; i++) if (this.pads[i].mute) this.cutPad(i);
  }

  feedInput(l: Float32Array, r: Float32Array): void {
    for (let i = 0; i < l.length; i++) {
      const w = this.ringWrite & (INPUT_RING - 1);
      this.ringL[w] = l[i];
      this.ringR[w] = r[i];
      this.ringWrite++;
    }
    if (this.ringWrite - this.ringRead > INPUT_RING) this.ringRead = this.ringWrite - INPUT_RING;
  }

  drain(): EngineEvent[] {
    if (this.events.length === 0) return [];
    const out = this.events;
    this.events = [];
    return out;
  }

  status(): EngineStatus {
    const mask: [number, number, number, number] = [0, 0, 0, 0];
    let voices = 0;
    for (const v of this.voices) {
      if (!v.sounding) continue;
      voices++;
      if (v.pad >= 0) mask[v.pad >> 5] = (mask[v.pad >> 5] | (1 << (v.pad & 31))) >>> 0;
    }
    const s = this.sequencer.state();
    const out: EngineStatus = {
      frame: this.frame,
      tick: s.tick,
      playing: s.playing,
      recording: s.recording,
      countIn: s.countIn,
      sequence: s.sequence,
      queued: s.queued,
      songPos: s.songPos,
      peakL: this.peakL,
      peakR: this.peakR,
      inputPeak: this.inputPeak,
      activePads: mask,
      voices,
      recall: this.recallSeconds,
    };
    this.peakL = this.peakR = this.inputPeak = 0;
    return out;
  }

  // ---- triggering ----

  private cutPad(pad: number): void {
    for (const v of this.voices) if (v.active && v.pad === pad) v.fadeOut();
  }

  private releasePad(pad: number): void {
    for (const v of this.voices) if (v.active && v.pad === pad && v.params?.noteOn) v.release();
  }

  private allocVoice(): Voice {
    let sounding = 0;
    let oldest: Voice | null = null;
    let free: Voice | null = null;
    let oldestFading: Voice | null = null;
    for (const v of this.voices) {
      if (!v.active) {
        free ??= v;
        continue;
      }
      if (v.sounding) {
        sounding++;
        if (!oldest || v.age < oldest.age) oldest = v;
      } else if (!oldestFading || v.age < oldestFading.age) oldestFading = v;
    }
    if (sounding >= MAX_VOICES && oldest) oldest.fadeOut();
    if (free) return free;
    const victim = oldestFading ?? oldest ?? this.voices[0];
    victim.kill();
    return victim;
  }

  private warpFactor(p: Pad, segFrames: number): number {
    if (p.warp === "off") return 1;
    if (p.warp === "seq") return (p.beats * 60 * SR) / this.bpm / Math.max(1, segFrames);
    return p.warp / 100;
  }

  private warped(id: string, buf: SampleBuf, s: number, e: number, factor: number): WarpRender {
    const key = `${id}#${buf.gen}:${s}:${e}:${factor.toFixed(4)}`;
    const hit = this.warpCache.find((w) => w.key === key);
    if (hit) return hit;
    const out = timeStretch(buf.l.subarray(s, e), buf.r.subarray(s, e), factor);
    const render = { key, l: out.l, r: out.r };
    this.warpCache.unshift(render);
    if (this.warpCache.length > WARP_CACHE) this.warpCache.pop();
    return render;
  }

  /** `slice` -1 plays the whole Start..End region. `delay` is in frames. */
  private trigger(pad: number, vel: number, slice: number, delay: number, linked: boolean): void {
    const own = this.pads[pad];
    if (!own) return;
    let params = own;
    let semiOffset = 0;
    let cutoff = -1;
    let filterType: FilterType | null = null;
    let velocity = this.fullLevel ? 127 : vel;
    if (this.sixteen.on) {
      params = this.pads[this.sixteen.pad] ?? own;
      const n = (pad % PADS_PER_BANK) + 1;
      if (this.sixteen.kind === "velocity") velocity = Math.round((127 * n) / 16);
      else if (this.sixteen.kind === "tune") semiOffset = n - 4;
      else {
        cutoff = n <= 8 ? (params.cutoff * n) / 8 : params.cutoff + ((127 - params.cutoff) * (n - 8)) / 8;
        if (params.filterType === "off") filterType = "lpf2";
      }
    }
    if (own.mute || params.mute || !params.sample) return;
    const buf = this.samples.get(params.sample);
    if (!buf || buf.l.length < 2) return;

    if (params.loop && !params.noteOn) {
      let stopped = false;
      for (const v of this.voices) {
        if (v.sounding && v.pad === pad && !v.released) {
          v.fadeOut();
          stopped = true;
        }
      }
      if (stopped) return;
    }
    if (params.poly === "mono") this.cutPad(pad);
    if (params.muteGroup > 0) {
      for (const v of this.voices) {
        if (v.active && v.pad !== pad && v.params?.muteGroup === params.muteGroup) v.fadeOut();
      }
    }

    const frames = buf.l.length;
    let s = Math.floor(Math.min(params.start, params.end) * frames);
    let e = Math.ceil(Math.max(params.start, params.end) * frames);
    let loopStart = params.loopLock ? s : Math.floor(params.loopPoint * frames);
    const points = params.chop.points;
    if (slice >= 0 && slice < points.length) {
      const span = e - s;
      const next = slice + 1 < points.length ? points[slice + 1] : 1;
      e = s + Math.ceil(next * span);
      s = s + Math.floor(points[slice] * span);
      loopStart = s;
    }
    if (e - s < 2) return;

    let rate = Math.pow(2, (params.semi + semiOffset + params.fine / 100) / 12);
    let l = buf.l;
    let r = buf.r;
    const factor = this.warpFactor(params, e - s);
    if (Math.abs(factor - 1) > 1e-4) {
      if (params.warpMode === "pitch") {
        rate = Math.pow(2, semiOffset / 12) / factor;
      } else {
        const w = this.warped(params.sample, buf, s, e, factor);
        l = w.l;
        r = w.r;
        loopStart = Math.round((Math.min(Math.max(loopStart, s), e) - s) * factor);
        s = 0;
        e = l.length;
      }
    }

    const st = this.start;
    st.pad = pad;
    st.params = params;
    st.l = l;
    st.r = r;
    st.segStart = s;
    st.segEnd = e;
    st.loopStart = loopStart;
    st.loop = params.loop;
    st.reverse = params.reverse;
    st.rate = rate;
    st.velGain = velocityGain(velocity, params.velSens);
    st.delay = delay + offsetSeconds(params.offset, this.bpm) * SR;
    st.cutoff = cutoff;
    st.filterType = filterType;
    this.allocVoice().start(st, ++this.age);

    if (!linked && own.padLink > 0) {
      const target = bankOf(pad) * PADS_PER_BANK + own.padLink - 1;
      if (target !== pad) this.trigger(target, vel, -1, delay, true);
    }
  }

  private preview(id: string, gainDb: number): void {
    const buf = this.samples.get(id);
    if (!buf || buf.l.length < 2) return;
    const params = { ...defaultPad(), sample: id, volumeDb: gainDb, velSens: 0 };
    const st = this.start;
    Object.assign(st, {
      pad: -1,
      params,
      l: buf.l,
      r: buf.r,
      segStart: 0,
      segEnd: buf.l.length,
      loopStart: 0,
      loop: false,
      reverse: false,
      rate: 1,
      velGain: 1,
      delay: 0,
      cutoff: -1,
      filterType: null,
    });
    this.allocVoice().start(st, ++this.age);
  }

  // ---- rendering ----

  process(outL: Float32Array, outR: Float32Array, frames: number): void {
    for (let done = 0; done < frames; ) {
      const n = Math.min(MAX_BLOCK, frames - done);
      this.block(outL, outR, done, n);
      done += n;
    }
  }

  private renderVoices(from: number, to: number): void {
    if (to <= from) return;
    for (const v of this.voices) {
      if (!v.active) continue;
      if (v.toKnobBus) v.render(this.busL, this.busR, from, to);
      else v.render(this.dryL, this.dryR, from, to);
    }
  }

  private block(outL: Float32Array, outR: Float32Array, at: number, frames: number): void {
    const { dryL, dryR, busL, busR } = this;
    dryL.fill(0, 0, frames);
    dryR.fill(0, 0, frames);
    busL.fill(0, 0, frames);
    busR.fill(0, 0, frames);

    for (const v of this.voices) {
      if (!v.active) continue;
      v.refresh(1);
      v.toKnobBus = this.knobOn && v.pad >= 0 && this.knobPads[v.pad] === true;
    }

    this.trigCount = 0;
    this.sequencer.block(this.frame, frames, this.sink);
    this.sortTriggers();
    let pos = 0;
    for (let i = 0; i < this.trigCount; i++) {
      const off = Math.min(frames, Math.max(0, this.trigOffset[i]));
      this.renderVoices(pos, off);
      pos = Math.max(pos, off);
      const pad = this.trigPad[i];
      if (this.trigVel[i] > 0) this.trigger(pad, this.trigVel[i], this.trigSlice[i], 0, false);
      else this.releasePad(pad);
      for (const v of this.voices) {
        if (v.active && v.pad === pad) v.toKnobBus = this.knobOn && this.knobPads[pad] === true;
      }
    }
    this.renderVoices(pos, frames);

    this.pullInput(frames);

    const ctx = this.ctx;
    const seq = this.sequencer.state();
    ctx.bpm = this.bpm;
    ctx.frame = this.frame;
    ctx.playing = seq.playing;
    ctx.tick = seq.tick;
    const slots = this.slots;
    if (slots.knobFx) slots.knobFx.process(busL, busR, frames, ctx);
    for (let i = 0; i < frames; i++) {
      dryL[i] += busL[i];
      dryR[i] += busR[i];
    }
    if (slots.padFx) slots.padFx.process(dryL, dryR, frames, ctx);
    if (slots.flexBeat) slots.flexBeat.process(dryL, dryR, frames, ctx);
    if (slots.compressor) slots.compressor.process(dryL, dryR, frames, ctx);

    const target = dbToGain(this.kitDb) * this.mainVolume * this.mainVolume;
    const g0 = this.gainNow;
    const step = (target - g0) / frames;
    let pl = this.peakL;
    let pr = this.peakR;
    for (let i = 0; i < frames; i++) {
      const g = g0 + step * (i + 1);
      let l = dryL[i] * g;
      let r = dryR[i] * g;
      // Last-resort guard for the sink: NaN becomes 0, overs stop at ±4.
      if (!(l <= LIMIT && l >= -LIMIT)) l = l > LIMIT ? LIMIT : l < -LIMIT ? -LIMIT : 0;
      if (!(r <= LIMIT && r >= -LIMIT)) r = r > LIMIT ? LIMIT : r < -LIMIT ? -LIMIT : 0;
      dryL[i] = l;
      dryR[i] = r;
      outL[at + i] = l;
      outR[at + i] = r;
      const al = l < 0 ? -l : l;
      const ar = r < 0 ? -r : r;
      if (al > pl) pl = al;
      if (ar > pr) pr = ar;
    }
    this.gainNow = target;
    this.peakL = pl;
    this.peakR = pr;
    for (const tap of this.captureTaps) tap.capture(dryL, dryR, frames);
    this.frame += frames;
  }

  private sortTriggers(): void {
    const n = this.trigCount;
    for (let i = 1; i < n; i++) {
      const o = this.trigOffset[i];
      const p = this.trigPad[i];
      const v = this.trigVel[i];
      const s = this.trigSlice[i];
      let j = i - 1;
      while (j >= 0 && this.trigOffset[j] > o) {
        this.trigOffset[j + 1] = this.trigOffset[j];
        this.trigPad[j + 1] = this.trigPad[j];
        this.trigVel[j + 1] = this.trigVel[j];
        this.trigSlice[j + 1] = this.trigSlice[j];
        j--;
      }
      this.trigOffset[j + 1] = o;
      this.trigPad[j + 1] = p;
      this.trigVel[j + 1] = v;
      this.trigSlice[j + 1] = s;
    }
  }

  private pullInput(frames: number): void {
    const avail = Math.min(frames, this.ringWrite - this.ringRead);
    if (avail <= 0) return;
    const { inL, inR } = this;
    let peak = this.inputPeak;
    for (let i = 0; i < avail; i++) {
      const k = (this.ringRead + i) & (INPUT_RING - 1);
      const l = this.ringL[k];
      const r = this.ringR[k];
      inL[i] = l;
      inR[i] = r;
      const a = Math.max(l < 0 ? -l : l, r < 0 ? -r : r);
      if (a > peak) peak = a;
    }
    this.ringRead += avail;
    this.inputPeak = peak;
    for (const tap of this.inputTaps) tap.input(inL, inR, avail);
    if (this.monitorOn) {
      const toL = this.monitorFx ? this.busL : this.dryL;
      const toR = this.monitorFx ? this.busR : this.dryR;
      for (let i = 0; i < avail; i++) {
        toL[i] += inL[i];
        toR[i] += inR[i];
      }
    }
  }
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
