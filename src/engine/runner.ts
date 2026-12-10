// Real-time pacing: renders the engine into the sink so that frames written
// minus frames the sink reports consumed stays near a target lead. Pipe
// back-pressure is never used for pacing; a pipe buffers far too much.
import { BLOCK, type Engine, type EngineEvent, type EngineStatus } from "./engine.ts";
import { SR } from "./dsp.ts";
import { nullSink, type Sink, type SinkKind } from "./sink.ts";

export { BLOCK };
const TICK_MS = 2;
const STATUS_MS = 33;

export interface HostStatus extends EngineStatus {
  sink: SinkKind;
  /** Frames written but not yet consumed by the sink. */
  lead: number;
  leadTarget: number;
  /** Lead plus the device's own buffering, in milliseconds. */
  latencyMs: number;
  sinkError: string | null;
}

export function idleStatus(sink: SinkKind = "null", leadTarget = 1024): HostStatus {
  return {
    frame: 0,
    tick: 0,
    playing: false,
    recording: false,
    countIn: false,
    sequence: 0,
    queued: -1,
    songPos: -1,
    peakL: 0,
    peakR: 0,
    inputPeak: 0,
    activePads: [0, 0, 0, 0],
    voices: 0,
    recall: 0,
    armed: false,
    bpm: 120,
    length: 0,
    noteRepeat: false,
    seqRecall: false,
    cmdId: 0,
    sink,
    lead: 0,
    leadTarget,
    latencyMs: (leadTarget / SR) * 1000,
    sinkError: null,
  };
}

export class Runner {
  private written = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastStatus = 0;
  private l = new Float32Array(BLOCK);
  private r = new Float32Array(BLOCK);
  private sink: Sink;
  readonly engine: Engine;
  private readonly lead: number;
  private readonly publish: (status: HostStatus, events: EngineEvent[]) => void;

  constructor(engine: Engine, sink: Sink, lead: number, publish: (status: HostStatus, events: EngineEvent[]) => void) {
    this.engine = engine;
    this.lead = lead;
    this.publish = publish;
    this.sink = sink;
    sink.onExit((reason) => {
      // Keep the engine running in real time so the UI stays live.
      this.sink = nullSink("none", reason);
      this.written = 0;
    });
  }

  get sinkKind(): SinkKind {
    return this.sink.kind;
  }

  start(): void {
    const loop = () => {
      this.pump();
      this.timer = setTimeout(loop, TICK_MS);
      this.timer.unref?.();
    };
    loop();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Renders until the lead is met, and publishes status at about 30 Hz. */
  pump(): void {
    const consumed = this.sink.consumed();
    // A sink that fell behind (underrun) restarts the count from where it is.
    if (this.written < consumed) this.written = consumed;
    let guard = 0;
    while (this.written - consumed < this.lead && guard++ < 64) this.renderBlock();
    const now = performance.now();
    if (now - this.lastStatus >= STATUS_MS) {
      this.lastStatus = now;
      this.publish(this.status(), this.engine.drain());
    }
  }

  /** Renders exactly `frames` now, regardless of the clock (tests, smoke). */
  renderNow(frames: number): void {
    for (let done = 0; done < frames; done += BLOCK) this.renderBlock(Math.min(BLOCK, frames - done));
    this.publish(this.status(), this.engine.drain());
  }

  status(): HostStatus {
    const lead = Math.max(0, this.written - this.sink.consumed());
    return {
      ...this.engine.status(),
      sink: this.sink.kind,
      lead,
      leadTarget: this.lead,
      latencyMs: ((this.lead + this.sink.deviceFrames) / SR) * 1000,
      sinkError: this.sink.error,
    };
  }

  private renderBlock(frames = BLOCK): void {
    const { l, r } = this;
    this.engine.process(l, r, frames);
    if (this.sink.kind === "native" || this.sink.kind === "ffmpeg") {
      const pcm = new Int16Array(frames * 2);
      for (let i = 0; i < frames; i++) {
        const a = l[i] > 1 ? 1 : l[i] < -1 ? -1 : l[i];
        const b = r[i] > 1 ? 1 : r[i] < -1 ? -1 : r[i];
        pcm[i * 2] = Math.round(a * 32767);
        pcm[i * 2 + 1] = Math.round(b * 32767);
      }
      this.sink.write(Buffer.from(pcm.buffer));
    }
    this.written += frames;
  }
}
