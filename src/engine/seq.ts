// Sequencer: transport, 960 PPQ scheduling, recording, note repeat, metronome
// and automation, run from inside the Engine's block loop. Positions are kept
// as a float anchor (frame, tick) plus a tempo, so an event's frame is always
// computed from the anchor and never from accumulated per-block steps.
import {
  AUTO_PARAMS,
  DIVISIONS,
  divisionTicks,
  PPQ,
  SEQUENCE_COUNT,
  ticksPerBar,
  type AutoEvent,
  type AutoParam,
  type Division,
  type NoteEvent,
  type Pad,
  type Project,
  type Sequence,
  validSequence,
} from "../model.ts";
import type { EngineCommand, EngineEvent, Sequencer, SequencerState, TriggerSink } from "./engine.ts";
import { insertSorted, RecordLog } from "./reclog.ts";
import {
  autoField,
  DEFAULT_SEQ_CONFIG as DEFAULT_CONFIG,
  effectiveBpm,
  seqConfigOf,
  sequenceTicks,
  swingTick,
  ticksPerFrame,
  unswingTick,
  type SeqConfig,
} from "./timing.ts";

const isTriplet = (d: Division) => d.endsWith("T");
const mod = (v: number, n: number) => ((v % n) + n) % n;

function cloneSequence(s: Sequence): Sequence {
  return { bars: s.bars, bpm: s.bpm, events: s.events.slice(), automation: s.automation.slice() };
}

/** What the sequencer needs from the engine it runs in. */
export interface SeqHost {
  readonly pads: Pad[];
  bpm: number;
  /** The next frame the engine will render. */
  readonly currentFrame: number;
  emit(event: EngineEvent): void;
}

interface Scheduled {
  eff: number;
  ev: NoteEvent;
}
interface Repeat {
  vel: number;
  slice: number | undefined;
  /** Next grid index to fire. */
  next: number;
  /** Fire grid index 0 after the next wrap? False when the press already took it. */
  skipZero: boolean;
  /** Frame the free-running repeat (transport stopped) counts from. */
  freeFrame: number;
}
interface HeldNote {
  ev: NoteEvent;
  seq: number;
  at: number;
  /** Pass the note was heard in; it may replay once that pass is over. */
  pass: number;
}
/** Where a live hit landed, judged at the frame the player heard it. */
interface Heard {
  tick: number;
  seq: number;
  len: number;
  /** Heard in the pass the sequencer is playing now (not just before a wrap or the end of a count-in). */
  now: boolean;
}


export class Seq implements Sequencer {
  private cfg: SeqConfig = { ...DEFAULT_CONFIG, timeSig: [4, 4], song: [] };
  private seqs: Sequence[] = [];
  private readonly host: SeqHost;

  /** `id` of the last transport command applied, echoed in the status. */
  private lastId = 0;
  private playing = false;
  private recording = false;
  private armed = false;
  private counting = false;
  private countEnd = 0;
  private cur = 0;
  private queued = -1;
  private songPos = -1;
  private once = false;
  private pos = 0;

  private anchorFrame = 0;
  private anchorTick = 0;
  private tpf = ticksPerFrame(120);
  private elapsedBase = 0;

  private sched: Scheduled[] | null = null;
  private autoSched: AutoEvent[] | null = null;
  /** Events recorded during the current pass; they sound from the next pass on. */
  private fresh = new Set<object>();
  /** Events recorded at the next pass's downbeat; they join `fresh` at the wrap. */
  private carry = new Set<object>();
  private pass = 0;
  /** The boundary just crossed (wrap or end of count-in), for hits heard before it. */
  private prev: { seq: number; len: number; endTick: number; tpf: number; frame: number } | null = null;
  private log = new RecordLog();
  private offs: { pad: number; frame: number }[] = [];
  private held = new Map<number, HeldNote>();
  private repeatOn = false;
  private repeatDiv: Division = "1/16";
  private repeats = new Map<number, Repeat>();
  private erasing = new Set<number>();
  private liveNow: NoteEvent[] = [];
  private liveLast: NoteEvent[] = [];
  private liveSeq = 0;
  /** Static pad values replaced by automation playback, restored on stop. */
  private base = new Map<string, { pad: number; field: keyof Pad; value: unknown }>();

  constructor(host: SeqHost) {
    this.host = host;
  }

  get metroVolume(): number {
    return this.cfg.metroVolume;
  }

  // ---- mirror ----

  setProject(p: Project): void {
    this.seqs = p.sequences.map(cloneSequence);
    this.log.clear();
    const { echoHits, recOffset } = this.cfg;
    this.cfg = { ...seqConfigOf(p), echoHits, recOffset };
    this.base.clear();
    this.invalidate();
    this.retempo();
  }

  setGlobalBpm(bpm: number): void {
    if (!Number.isFinite(bpm)) return;
    this.cfg.bpm = Math.min(300, Math.max(1, bpm));
    this.retempo();
  }

  /** A pad edit from the UI replaces any automated value it touches. */
  padChanged(pad: number, params: Partial<Pad>): void {
    for (const key of Object.keys(params)) this.base.delete(`${pad}:${key}`);
  }

  handle(cmd: EngineCommand): boolean {
    const c = cmd as Record<string, unknown> & { type: string };
    if (typeof c.id === "number" && c.type !== "seqConfig" && c.type !== "setSequence") this.lastId = c.id;
    switch (c.type) {
      case "seqConfig":
        this.configure(c as Partial<SeqConfig>);
        return true;
      case "setSequence": {
        const index = c.index as number;
        if (!Number.isInteger(index) || index < 0 || index >= SEQUENCE_COUNT || typeof c.sequence !== "object" || !c.sequence) return true;
        this.seqs[index] = this.log.merge(index, validSequence(c.sequence, this.cfg.timeSig), c.seen);
        if (index === this.cur) {
          this.invalidate();
          this.retempo();
        }
        return true;
      }
      case "play":
        if (typeof c.sequence === "number") this.select(c.sequence, true);
        this.songPos = -1;
        this.once = c.once === true;
        this.start(c.continue === true ? this.pos : 0);
        return true;
      case "playSong": {
        const song = this.cfg.song;
        if (song.length === 0) return true;
        this.songPos = Math.min(Math.max(0, (c.from as number) ?? 0), song.length - 1);
        this.once = c.once === true;
        this.queued = -1;
        this.select(song[this.songPos], true);
        this.start(0);
        return true;
      }
      case "stop":
        this.stop();
        return true;
      case "record":
        this.record(typeof c.on === "boolean" ? c.on : undefined);
        return true;
      case "selectSequence":
        this.select(c.index as number, false);
        return true;
      case "locate":
        this.locate(c.tick as number | undefined, c.delta as number | undefined);
        return true;
      case "noteRepeat":
        this.repeatOn = c.on === true;
        if (DIVISIONS.includes(c.division as Division)) this.repeatDiv = c.division as Division;
        if (!this.repeatOn) this.repeats.clear();
        return true;
      case "eraseHold":
        if (!Number.isInteger(c.pad)) return true;
        if (c.on === true) this.erasing.add(c.pad as number);
        else this.erasing.delete(c.pad as number);
        return true;
      case "automate":
        this.automate(c.pad as number, c.param as AutoParam, c.value as number);
        return true;
      case "seqRecall":
        this.recall();
        return true;
      default:
        return false;
    }
  }

  private configure(c: Partial<SeqConfig>): void {
    const before = this.cfg;
    const next: SeqConfig = { ...before };
    for (const key of Object.keys(DEFAULT_CONFIG) as (keyof SeqConfig)[]) {
      const value = c[key];
      if (value === undefined || typeof value !== typeof DEFAULT_CONFIG[key]) continue;
      if (typeof value === "number" && !Number.isFinite(value)) continue;
      (next as unknown as Record<string, unknown>)[key] = value;
    }
    const ts = c.timeSig;
    if (Array.isArray(ts) && ts[0] >= 1 && [2, 4, 8, 16].includes(ts[1])) next.timeSig = [Math.round(ts[0]), ts[1]];
    else next.timeSig = before.timeSig;
    next.song = Array.isArray(c.song) ? c.song.filter((s) => Number.isInteger(s) && s >= 0 && s < SEQUENCE_COUNT) : before.song;
    next.bpm = Math.min(300, Math.max(1, next.bpm));
    this.cfg = next;
    if (next.q !== before.q || next.rtSwing !== before.rtSwing || next.timeSig[0] !== before.timeSig[0] || next.timeSig[1] !== before.timeSig[1]) {
      this.invalidate();
    }
    if (this.songPos >= next.song.length) this.songPos = next.song.length > 0 ? next.song.length - 1 : -1;
    this.retempo();
  }

  // ---- transport ----

  private length(): number {
    const seq = this.seqs[this.cur];
    return seq ? sequenceTicks(seq, this.cfg.timeSig) : ticksPerBar(this.cfg.timeSig);
  }
  private tickAt(frame: number): number {
    return this.anchorTick + (frame - this.anchorFrame) * this.tpf;
  }
  private frameAt(tick: number): number {
    return this.anchorFrame + (tick - this.anchorTick) / this.tpf;
  }
  private invalidate(): void {
    this.sched = null;
    this.autoSched = null;
  }

  /** Applies the effective tempo; while playing, re-anchors at the next frame. */
  private retempo(): void {
    const bpm = effectiveBpm(this.cfg, this.seqs[this.cur]);
    const tpf = ticksPerFrame(bpm);
    if (this.playing && tpf !== this.tpf) {
      const now = this.host.currentFrame;
      this.anchorTick = this.tickAt(now);
      this.anchorFrame = now;
    }
    this.tpf = tpf;
    this.host.bpm = bpm;
  }

  private select(index: number, force: boolean): void {
    if (!Number.isInteger(index) || index < 0 || index >= Math.max(1, this.seqs.length)) return;
    if (this.playing && !force) {
      if (this.songPos < 0) this.queued = index === this.cur ? -1 : index;
      return;
    }
    if (index !== this.cur) {
      this.cur = index;
      this.pos = 0;
      this.invalidate();
    }
    this.queued = -1;
    this.retempo();
  }

  private start(tick: number): void {
    const now = this.host.currentFrame;
    this.retempo();
    const len = this.length();
    this.playing = true;
    this.anchorFrame = now;
    this.anchorTick = mod(tick, len);
    this.elapsedBase = 0;
    this.counting = false;
    this.recording = false;
    if (this.armed) {
      this.armed = false;
      if (this.cfg.countIn) {
        this.counting = true;
        this.countEnd = this.anchorTick;
        this.anchorTick -= ticksPerBar(this.cfg.timeSig);
      } else this.recording = true;
    }
    this.fresh.clear();
    this.carry.clear();
    this.prev = null;
    this.liveNow = [];
    this.liveLast = [];
    this.liveSeq = this.cur;
    const t = this.counting ? this.countEnd : this.anchorTick;
    const div = divisionTicks(this.repeatDiv);
    for (const r of this.repeats.values()) {
      r.next = Math.ceil(t / div);
      r.skipZero = false;
    }
  }

  private stop(): void {
    const now = this.host.currentFrame;
    if (this.playing) {
      this.finishHeld(now);
      this.pos = this.counting ? this.countEnd : mod(Math.floor(this.tickAt(now)), this.length());
    }
    this.playing = false;
    this.recording = false;
    this.armed = false;
    this.counting = false;
    this.songPos = -1;
    this.queued = -1;
    for (const off of this.offs) off.frame = -Infinity;
    for (const b of this.base.values()) (this.host.pads[b.pad] as unknown as Record<string, unknown>)[b.field] = b.value;
    this.base.clear();
    for (const r of this.repeats.values()) {
      r.freeFrame = now;
      r.next = 1;
    }
  }

  private record(on: boolean | undefined): void {
    const active = this.recording || this.counting || this.armed;
    const want = on ?? !active;
    if (!this.playing) {
      this.armed = want;
      return;
    }
    if (want) {
      if (!this.counting) this.recording = true;
      return;
    }
    const now = this.host.currentFrame;
    this.finishHeld(now);
    this.recording = false;
    if (this.counting) {
      this.counting = false;
      this.anchorTick = this.countEnd;
      this.anchorFrame = now;
      this.prev = null;
    }
  }

  private locate(tick: number | undefined, delta: number | undefined): void {
    if (!Number.isFinite(tick ?? 0) || !Number.isFinite(delta ?? 0)) return;
    const len = this.length();
    if (!this.playing) {
      this.pos = mod(Math.round(tick ?? this.pos + (delta ?? 0)), len);
      return;
    }
    if (this.counting) return;
    const now = this.host.currentFrame;
    const target = mod(tick ?? this.tickAt(now) + (delta ?? 0), len);
    this.anchorTick = target;
    this.anchorFrame = now;
    this.prev = null;
  }

  // ---- live input ----

  /** Position of what the player is hearing now, or null during count-in / stopped. */
  private heard(): Heard | null {
    if (!this.playing || this.counting) return null;
    const at = this.host.currentFrame - this.cfg.recOffset;
    const p = this.prev;
    if (p && at < p.frame) {
      const tick = mod(p.endTick - (p.frame - at) * p.tpf, p.len);
      return { tick: this.straight(tick, p.len), seq: p.seq, len: p.len, now: false };
    }
    const len = this.length();
    return { tick: this.straight(mod(this.tickAt(at), len), len), seq: this.cur, len, now: true };
  }
  /** A live hit's tick with RT swing taken out, so playback (which swings again) puts it where it was played. */
  private straight(t: number, len: number): number {
    return unswingTick(t, divisionTicks(this.cfg.q), this.cfg.rtSwing, len, isTriplet(this.cfg.q));
  }
  private elapsedNow(): number {
    return this.elapsedBase + this.tickAt(this.host.currentFrame);
  }

  padDown(pad: number, vel: number, slice: number | undefined): void {
    if (this.repeatOn) this.startRepeat(pad, vel, slice);
    const h = this.heard();
    if (!h) return;
    if (!this.recording) {
      this.liveNow.push(note(h.tick, pad, vel, slice));
      return;
    }
    if (this.repeatOn) return;
    const q = this.cfg.recQuantize ? divisionTicks(this.cfg.q) : 1;
    this.recordAt(h, Math.round(h.tick / q) * q, pad, vel, slice, true);
  }

  padUp(pad: number): void {
    this.repeats.delete(pad);
    const held = this.held.get(pad);
    if (held) this.finishNote(held, this.elapsedNow());
  }

  /**
   * Records a live hit at `tick` (already rounded) of the pass it was heard in.
   * Rounded up to the loop end it belongs to the next downbeat; when that
   * downbeat is still ahead the sequencer must not play it on top of the hit.
   */
  private recordAt(h: Heard, tick: number, pad: number, vel: number, slice: number | undefined, live: boolean): void {
    if (tick < h.len) {
      this.recordNote(h.seq, tick, pad, vel, slice, live, h.now ? this.fresh : null, h.now ? this.pass : this.pass - 1);
    } else if (h.now) this.recordNote(this.cur, 0, pad, vel, slice, live, this.carry, this.pass + 1);
    else this.recordNote(this.cur, 0, pad, vel, slice, live, this.fresh, this.pass);
  }

  private recordNote(
    index: number,
    tick: number,
    pad: number,
    vel: number,
    slice: number | undefined,
    live: boolean,
    hold: Set<object> | null,
    pass: number,
  ): void {
    const ev = note(tick, pad, vel, slice);
    const seq = this.seqs[index];
    if (!seq) return;
    insertSorted(seq.events, ev);
    hold?.add(ev);
    if (index === this.cur) this.sched = null;
    if (live && this.host.pads[pad]?.noteOn) {
      const prev = this.held.get(pad);
      if (prev) this.finishNote(prev, this.elapsedNow());
      this.fresh.add(ev);
      this.held.set(pad, { ev, seq: index, at: this.elapsedNow(), pass });
      return;
    }
    this.emitNote(index, ev);
  }

  private finishNote(h: HeldNote, elapsed: number): void {
    this.held.delete(h.ev.pad);
    const seq = this.seqs[h.seq];
    const len = seq ? sequenceTicks(seq, this.cfg.timeSig) : this.length();
    h.ev.dur = Math.max(1, Math.min(len, Math.round(elapsed - h.at)));
    if (seq && !seq.events.includes(h.ev)) insertSorted(seq.events, h.ev);
    if (h.pass !== this.pass) this.fresh.delete(h.ev);
    if (h.seq === this.cur) this.sched = null;
    this.emitNote(h.seq, h.ev);
  }

  private finishHeld(frame: number): void {
    const elapsed = this.elapsedBase + this.tickAt(frame);
    for (const h of [...this.held.values()]) this.finishNote(h, elapsed);
  }

  private emitNote(seq: number, ev: NoteEvent): void {
    const n = this.log.add(seq, { note: ev });
    this.host.emit({
      type: "note",
      seq,
      tick: ev.tick,
      pad: ev.pad,
      vel: ev.vel,
      dur: ev.dur,
      ...(ev.slice === undefined ? {} : { slice: ev.slice }),
      n,
    });
  }

  private startRepeat(pad: number, vel: number, slice: number | undefined): void {
    const div = divisionTicks(this.repeatDiv);
    const r: Repeat = { vel, slice, next: 1, skipZero: false, freeFrame: this.host.currentFrame };
    const h = this.heard();
    if (h) {
      const k0 = Math.round(h.tick / div);
      if (!h.now) r.next = Math.ceil(this.tickAt(this.host.currentFrame) / div);
      else if (k0 * div >= h.len) {
        r.next = Number.MAX_SAFE_INTEGER;
        r.skipZero = true;
      } else r.next = k0 + 1;
      if (this.recording) this.recordAt(h, k0 * div, pad, vel, slice, false);
    }
    this.repeats.set(pad, r);
  }

  private automate(pad: number, param: AutoParam, value: number): void {
    const h = this.heard();
    if (!h || !this.recording || !Number.isFinite(value) || !this.host.pads[pad] || !AUTO_PARAMS.includes(param)) return;
    const seq = this.seqs[h.seq];
    if (!seq) return;
    const ev: AutoEvent = { tick: Math.round(h.tick) % h.len, pad, param, value };
    insertSorted(seq.automation, ev);
    if (h.now) this.fresh.add(ev);
    if (h.seq === this.cur) this.autoSched = null;
    this.base.delete(`${pad}:${autoField(param)}`);
    const n = this.log.add(h.seq, { auto: ev });
    this.host.emit({ type: "auto", seq: h.seq, tick: ev.tick, pad, param, value, n });
  }

  private recall(): void {
    const take = this.liveLast.length > 0 ? this.liveLast : this.liveNow;
    const seq = this.seqs[this.liveSeq];
    if (take.length === 0 || !seq) return;
    const len = sequenceTicks(seq, this.cfg.timeSig);
    const q = divisionTicks(this.cfg.q);
    for (const hit of take) {
      const tick = mod(this.cfg.recQuantize ? Math.round(hit.tick / q) * q : Math.round(hit.tick), len);
      const ev = { ...hit, tick };
      insertSorted(seq.events, ev);
      if (take === this.liveNow) this.fresh.add(ev);
      this.emitNote(this.liveSeq, ev);
    }
    if (this.liveSeq === this.cur) this.sched = null;
    take.length = 0;
  }

  // ---- block ----

  state(): SequencerState {
    let tick = this.pos;
    if (this.playing) tick = this.counting ? this.countEnd : mod(Math.floor(this.tickAt(this.host.currentFrame) + 1e-6), this.length());
    return {
      tick,
      playing: this.playing,
      recording: this.recording,
      countIn: this.counting,
      sequence: this.cur,
      queued: this.queued,
      songPos: this.songPos,
      armed: this.armed,
      bpm: this.host.bpm,
      length: this.length(),
      noteRepeat: this.repeatOn,
      seqRecall: this.liveLast.length > 0 || this.liveNow.length > 0,
      cmdId: this.lastId,
    };
  }

  block(start: number, frames: number, out: TriggerSink): void {
    const end = start + frames;
    if (this.offs.length > 0) this.flushOffs(start, end, out);
    if (!this.playing) {
      if (this.repeats.size > 0) this.freeRepeat(start, end, out);
      return;
    }
    let f = start;
    for (let guard = 0; guard < 64; guard++) {
      const len = this.length();
      const tA = this.tickAt(f);
      const tEnd = this.tickAt(end);
      const boundary = this.counting ? this.countEnd : len;
      const tB = Math.min(tEnd, boundary);
      if (tB > tA) this.segment(tA, tB, start, frames, out);
      if (tEnd < boundary) return;
      const at = Math.max(f, this.frameAt(boundary));
      if (this.counting) {
        this.counting = false;
        this.recording = true;
        this.prev = { seq: this.cur, len, endTick: this.countEnd, tpf: this.tpf, frame: at };
        const div = divisionTicks(this.repeatDiv);
        for (const r of this.repeats.values()) {
          r.next = Math.ceil(this.countEnd / div);
          r.skipZero = false;
        }
        f = at;
        continue;
      }
      if (!this.wrap(at)) return;
      f = at;
    }
  }

  private flushOffs(start: number, end: number, out: TriggerSink): void {
    let keep = 0;
    for (const off of this.offs) {
      if (off.frame < end) out.padUp(Math.max(0, Math.ceil(off.frame - start - 1e-6)), off.pad);
      else this.offs[keep++] = off;
    }
    this.offs.length = keep;
  }

  private offset(tick: number, start: number): number {
    return Math.max(0, Math.ceil(this.frameAt(tick) - start - 1e-6));
  }

  private clickOn(): boolean {
    const m = this.cfg.metronome;
    return this.counting || m === "on" || (m === "record" && this.recording);
  }

  private schedule(): Scheduled[] {
    if (this.sched) return this.sched;
    const seq = this.seqs[this.cur];
    const len = this.length();
    const q = divisionTicks(this.cfg.q);
    const trip = isTriplet(this.cfg.q);
    const out: Scheduled[] = [];
    for (const ev of seq?.events ?? []) {
      if (ev.tick < len) out.push({ eff: swingTick(ev.tick, q, this.cfg.rtSwing, len, trip), ev });
    }
    out.sort((a, b) => a.eff - b.eff);
    this.sched = out;
    return out;
  }

  private autoSchedule(): AutoEvent[] {
    if (this.autoSched) return this.autoSched;
    const len = this.length();
    this.autoSched = (this.seqs[this.cur]?.automation ?? []).filter((a) => a.tick < len).sort((a, b) => a.tick - b.tick);
    return this.autoSched;
  }

  private segment(tA: number, tB: number, start: number, frames: number, out: TriggerSink): void {
    const end = start + frames;
    if (this.clickOn() && out.click) {
      const beat = (PPQ * 4) / this.cfg.timeSig[1];
      const bar = ticksPerBar(this.cfg.timeSig);
      const gain = this.cfg.metroVolume;
      for (let k = Math.ceil(tA / beat - 1e-9); k * beat < tB; k++) {
        const t = k * beat;
        const accent = mod(Math.round(t), bar) === 0;
        out.click(this.offset(t, start), accent, gain);
        if (this.cfg.echoHits) this.host.emit({ type: "click", accent });
      }
    }
    if (this.counting) return;

    if (out.param) {
      for (const a of this.autoSchedule()) {
        if (a.tick < tA) continue;
        if (a.tick >= tB) break;
        if (this.fresh.has(a)) continue;
        const field = autoField(a.param);
        const key = `${a.pad}:${field}`;
        const pad = this.host.pads[a.pad];
        if (!pad) continue;
        if (!this.base.has(key)) this.base.set(key, { pad: a.pad, field, value: pad[field] });
        out.param(this.offset(a.tick, start), a.pad, a.param, a.value);
      }
    }

    if (this.erasing.size > 0) this.eraseRange(tA, tB);

    const sched = this.schedule();
    let lo = 0;
    let hi = sched.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sched[mid].eff < tA) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < sched.length && sched[i].eff < tB; i++) {
      const { eff, ev } = sched[i];
      if (this.fresh.has(ev)) continue;
      this.fire(this.offset(eff, start), ev.pad, ev.vel, ev.slice, out);
      if (this.host.pads[ev.pad]?.noteOn) {
        const offFrame = this.frameAt(eff) + ev.dur / this.tpf;
        if (offFrame < end) out.padUp(Math.max(0, Math.ceil(offFrame - start - 1e-6)), ev.pad);
        else this.offs.push({ pad: ev.pad, frame: offFrame });
      }
    }

    if (this.repeats.size > 0) this.playRepeat(tA, tB, start, out);
  }

  private fire(offset: number, pad: number, vel: number, slice: number | undefined, out: TriggerSink): void {
    out.padDown(offset, pad, vel, slice);
    if (this.cfg.echoHits) this.host.emit({ type: "hit", pad, vel, ...(slice === undefined ? {} : { slice }) });
  }

  private eraseRange(tA: number, tB: number): void {
    const seq = this.seqs[this.cur];
    if (!seq) return;
    const removed = new Map<number, number[]>();
    seq.events = seq.events.filter((e) => {
      if (!this.erasing.has(e.pad) || e.tick < Math.floor(tA) || e.tick >= tB) return true;
      const list = removed.get(e.pad) ?? [];
      list.push(e.tick);
      removed.set(e.pad, list);
      return false;
    });
    if (removed.size === 0) return;
    this.sched = null;
    for (const [pad, ticks] of removed) {
      const n = this.log.add(this.cur, { erase: { pad, ticks } });
      this.host.emit({ type: "erase", seq: this.cur, pad, ticks, n });
    }
  }

  private playRepeat(tA: number, tB: number, start: number, out: TriggerSink): void {
    const div = divisionTicks(this.repeatDiv);
    const len = this.length();
    const trip = isTriplet(this.repeatDiv);
    // While recording, a grid point already in the sequence plays from it: repeating it would double the hit.
    const seq = this.recording ? this.seqs[this.cur] : undefined;
    for (const [pad, r] of this.repeats) {
      for (; r.next * div < len; r.next++) {
        const g = r.next * div;
        const eff = swingTick(g, div, this.cfg.swing, len, trip);
        if (eff >= tB) break;
        if (eff < tA) continue;
        if (seq?.events.some((e) => e.pad === pad && e.tick === g && !this.fresh.has(e))) continue;
        this.fire(this.offset(eff, start), pad, r.vel, r.slice, out);
        if (this.recording) this.recordNote(this.cur, g, pad, r.vel, r.slice, false, this.fresh, this.pass);
      }
    }
  }

  private freeRepeat(start: number, end: number, out: TriggerSink): void {
    const div = divisionTicks(this.repeatDiv);
    const trip = isTriplet(this.repeatDiv);
    for (const [pad, r] of this.repeats) {
      for (;; r.next++) {
        const x = r.freeFrame + swingTick(r.next * div, div, this.cfg.swing, Infinity, trip) / this.tpf;
        if (x >= end) break;
        if (x >= start) this.fire(Math.max(0, Math.ceil(x - start - 1e-6)), pad, r.vel, r.slice, out);
      }
    }
  }

  /** Loop end at `frame`: overdub continues, queued sequences and songs advance. False if playback stopped. */
  private wrap(frame: number): boolean {
    const len = this.length();
    this.prev = { seq: this.cur, len, endTick: len, tpf: this.tpf, frame };
    this.elapsedBase += len;
    this.pass++;
    this.fresh = this.carry;
    this.carry = new Set();
    for (const h of this.held.values()) this.fresh.add(h.ev);
    this.liveLast = this.liveNow;
    this.liveNow = [];
    let next = this.cur;
    const song = this.cfg.song;
    if (this.songPos >= 0 && song.length > 0) {
      this.songPos++;
      if (this.songPos >= song.length) {
        if (this.once) return this.endAt(frame);
        this.songPos = 0;
      }
      next = song[this.songPos];
    } else if (this.queued >= 0) {
      next = this.queued;
      this.queued = -1;
    } else if (this.once) return this.endAt(frame);
    if (next !== this.cur) {
      this.cur = next;
      this.liveSeq = next;
      this.liveLast = [];
      this.invalidate();
    }
    this.anchorTick = 0;
    this.anchorFrame = frame;
    const bpm = effectiveBpm(this.cfg, this.seqs[this.cur]);
    this.tpf = ticksPerFrame(bpm);
    this.host.bpm = bpm;
    for (const r of this.repeats.values()) {
      r.next = r.skipZero ? 1 : 0;
      r.skipZero = false;
    }
    return true;
  }

  private endAt(frame: number): false {
    this.finishHeld(frame);
    this.playing = false;
    this.recording = false;
    this.songPos = -1;
    this.pos = 0;
    return false;
  }
}

function note(tick: number, pad: number, vel: number, slice: number | undefined): NoteEvent {
  const ev: NoteEvent = { tick, pad, vel, dur: PPQ / 4 };
  if (slice !== undefined && slice >= 0) ev.slice = slice;
  return ev;
}
