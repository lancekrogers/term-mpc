// Sample Record inside the engine: the input and Resample sources, threshold
// auto-start, Free/Seq lengths, chop points dropped while recording, the 25 s
// Recall rings, monitor Off/Auto/On and Manual chop marks. Pure like the
// engine: takes leave as `capture` events carrying SharedArrayBuffer-backed
// audio, and the main thread writes the files.
import { MAX_SLICES } from "../chop.ts";
import { offsetSeconds, PPQ, type Project } from "../model.ts";
import { dbToGain, SR } from "./dsp.ts";
import type { Engine, EngineCommand, FxContext, FxSlot } from "./engine.ts";

export const RECALL_SECONDS = 25;
export const RESAMPLE_SOURCE = "resample";
export const THRESHOLD_MIN_DB = -96;
export const DEFAULT_MAX_SECONDS = 30;
/** The threshold indicator stays lit this long after the last sample above it. */
const SIGNAL_HOLD = Math.round(0.1 * SR);
const GROW = SR;
/** Input queued beyond this (about 93 ms) is dropped, so a stalled sender cannot add lasting latency. */
const MAX_BACKLOG = 4096;
const SCRATCH = 4096;

export type RecMonitor = "off" | "auto" | "on";
export type RecLength = "free" | "seq";
export type RecState = "idle" | "waiting" | "recording";
/** How a take ended: the pad tapped again, STOP, SAMPLE RECORD, or its length ran out. */
export type RecStop = "pad" | "stop" | "sampleRecord" | "length";
const STOPS: RecStop[] = ["pad", "stop", "sampleRecord", "length"];

export interface RecConfig {
  /** An input device name, or RESAMPLE_SOURCE for the engine's own output. */
  source: string;
  length: RecLength;
  thresholdDb: number;
  monitor: RecMonitor;
  /** Rec Input Effects: Knob FX on the input is part of the recording. */
  inputFx: boolean;
  /** Sample Record mode is on screen (Monitor Auto listens only then). */
  focused: boolean;
  /** Cap for a Free take. */
  maxSeconds: number;
}

export interface RecStatus {
  state: RecState;
  /** The pad being recorded to, -1 when idle. */
  pad: number;
  /** Frames recorded into the current take. */
  frames: number;
  /** Frames until a Seq take starts at the loop end; -1 when not waiting for one. */
  startIn: number;
  /** Threshold indicator: the source is above the threshold. */
  signal: boolean;
  monitoring: boolean;
  resample: boolean;
  /** Chop points dropped during the take. */
  chops: number;
  /** Seconds the selected source's Recall ring holds. */
  recall: number;
}

export interface RecCapture {
  type: "capture";
  id: string;
  kind: "record" | "recall";
  pad: number;
  source: string;
  /** Record only: how the take ended. */
  stop?: RecStop;
  /** Slice starts as fractions of the take, first 0 (chops dropped while recording). */
  points: number[];
  l: Float32Array;
  r: Float32Array;
}

export type RecCommand =
  | { type: "input"; l: Float32Array; r: Float32Array }
  | ({ type: "recConfig" } & Partial<RecConfig>)
  | { type: "recPad"; pad: number; id?: string }
  | { type: "recStart"; pad: number; id?: string }
  | { type: "recStop"; how?: RecStop }
  | { type: "recCancel" }
  | { type: "recChop" }
  | { type: "sampleRecall"; pad: number; id?: string }
  | { type: "chopPlay"; pad: number; vel?: number }
  | { type: "chopMark"; latency?: number };

export function defaultRecConfig(): RecConfig {
  return {
    source: "",
    length: "free",
    thresholdDb: THRESHOLD_MIN_DB,
    monitor: "auto",
    inputFx: false,
    focused: false,
    maxSeconds: DEFAULT_MAX_SECONDS,
  };
}

/** The recorder settings a project holds, plus the UI's focus and cap. */
export function recConfigOf(p: Project, focused: boolean, maxSeconds = DEFAULT_MAX_SECONDS): RecConfig {
  return { ...p.record, focused, maxSeconds };
}

/** Where a stop lands the UI: SAMPLE RECORD goes to Sample Mode, PAD/STOP stay. */
export function landingMode(how: RecStop): "sampleRecord" | "sample" {
  return how === "sampleRecord" ? "sample" : "sampleRecord";
}

/** Fixed-size stereo history; allocated on first write. */
class Ring {
  private l: Float32Array | null = null;
  private r: Float32Array | null = null;
  private write = 0;
  length = 0;
  private readonly size: number;
  constructor(size: number) {
    this.size = size;
  }

  push(l: Float32Array, r: Float32Array, from: number, to: number): void {
    if (!this.l || !this.r) {
      this.l = new Float32Array(this.size);
      this.r = new Float32Array(this.size);
    }
    for (let i = from; i < to; i++) {
      this.l[this.write] = l[i];
      this.r[this.write] = r[i];
      if (++this.write === this.size) this.write = 0;
    }
    this.length = Math.min(this.size, this.length + (to - from));
  }

  clear(): void {
    this.length = 0;
    this.write = 0;
  }

  /** The held audio, oldest first, in shared buffers. */
  snapshot(): { l: Float32Array; r: Float32Array } {
    const n = this.length;
    const out = shared(n);
    if (!this.l || !this.r) return out;
    const begin = (this.write - n + this.size) % this.size;
    for (let i = 0; i < n; i++) {
      const k = (begin + i) % this.size;
      out.l[i] = this.l[k];
      out.r[i] = this.r[k];
    }
    return out;
  }
}

function shared(frames: number): { l: Float32Array; r: Float32Array } {
  return {
    l: new Float32Array(new SharedArrayBuffer(frames * 4)),
    r: new Float32Array(new SharedArrayBuffer(frames * 4)),
  };
}

export class Recorder {
  readonly config: RecConfig = defaultRecConfig();
  /** A second instance of the current Knob FX, applied to the recorded input when Rec Input Effects is on. */
  inputFx: FxSlot | null = null;

  private readonly engine: Engine;
  private configured = false;
  private state: RecState = "idle";
  private pad = -1;
  private id = "";
  private takeCount = 0;
  private chunksL: Float32Array[] = [];
  private chunksR: Float32Array[] = [];
  private recorded = 0;
  private limit = 0;
  private chops: number[] = [];
  /** Absolute frame a Seq take starts on (the loop end); -1 when not waiting for one. */
  private loopEnd = -1;
  private loopLo = 0;
  private loopHi = 0;
  private signalUntil = -1;
  private lastEvent = "";

  private inputRing = new Ring(RECALL_SECONDS * SR);
  private outputRing = new Ring(RECALL_SECONDS * SR);
  private stashL = new Float32Array(SCRATCH);
  private stashR = new Float32Array(SCRATCH);
  private stashFrames = 0;
  private stashFrame = -1;
  private fed = 0;
  private pulled = 0;
  /** Input frames dropped because too much was queued. */
  dropped = 0;
  private readonly monitorCmd = { type: "monitor", on: false, fx: false };
  private readonly fxCtx: FxContext = { sampleRate: SR, bpm: 120, frame: 0, playing: false, tick: 0 };

  private markPad = -1;
  private markFrom = 0;

  constructor(engine: Engine) {
    this.engine = engine;
  }

  get resample(): boolean {
    return this.config.source === RESAMPLE_SOURCE;
  }

  get monitoring(): boolean {
    const m = this.config.monitor;
    return !this.resample && (m === "on" || (m === "auto" && this.config.focused));
  }

  status(): RecStatus {
    const now = this.engine.currentFrame;
    return {
      state: this.state,
      pad: this.pad,
      frames: this.recorded,
      startIn: this.state === "waiting" && this.loopEnd >= 0 ? Math.max(0, Math.ceil(this.loopEnd - now)) : -1,
      signal: this.signalUntil >= now,
      monitoring: this.monitoring,
      resample: this.resample,
      chops: this.chops.length,
      recall: this.ring().length / SR,
    };
  }

  private ring(): Ring {
    return this.resample ? this.outputRing : this.inputRing;
  }

  // ---- commands ----

  handle(cmd: EngineCommand): boolean {
    const c = cmd as RecCommand;
    switch (c.type) {
      case "input":
        if (!(c.l instanceof Float32Array && c.r instanceof Float32Array && c.r.length === c.l.length)) return true;
        if (this.fed - this.pulled > MAX_BACKLOG) {
          this.dropped += c.l.length;
          return true;
        }
        this.fed += c.l.length;
        this.engine.feedInput(c.l, c.r);
        return true;
      case "recConfig":
        this.configure(c);
        return true;
      case "recPad":
        if (this.state === "idle") this.begin(c.pad, c.id);
        else if (c.pad === this.pad) this.finish("pad");
        else if (this.state === "recording") this.chop();
        return true;
      case "recStart":
        if (this.state !== "idle") this.finish("stop");
        this.begin(c.pad, c.id);
        return true;
      case "recStop":
        this.finish(STOPS.includes(c.how as RecStop) ? (c.how as RecStop) : "stop");
        return true;
      case "recCancel":
        this.reset();
        this.publish();
        return true;
      case "recChop":
        this.chop();
        return true;
      case "sampleRecall":
        this.recall(c.pad, c.id);
        return true;
      case "chopPlay":
        this.chopPlay(c.pad, c.vel ?? 127);
        return true;
      case "chopMark":
        this.chopMark(c.latency ?? 0);
        return true;
      default:
        return false;
    }
  }

  private configure(c: Partial<RecConfig>): void {
    const cfg = this.config;
    const before = cfg.source;
    if (typeof c.source === "string") cfg.source = c.source;
    if (c.length === "free" || c.length === "seq") cfg.length = c.length;
    if (typeof c.thresholdDb === "number" && Number.isFinite(c.thresholdDb)) {
      cfg.thresholdDb = Math.min(0, Math.max(THRESHOLD_MIN_DB, c.thresholdDb));
    }
    if (c.monitor === "off" || c.monitor === "auto" || c.monitor === "on") cfg.monitor = c.monitor;
    if (typeof c.inputFx === "boolean") cfg.inputFx = c.inputFx;
    if (typeof c.focused === "boolean") cfg.focused = c.focused;
    if (typeof c.maxSeconds === "number" && c.maxSeconds > 0) cfg.maxSeconds = c.maxSeconds;
    // The input ring belongs to one device: another device starts a new history.
    if (cfg.source !== before && cfg.source !== RESAMPLE_SOURCE && before !== RESAMPLE_SOURCE) this.inputRing.clear();
    this.configured = true;
    this.engine.recallSeconds = this.ring().length / SR;
    this.applyMonitor();
    this.publish();
  }

  private applyMonitor(): void {
    if (!this.configured) return;
    this.monitorCmd.on = this.monitoring;
    this.monitorCmd.fx = this.config.inputFx;
    this.engine.apply(this.monitorCmd);
  }

  private begin(pad: number, id?: string): void {
    if (!Number.isInteger(pad) || pad < 0) return;
    this.reset();
    this.pad = pad;
    this.id = id ?? `take-${++this.takeCount}`;
    const seq = this.engine.seq.state();
    const tpf = (PPQ * seq.bpm) / (60 * SR);
    if (this.config.length === "seq") {
      this.limit = Math.max(1, Math.round(seq.length / tpf));
      if (seq.playing && !seq.countIn) {
        this.loopHi = this.engine.currentFrame + (seq.length - seq.tick) / tpf;
        this.loopLo = this.loopHi - 1 / tpf;
        this.loopEnd = (this.loopLo + this.loopHi) / 2;
      }
    } else {
      this.limit = Math.max(1, Math.round(this.config.maxSeconds * SR));
    }
    this.state = this.loopEnd < 0 && this.config.thresholdDb <= THRESHOLD_MIN_DB ? "recording" : "waiting";
    this.publish();
  }

  private chop(): void {
    if (this.state !== "recording" || this.recorded <= 0) return;
    if (this.chops.length >= MAX_SLICES - 1 || this.chops.includes(this.recorded)) return;
    this.chops.push(this.recorded);
    this.publish();
  }

  private finish(how: RecStop): void {
    if (this.state === "recording" && this.recorded > 0) {
      const out = shared(this.recorded);
      let at = 0;
      for (let k = 0; k < this.chunksL.length && at < this.recorded; k++) {
        const n = Math.min(this.chunksL[k].length, this.recorded - at);
        out.l.set(this.chunksL[k].subarray(0, n), at);
        out.r.set(this.chunksR[k].subarray(0, n), at);
        at += n;
      }
      const points = [0, ...this.chops.filter((f) => f > 0 && f < this.recorded).map((f) => f / this.recorded)];
      const event: RecCapture = {
        type: "capture",
        id: this.id,
        kind: "record",
        pad: this.pad,
        source: this.config.source,
        stop: how,
        points,
        l: out.l,
        r: out.r,
      };
      this.engine.emit(event);
    } else if (this.state !== "idle") {
      this.engine.emit({ type: "recEmpty", pad: this.pad, stop: how, waiting: this.state === "waiting", thresholdDb: this.config.thresholdDb });
    }
    this.reset();
    this.publish();
  }

  private reset(): void {
    this.state = "idle";
    this.pad = -1;
    this.chunksL = [];
    this.chunksR = [];
    this.recorded = 0;
    this.chops = [];
    this.loopEnd = -1;
  }

  private recall(pad: number, id?: string): void {
    if (!Number.isInteger(pad) || pad < 0) return;
    const snap = this.ring().snapshot();
    if (snap.l.length === 0) {
      this.engine.emit({ type: "recallEmpty", pad });
      return;
    }
    const event: RecCapture = {
      type: "capture",
      id: id ?? `recall-${++this.takeCount}`,
      kind: "recall",
      pad,
      source: this.config.source,
      points: [0],
      l: snap.l,
      r: snap.r,
    };
    this.engine.emit(event);
  }

  // ---- Manual chop: PAD 1 starts the sample, later taps mark its playhead ----

  private chopPlay(pad: number, vel: number): void {
    const p = this.engine.pads[pad];
    if (!p) return;
    this.markPad = pad;
    this.markFrom = this.engine.currentFrame + offsetSeconds(p.offset, this.engine.bpm) * SR;
    this.engine.apply({ type: "padDown", pad, vel });
  }

  private chopMark(latency: number): void {
    const p = this.engine.pads[this.markPad];
    if (!p || !p.sample) return;
    const frames = this.engine.sampleFrames(p.sample);
    const span = Math.abs(p.end - p.start) * frames;
    if (span < 2) return;
    const rate = Math.pow(2, (p.semi + p.fine / 100) / 12);
    const played = (this.engine.currentFrame - Math.max(0, latency) - this.markFrom) * rate;
    let point = played / span;
    if (p.reverse) point = 1 - point;
    if (point > 0 && point < 1) this.engine.emit({ type: "chopMark", pad: this.markPad, point });
  }

  // ---- taps (called inside process) ----

  /** Input tap: feeds the input Recall ring and keeps this block's input for `capture`. */
  input(l: Float32Array, r: Float32Array, frames: number): void {
    this.applyMonitor();
    this.pulled += frames;
    this.inputRing.push(l, r, 0, frames);
    const n = Math.min(frames, SCRATCH);
    this.stashL.set(l.subarray(0, n));
    this.stashR.set(r.subarray(0, n));
    this.stashFrames = n;
    this.stashFrame = this.engine.currentFrame;
  }

  /** Capture tap, after the input tap in every block: runs the take on the selected source. */
  capture(l: Float32Array, r: Float32Array, frames: number): void {
    const now = this.engine.currentFrame;
    // The output ring starts with the first sound, so an engine that never plays allocates nothing.
    if (this.outputRing.length > 0 || hasSound(l, r, frames)) this.outputRing.push(l, r, 0, frames);
    let srcL = l;
    let srcR = r;
    let n = frames;
    if (!this.resample) {
      n = this.stashFrame === now ? this.stashFrames : 0;
      srcL = this.stashL;
      srcR = this.stashR;
      if (n > 0 && this.config.inputFx && this.inputFx) {
        const ctx = this.fxCtx;
        const seq = this.engine.seq.state();
        ctx.bpm = this.engine.bpm;
        ctx.frame = now;
        ctx.playing = seq.playing;
        ctx.tick = seq.tick;
        this.inputFx.process(srcL, srcR, n, ctx);
      }
    }
    this.engine.recallSeconds = this.ring().length / SR;
    this.updateSignal(srcL, srcR, n, now);
    if (this.state === "idle" || n === 0) {
      this.publish();
      return;
    }

    let from = 0;
    if (this.state === "waiting") {
      from = this.loopEnd >= 0 ? this.waitLoopEnd(now, frames) : this.waitThreshold(srcL, srcR, n);
      if (from < 0 || from >= n) {
        this.publish();
        return;
      }
      this.state = "recording";
      this.loopEnd = -1;
    }
    this.append(srcL, srcR, from, n);
    if (this.recorded >= this.limit) this.finish("length");
    this.publish();
  }

  /**
   * Offset in this block where the loop ends, or -1. The sequencer reports a
   * whole tick, so each block only bounds the loop end to a one-tick window;
   * the windows of successive blocks are intersected and the middle is used.
   * A window that does not overlap means the transport moved (tempo,
   * locate) and replaces it. Error: at most half a tick, usually less.
   */
  private waitLoopEnd(now: number, frames: number): number {
    const seq = this.engine.seq.state();
    if (!seq.playing) {
      this.loopEnd = -1;
      if (this.config.thresholdDb <= THRESHOLD_MIN_DB) this.state = "recording";
      return this.state === "recording" ? 0 : -1;
    }
    const tpf = (PPQ * seq.bpm) / (60 * SR);
    const hi = now + (seq.length - seq.tick) / tpf;
    const lo = hi - 1 / tpf;
    if (lo <= this.loopHi && hi >= this.loopLo) {
      this.loopLo = Math.max(lo, this.loopLo);
      this.loopHi = Math.min(hi, this.loopHi);
    } else if (this.loopEnd >= now + frames) {
      // Not due yet, so the transport moved. (When due, a wrap right at the block start already reports the next loop.)
      this.loopLo = lo;
      this.loopHi = hi;
    }
    this.loopEnd = (this.loopLo + this.loopHi) / 2;
    if (this.loopEnd >= now + frames) return -1;
    return Math.max(0, Math.ceil(this.loopEnd - now - 1e-6));
  }

  private waitThreshold(l: Float32Array, r: Float32Array, n: number): number {
    const g = dbToGain(this.config.thresholdDb);
    for (let i = 0; i < n; i++) if (Math.abs(l[i]) >= g || Math.abs(r[i]) >= g) return i;
    return -1;
  }

  private updateSignal(l: Float32Array, r: Float32Array, n: number, now: number): void {
    const g = dbToGain(this.config.thresholdDb);
    for (let i = n - 1; i >= 0; i--) {
      if (Math.abs(l[i]) >= g || Math.abs(r[i]) >= g) {
        this.signalUntil = now + i + SIGNAL_HOLD;
        return;
      }
    }
  }

  private append(l: Float32Array, r: Float32Array, from: number, to: number): void {
    let i = from;
    while (i < to && this.recorded < this.limit) {
      const k = Math.floor(this.recorded / GROW);
      if (k >= this.chunksL.length) {
        const size = Math.min(GROW, this.limit - k * GROW);
        this.chunksL.push(new Float32Array(size));
        this.chunksR.push(new Float32Array(size));
      }
      const at = this.recorded - k * GROW;
      const n = Math.min(to - i, this.chunksL[k].length - at, this.limit - this.recorded);
      this.chunksL[k].set(l.subarray(i, i + n), at);
      this.chunksR[k].set(r.subarray(i, i + n), at);
      this.recorded += n;
      i += n;
    }
  }

  /** Emits the status as a `sampleRec` event when anything shown on screen changed. */
  private publish(): void {
    const s = this.status();
    const key = `${s.state}${s.pad}${s.signal}${s.monitoring}${s.resample}${s.chops}`;
    if (key === this.lastEvent) return;
    this.lastEvent = key;
    this.engine.emit({ type: "sampleRec", ...s });
  }
}

function hasSound(l: Float32Array, r: Float32Array, n: number): boolean {
  for (let i = 0; i < n; i++) if (l[i] !== 0 || r[i] !== 0) return true;
  return false;
}

const installed = new WeakMap<Engine, Recorder>();

/** Attaches a Recorder to an engine (once): command handler, both taps and the status field. */
export function installRecorder(engine: Engine): Recorder {
  const existing = installed.get(engine);
  if (existing) return existing;
  const rec = new Recorder(engine);
  installed.set(engine, rec);
  engine.addCommandHandler((cmd) => rec.handle(cmd));
  engine.addInputTap(rec);
  engine.addCaptureTap(rec);
  engine.recStatus = () => rec.status();
  return rec;
}
