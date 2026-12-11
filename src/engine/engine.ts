// Engine: the whole signal path, pure and synchronous. Driven by plain
// commands (`apply`) and `process`; no I/O, timers or globals, so every
// behaviour renders offline in tests exactly as it does live.
import {
  AUTO_PARAMS,
  bankOf,
  defaultPad,
  offsetSeconds,
  PAD_COUNT,
  PADS_PER_BANK,
  velocityGain,
  type AutoParam,
  type FilterType,
  type Pad,
  type Project,
} from "../model.ts";
import { dbToGain, SR } from "./dsp.ts";
import type { RecStatus } from "./record.ts";
import { Seq } from "./seq.ts";
import { autoField, Click } from "./timing.ts";
import { timeStretch } from "./stretch.ts";
import { Voice, type VoiceStart } from "./voice.ts";

export const MAX_VOICES = 32;
/** Extra slots so fading voices never block a new one. */
const POOL = MAX_VOICES + 8;
export const MAX_BLOCK = 4096;
/** Block size of real-time rendering; offline renders use it too so per-block updates match. */
export const BLOCK = 256;
const INPUT_RING = 1 << 16;
const MAX_TRIGGERS = 512;
const DOWN = 0;
const UP = 1;
const PARAM = 2;
const CLICK = 3;
const WARP_CACHE = 8;
const LIMIT = 4;
/** The master limiter acts on anything over 0 dBFS, pulling it down to -1 dBFS, and lets go over about 80 ms. */
export const CEILING = 1;
const LIMITER_TARGET = 0.891;
const LIMITER_RELEASE = 1 - Math.exp(-1 / (0.08 * 44100));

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
  /** SEQ RECORD pressed while stopped: PLAY will record. */
  armed: boolean;
  /** Tempo in effect (the sequence's own in SEQ BPM mode). */
  bpm: number;
  /** Length of the current sequence in ticks. */
  length: number;
  noteRepeat: boolean;
  /** Pad hits from the last loop can be recalled into the sequence. */
  seqRecall: boolean;
  /** `id` of the last transport command the sequencer applied (commands may carry one). */
  cmdId: number;
  /** Sample Record state, when a recorder is installed. */
  rec?: RecStatus;
}

export type EngineEvent =
  | { type: "note"; seq: number; tick: number; pad: number; vel: number; dur: number; slice?: number; n?: number }
  | { type: "auto"; seq: number; tick: number; pad: number; param: string; value: number; n?: number }
  | { type: "erase"; seq: number; pad: number; ticks: number[]; n?: number }
  | { type: "hit"; pad: number; vel: number; slice?: number }
  | { type: "click"; accent: boolean }
  | { type: "capture"; id: string; l: Float32Array; r: Float32Array }
  | { type: string; [key: string]: unknown };

// ---------------------------------------------------------------------------
// Seams for the sequencer, effects, input and capture
// ---------------------------------------------------------------------------

/** Where a sequencer sends pad hits for the current block. */
export interface TriggerSink {
  padDown(offset: number, pad: number, vel: number, slice?: number): void;
  padUp(offset: number, pad: number): void;
  /** Sets a pad parameter (automation) at `offset`, before any hit at the same offset. */
  param?(offset: number, pad: number, param: AutoParam, value: number): void;
  click?(offset: number, accent: boolean, gain: number): void;
}

export interface SequencerState {
  tick: number;
  playing: boolean;
  recording: boolean;
  countIn: boolean;
  sequence: number;
  queued: number;
  songPos: number;
  armed: boolean;
  bpm: number;
  length: number;
  noteRepeat: boolean;
  seqRecall: boolean;
  cmdId: number;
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
  /** Master limiter gain: exactly 1 until a peak would pass the ceiling. */
  private limGain = 1;
  private fullLevel = false;
  private sixteen = { on: false, kind: "velocity" as SixteenType, pad: 0 };
  private knobOn = false;
  private knobPads: boolean[] = new Array(PAD_COUNT).fill(false);
  private monitorOn = false;
  private monitorFx = false;

  /** The built-in sequencer; always receives transport commands and live hits. */
  readonly seq: Seq;
  private sequencer: Sequencer;
  private click = new Click();
  private slots: Record<SlotName, FxSlot | null> = { knobFx: null, padFx: null, flexBeat: null, compressor: null };
  private inputTaps: InputTap[] = [];
  private captureTaps: CaptureTap[] = [];
  private handlers: CommandHandler[] = [];
  private events: EngineEvent[] = [];
  private warpCache: WarpRender[] = [];
  recallSeconds = 0;
  recStatus: (() => RecStatus) | null = null;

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
  private trigKind = new Int8Array(MAX_TRIGGERS);
  private trigPad = new Int16Array(MAX_TRIGGERS);
  private trigVel = new Int16Array(MAX_TRIGGERS);
  private trigSlice = new Int16Array(MAX_TRIGGERS);
  private trigValue = new Float64Array(MAX_TRIGGERS);
  private trigOrder = new Int32Array(MAX_TRIGGERS);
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
    const queue = (kind: number, offset: number, pad: number, vel: number, slice: number, value: number) => {
      if (this.trigCount >= MAX_TRIGGERS) return;
      const n = this.trigCount++;
      this.trigKind[n] = kind;
      this.trigOffset[n] = offset;
      this.trigPad[n] = pad;
      this.trigVel[n] = vel;
      this.trigSlice[n] = slice;
      this.trigValue[n] = value;
    };
    this.sink = {
      padDown: (offset, pad, vel, slice) => queue(DOWN, offset, pad, vel, slice ?? -1, 0),
      padUp: (offset, pad) => queue(UP, offset, pad, 0, -1, 0),
      param: (offset, pad, param, value) => queue(PARAM, offset, pad, AUTO_PARAMS.indexOf(param), -1, value),
      click: (offset, accent, gain) => queue(CLICK, offset, -1, accent ? 1 : 0, -1, gain),
    };
    this.seq = new Seq(this);
    this.sequencer = this.seq;
    this.addCommandHandler((cmd) => this.seq.handle(cmd));
  }

  get currentFrame(): number {
    return this.frame;
  }

  // ---- seams ----

  /** Replaces the sequencer that drives playback; null restores the built-in one. */
  setSequencer(seq: Sequencer | null): void {
    this.sequencer = seq ?? this.seq;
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
        // Installed handlers (effects) restore their own state from the project too.
        for (const handler of this.handlers) handler(cmd);
        return;
      case "setPad": {
        const c = cmd as Extract<EngineCommand, { type: "setPad" }>;
        const pad = this.pads[c.pad];
        if (!pad) return;
        Object.assign(pad, c.params);
        this.seq.padChanged(c.pad, c.params);
        if (c.params.mute === true) this.cutPad(c.pad);
        return;
      }
      case "padDown": {
        const c = cmd as Extract<EngineCommand, { type: "padDown" }>;
        if (!this.pads[c.pad] || !(c.vel > 0)) return;
        this.seq.padDown(c.pad, this.recordedVelocity(c.pad, c.vel), c.slice);
        this.trigger(c.pad, c.vel, c.slice ?? -1, 0, false, false);
        return;
      }
      case "padUp": {
        const pad = (cmd as { pad: number }).pad;
        if (!this.pads[pad]) return;
        this.seq.padUp(pad);
        this.releasePad(pad);
        return;
      }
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
        this.seq.setGlobalBpm((cmd as { bpm: number }).bpm);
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
    this.seq.setProject(p);
  }

  /** The velocity a live hit records with: FULL LEVEL and the 16 Levels velocity ramp resolved. */
  private recordedVelocity(pad: number, vel: number): number {
    if (this.fullLevel) return 127;
    if (this.sixteen.on && this.sixteen.kind === "velocity") return Math.round((127 * ((pad % PADS_PER_BANK) + 1)) / 16);
    return vel;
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
      armed: s.armed,
      bpm: s.bpm,
      length: s.length,
      noteRepeat: s.noteRepeat,
      seqRecall: s.seqRecall,
      cmdId: s.cmdId,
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
    if (this.recStatus) out.rec = this.recStatus();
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

  /**
   * `slice` -1 plays the whole Start..End region. `delay` is in frames.
   * Sequenced hits already carry the velocity FULL LEVEL gave them when recorded.
   */
  private trigger(pad: number, vel: number, slice: number, delay: number, linked: boolean, sequenced: boolean): void {
    const own = this.pads[pad];
    if (!own) return;
    let params = own;
    let semiOffset = 0;
    let cutoff = -1;
    let filterType: FilterType | null = null;
    let velocity = this.fullLevel && !sequenced ? 127 : vel;
    if (this.sixteen.on) {
      params = this.pads[this.sixteen.pad] ?? own;
      const n = (pad % PADS_PER_BANK) + 1;
      if (this.sixteen.kind === "velocity") velocity = Math.round((127 * n) / 16);
      else if (this.sixteen.kind === "tune") semiOffset = n - 4;
      else {
        // Pads 1-8 rise from the minimum to the Cutoff, pads 9-16 from the Cutoff to the maximum.
        cutoff = n <= 8 ? (params.cutoff * (n - 1)) / 7 : params.cutoff + ((127 - params.cutoff) * (n - 9)) / 7;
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
    const winS = Math.floor(Math.min(params.start, params.end) * frames);
    const winE = Math.ceil(Math.max(params.start, params.end) * frames);
    let s = winS;
    let e = winE;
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
    // Warp follows the whole window, so every slice gets the same ratio and shares one render.
    const factor = this.warpFactor(params, winE - winS);
    if (Math.abs(factor - 1) > 1e-4) {
      if (params.warpMode === "pitch") {
        rate = Math.pow(2, semiOffset / 12) / factor;
      } else {
        const w = this.warped(params.sample, buf, winS, winE, factor);
        l = w.l;
        r = w.r;
        const at = (x: number) => Math.min(l.length, Math.round((x - winS) * factor));
        loopStart = at(Math.min(Math.max(loopStart, s), e));
        s = at(s);
        e = at(e);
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
      if (target !== pad) this.trigger(target, vel, -1, delay, true, sequenced);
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
    let clickAt = -1;
    let clickAccent = false;
    let clickGain = 0;
    for (let o = 0; o < this.trigCount; o++) {
      const i = this.trigOrder[o];
      const off = Math.min(frames, Math.max(0, this.trigOffset[i]));
      const kind = this.trigKind[i];
      if (kind === CLICK) {
        clickAt = off;
        clickAccent = this.trigVel[i] > 0;
        clickGain = this.trigValue[i];
        continue;
      }
      this.renderVoices(pos, off);
      pos = Math.max(pos, off);
      const pad = this.trigPad[i];
      if (kind === PARAM) {
        this.setParam(pad, this.trigVel[i], this.trigValue[i]);
        continue;
      }
      if (kind === DOWN) this.trigger(pad, this.trigVel[i], this.trigSlice[i], 0, false, true);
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
    let lim = this.limGain;
    for (let i = 0; i < frames; i++) {
      const g = g0 + step * (i + 1);
      let l = dryL[i] * g;
      let r = dryR[i] * g;
      // Last-resort guard for the sink: NaN becomes 0, overs stop at ±4.
      if (!(l <= LIMIT && l >= -LIMIT)) l = l > LIMIT ? LIMIT : l < -LIMIT ? -LIMIT : 0;
      if (!(r <= LIMIT && r >= -LIMIT)) r = r > LIMIT ? LIMIT : r < -LIMIT ? -LIMIT : 0;
      // Master limiter: transparent up to 0 dBFS; an over is pulled down to -1 dBFS at once, then the gain recovers.
      const peak = Math.max(l < 0 ? -l : l, r < 0 ? -r : r);
      if (peak * lim > CEILING) lim = LIMITER_TARGET / peak;
      if (lim !== 1) {
        l *= lim;
        r *= lim;
        lim += (1 - lim) * LIMITER_RELEASE;
        if (lim > 0.99999) lim = 1;
      }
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
    this.limGain = lim;
    this.peakL = pl;
    this.peakR = pr;
    for (const tap of this.captureTaps) tap.capture(dryL, dryR, frames);
    // The click joins the output after the capture taps, so Resample never records it.
    if (clickAt >= 0) this.click.start(clickAt, clickAccent, clickGain);
    this.click.render(outL, outR, at, frames, this.mainVolume * this.mainVolume);
    this.frame += frames;
  }

  private setParam(pad: number, index: number, value: number): void {
    const p = this.pads[pad];
    const param = AUTO_PARAMS[index];
    if (!p || !param) return;
    (p as unknown as Record<string, number>)[autoField(param)] = value;
    for (const v of this.voices) if (v.active && v.pad === pad) v.refresh(1);
  }

  /** Stable order by offset; a pad's release, parameter or hit keeps the order it was queued in. */
  private sortTriggers(): void {
    const n = this.trigCount;
    const order = this.trigOrder;
    for (let i = 0; i < n; i++) {
      const o = this.trigOffset[i];
      let j = i - 1;
      while (j >= 0 && this.trigOffset[order[j]] > o) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = i;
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
