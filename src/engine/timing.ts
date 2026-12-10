// Sequencer settings and the pure timing maths shared by the sequencer, the
// offline renderer and tests; plus the metronome click generator.
import { PPQ, ticksPerBar, type AutoParam, type Division, type Pad, type Project, type Sequence } from "../model.ts";
import { SR } from "./dsp.ts";

export interface SeqConfig {
  bpm: number;
  bpmMode: "seq" | "gbl";
  timeSig: [number, number];
  q: Division;
  /** Time Correct swing, used by Note Repeat. */
  swing: number;
  /** Real-time swing applied to playback relative to Q. */
  rtSwing: number;
  recQuantize: boolean;
  metronome: "off" | "on" | "record";
  metroVolume: number;
  countIn: boolean;
  song: number[];
  /** Emit a "hit"/"click" event per scheduled trigger (afplay fallback). */
  echoHits: boolean;
  /** Frames between what the engine renders and what the player hears; live hits are stamped that much earlier. */
  recOffset: number;
}

export function seqConfigOf(p: Project): Omit<SeqConfig, "echoHits" | "recOffset"> {
  return {
    bpm: p.bpm,
    bpmMode: p.bpmMode,
    timeSig: [p.timeSig[0], p.timeSig[1]],
    q: p.q,
    swing: p.swing,
    rtSwing: p.rtSwing,
    recQuantize: p.recQuantize,
    metronome: p.metronome,
    metroVolume: p.metroVolume,
    countIn: p.countIn,
    song: p.song.slice(),
  };
}

export const DEFAULT_SEQ_CONFIG: SeqConfig = {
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
  song: [],
  echoHits: false,
  recOffset: 0,
};

// ---------------------------------------------------------------------------
// Pure timing helpers (shared with the offline renderer and tests)
// ---------------------------------------------------------------------------

export function ticksPerFrame(bpm: number): number {
  return (Math.max(1, bpm) * PPQ) / (60 * SR);
}

export function sequenceTicks(seq: Sequence, timeSig: [number, number]): number {
  return Math.max(1, seq.bars) * ticksPerBar(timeSig);
}

export function effectiveBpm(cfg: Pick<SeqConfig, "bpm" | "bpmMode">, seq: Sequence | undefined): number {
  return cfg.bpmMode === "seq" && seq ? seq.bpm : cfg.bpm;
}

/** Exact (fractional) frame length of one pass of a sequence. */
export function sequenceFrames(project: Project, index: number): number {
  const seq = project.sequences[index];
  if (!seq) return 0;
  return sequenceTicks(seq, project.timeSig) / ticksPerFrame(effectiveBpm(project, seq));
}

/**
 * Swing as a monotonic warp inside each pair of Q divisions: the off-beat
 * grid point moves from Q to Q·swing/50 and everything between is stretched
 * linearly, so events never reorder. Triplet divisions and a pair cut off by
 * the loop end are not swung.
 */
export function swingTick(t: number, q: number, swing: number, len = Infinity, triplet = false): number {
  if (swing <= 50 || q <= 0 || triplet) return t;
  const pair = 2 * q;
  const base = Math.floor(t / pair) * pair;
  if (base + pair > len) return t;
  const s = ((swing - 50) / 50) * q;
  const ph = t - base;
  return base + (ph < q ? (ph * (q + s)) / q : q + s + ((ph - q) * (q - s)) / q);
}

/** The inverse of `swingTick`: where a hit heard at swung position `t` sits unswung. */
export function unswingTick(t: number, q: number, swing: number, len = Infinity, triplet = false): number {
  if (swing <= 50 || q <= 0 || triplet) return t;
  const pair = 2 * q;
  const base = Math.floor(t / pair) * pair;
  if (base + pair > len) return t;
  const s = ((swing - 50) / 50) * q;
  const ph = t - base;
  return base + (ph < q + s ? (ph * q) / (q + s) : q + ((ph - q - s) * q) / (q - s));
}

/** The pad field an automation parameter drives. */
export function autoField(param: AutoParam): keyof Pad {
  return param === "volume" ? "volumeDb" : param;
}

// ---------------------------------------------------------------------------
// Metronome click: a short decaying sine, synthesised in place.
// ---------------------------------------------------------------------------

const CLICK_FRAMES = Math.round(0.03 * SR);
export const CLICK_HZ = { accent: 1760, beat: 1320 };

export class Click {
  private pos = -1;
  private w = 0;
  private gain = 0;
  private startAt = -1;
  private nextW = 0;
  private nextGain = 0;

  start(offset: number, accent: boolean, gain: number): void {
    this.startAt = offset;
    this.nextW = (2 * Math.PI * (accent ? CLICK_HZ.accent : CLICK_HZ.beat)) / SR;
    this.nextGain = gain * (accent ? 1 : 0.7);
  }

  render(outL: Float32Array, outR: Float32Array, at: number, frames: number, master: number): void {
    if (this.pos < 0 && this.startAt < 0) return;
    for (let i = 0; i < frames; i++) {
      if (i === this.startAt) {
        this.pos = 0;
        this.w = this.nextW;
        this.gain = this.nextGain;
        this.startAt = -1;
      }
      if (this.pos < 0) continue;
      const env = Math.exp((-6 * this.pos) / CLICK_FRAMES);
      const v = this.gain * master * env * Math.sin(this.w * this.pos);
      outL[at + i] += v;
      outR[at + i] += v;
      if (++this.pos >= CLICK_FRAMES) this.pos = -1;
    }
    if (this.startAt >= frames) this.startAt -= frames;
  }
}
