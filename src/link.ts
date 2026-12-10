// The app's connection to the audio engine: starts the host, loads library
// samples into it, mirrors project edits as engine commands, and falls back
// to one afplay per hit when no sink can start.
import type { ChildProcess } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { decodeFile, readWav, type Audio } from "./audiofile.ts";
import { playFile, triggerSample, type PadSound } from "./audio.ts";
import type { EngineCommand, EngineEvent } from "./engine/engine.ts";
import { EngineHost, type HostOptions, type HostStatus } from "./engine/host.ts";
import { exportSong, renderInWorker, type Progress, type RenderOptions, type RenderResult } from "./engine/render.ts";
import { recConfigOf, type RecStop } from "./engine/record.ts";
import { seqConfigOf } from "./engine/timing.ts";
import { SR } from "./engine/dsp.ts";
import {
  dbToGain,
  knobDefaults,
  PAD_COUNT,
  PADS_PER_BANK,
  velocityGain,
  type AutoEvent,
  type AutoParam,
  type Division,
  type NoteEvent,
  type Pad,
  type Project,
} from "./model.ts";
import { envInt } from "./proc.ts";
import { loadWav, type Sample } from "./wav.ts";

/** Free Sample Record takes stop here unless raised. */
const MAX_REC_SECONDS = envInt("TERM_MPC_MAX_REC_SEC", 30);

export interface LinkOptions extends HostOptions {
  /** Project files' relative paths resolve against this directory. */
  root: string;
  onChange?: () => void;
}

/** What the engine needs to hear about, besides pads and sequences. */
function kitKey(p: Project): string {
  return JSON.stringify([p.mainVolume, p.kitVolumeDb, p.fullLevel, p.sixteenLevels, p.knobFx.on, p.knobFx.bypass]);
}

/** Effect state the engine reported back (its own events), not what the UI asked for. */
export interface FxEcho {
  padFx: { engaged: number[]; active: number[]; latched: number[]; latch: boolean };
  /** Flex Beat pad running (0 = Empty). */
  flexPad: number;
  /** Knob FX the engine last loaded, and how many loads it has confirmed. */
  knobFx: string;
  knobLoads: number;
}

type FxSent = Pick<Project, "knobFx" | "padFx" | "flexBeat" | "compressor">;
const fxCopy = (p: FxSent): FxSent => structuredClone({ knobFx: p.knobFx, padFx: p.padFx, flexBeat: p.flexBeat, compressor: p.compressor });
const ints = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : []);

function insertByTick<T extends { tick: number }>(list: T[], item: T): void {
  let at = list.length;
  while (at > 0 && list[at - 1].tick > item.tick) at--;
  list.splice(at, 0, item);
}

/**
 * Applies what the engine recorded (notes, automation, erases) to the
 * project. Returns the indices of the sequences that changed.
 */
export function applyEngineEvents(project: Project, events: EngineEvent[]): Set<number> {
  const changed = new Set<number>();
  for (const ev of events) {
    if (ev.type === "note") {
      const e = ev as Extract<EngineEvent, { type: "note" }>;
      const seq = project.sequences[e.seq];
      if (!seq) continue;
      const note: NoteEvent = { tick: e.tick, pad: e.pad, vel: e.vel, dur: e.dur };
      if (e.slice !== undefined) note.slice = e.slice;
      insertByTick(seq.events, note);
      changed.add(e.seq);
    } else if (ev.type === "auto") {
      const e = ev as Extract<EngineEvent, { type: "auto" }>;
      const seq = project.sequences[e.seq];
      if (!seq) continue;
      const auto: AutoEvent = { tick: e.tick, pad: e.pad, param: e.param as AutoParam, value: e.value };
      insertByTick(seq.automation, auto);
      changed.add(e.seq);
    } else if (ev.type === "erase") {
      const e = ev as Extract<EngineEvent, { type: "erase" }>;
      const seq = project.sequences[e.seq];
      if (!seq) continue;
      const ticks = new Set(e.ticks);
      seq.events = seq.events.filter((n) => n.pad !== e.pad || !ticks.has(n.tick));
      changed.add(e.seq);
    }
  }
  return changed;
}

export class EngineLink {
  host: EngineHost | null = null;
  /** Display copies (peaks for the waveform), by library id. */
  readonly display = new Map<string, Sample>();
  private loaded = new Set<string>();
  private loading = new Set<string>();
  private padKeys: string[] = [];
  private seqKeys: string[] = [];
  /** Serial of the last recorded edit applied from the engine, sent with each sequence. */
  private seen = 0;
  private kit = "";
  private transportKey = "";
  /** Effect settings as last sent to the engine. */
  private fxSent: FxSent | null = null;
  readonly fxEcho: FxEcho = { padFx: { engaged: [], active: [], latched: [], latch: false }, flexPad: 0, knobFx: "", knobLoads: 0 };
  private recOffset = -1;
  private recKey = "";
  private recFocus = false;
  /** The project the last sync saw; drained engine events are applied to it. */
  private project: Project | null = null;
  /** Decoded audio by library id, for offline renders. */
  readonly buffers = new Map<string, Audio>();
  private held = new Map<number, ChildProcess>();
  private root: string;
  private onChange: () => void;
  /** Told when a sample file cannot be decoded. */
  onError: (message: string) => void = () => {};
  /** A metronome click the engine could not play itself (afplay fallback). */
  onClick: (accent: boolean) => void = () => {};
  lastError: string | null = null;

  constructor(opts: LinkOptions) {
    this.root = opts.root;
    this.onChange = opts.onChange ?? (() => {});
  }

  async start(opts: HostOptions = {}): Promise<void> {
    this.host = await EngineHost.start(opts);
    this.seen = 0;
    this.host.onEvents((events) => this.applyEvents(events));
    let transport = "";
    this.host.onStatus((status) => {
      const key = `${status.playing}${status.recording}${status.armed}${status.countIn}${status.sequence}${status.queued}${status.songPos}`;
      if (key !== transport) {
        transport = key;
        this.onChange();
      }
      const frames = Math.round((status.latencyMs / 1000) * SR);
      const heard = status.sink === "native" || status.sink === "ffmpeg";
      if (heard && frames !== this.recOffset) {
        this.recOffset = frames;
        this.host?.send({ type: "seqConfig", recOffset: frames });
      }
    });
  }

  /** Recorded notes, automation and erases from the engine go into the synced project. */
  applyEvents(events: EngineEvent[]): void {
    const project = this.project;
    if (!project) return;
    if (this.fallback) {
      for (const ev of events) {
        if (ev.type === "hit") {
          const e = ev as Extract<EngineEvent, { type: "hit" }>;
          this.afplayHit(project, e.pad, e.vel, e.slice);
        } else if (ev.type === "click") this.onClick((ev as { accent: boolean }).accent);
      }
    }
    for (const ev of events) {
      const n = (ev as { n?: unknown }).n;
      if (typeof n === "number" && n > this.seen) this.seen = n;
    }
    if (this.applyFxEvents(project, events)) this.onChange();
    const changed = applyEngineEvents(project, events);
    // The engine already has these edits: record them as sent so they are not echoed back.
    for (const index of changed) this.seqKeys[index] = JSON.stringify(project.sequences[index]);
    if (changed.size > 0) this.onChange();
  }

  /** True when every hit goes through afplay instead of the engine. */
  get fallback(): boolean {
    return this.host === null || this.host.silent;
  }

  get status(): HostStatus | null {
    return this.host?.status ?? null;
  }

  resolve(path: string): string {
    return isAbsolute(path) ? path : join(this.root, path);
  }

  /** The display sample for a library id, read on first use. */
  sample(project: Project, id: string | null): Sample | undefined {
    if (!id) return undefined;
    const cached = this.display.get(id);
    if (cached) return cached;
    const entry = project.library.find((e) => e.id === id);
    if (!entry) return undefined;
    const s = loadWav(this.resolve(entry.path));
    if (s) this.display.set(id, s);
    return s ?? undefined;
  }

  /** Forgets a library id so its file is read again (it was re-recorded). */
  forget(id: string): void {
    this.display.delete(id);
    if (this.loaded.delete(id)) this.host?.send({ type: "freeSample", id });
  }

  /** Drops every loaded sample and resends the whole project on the next sync (a file was reloaded). */
  reset(): void {
    for (const id of this.loaded) this.host?.send({ type: "freeSample", id });
    this.loaded.clear();
    this.display.clear();
    this.buffers.clear();
    this.padKeys = [];
  }

  /** Brings the engine up to date with the project. Cheap when nothing changed. */
  sync(project: Project): void {
    this.project = project;
    this.loadSamples(project);
    const host = this.host;
    if (!host) return;
    const kit = kitKey(project);
    const transport = JSON.stringify([seqConfigOf(project), this.fallback]);
    if (this.padKeys.length === 0) {
      host.send({ type: "setProject", project });
      host.send({ type: "seqConfig", echoHits: this.fallback });
      this.padKeys = project.pads.map((p) => JSON.stringify(p));
      this.seqKeys = project.sequences.map((s) => JSON.stringify(s));
      this.kit = kit;
      this.transportKey = transport;
      this.fxSent = fxCopy(project);
      this.sendRecConfig(project, true);
      return;
    }
    this.sendRecConfig(project, false);
    project.sequences.forEach((seq, i) => {
      const key = JSON.stringify(seq);
      if (key === this.seqKeys[i]) return;
      this.seqKeys[i] = key;
      host.send({ type: "setSequence", index: i, sequence: seq, seen: this.seen });
    });
    if (transport !== this.transportKey) {
      this.transportKey = transport;
      host.send({ type: "seqConfig", ...seqConfigOf(project), echoHits: this.fallback });
    }
    project.pads.forEach((pad, i) => {
      const key = JSON.stringify(pad);
      if (key === this.padKeys[i]) return;
      this.padKeys[i] = key;
      host.send({ type: "setPad", pad: i, params: pad });
    });
    const kitChanged = kit !== this.kit;
    if (kitChanged) {
      this.kit = kit;
      host.send({ type: "mainVolume", value: project.mainVolume });
      host.send({ type: "kitVolume", db: project.kitVolumeDb });
      host.send({ type: "fullLevel", on: project.fullLevel });
      const six = project.sixteenLevels;
      host.send({ type: "sixteenLevels", on: six.on, kind: six.type, pad: six.pad });
    }
    this.syncFx(project);
  }

  // ---- effects (engine/fx): settings live in the project; sync sends what changed ----

  private applyFxEvents(project: Project, events: EngineEvent[]): boolean {
    let seen = false;
    for (const ev of events) {
      const e = ev as Record<string, unknown>;
      if (e.type === "padFx") {
        const latch = e.latch === true;
        this.fxEcho.padFx = { engaged: ints(e.engaged), active: ints(e.active), latched: ints(e.latched), latch };
        project.padFx.latch = latch;
        if (this.fxSent) this.fxSent.padFx.latch = latch;
        seen = true;
      } else if (e.type === "flexBeat" && Number.isInteger(e.pad)) {
        this.fxEcho.flexPad = e.pad as number;
        seen = true;
      } else if (e.type === "knobFx" && typeof e.name === "string") {
        this.fxEcho.knobFx = e.name;
        this.fxEcho.knobLoads++;
        seen = true;
      }
    }
    return seen;
  }

  /** Sends the effect settings that differ from what the engine has. */
  private syncFx(project: Project): void {
    const host = this.host;
    const sent = this.fxSent;
    if (!host || !sent) return;
    const k = project.knobFx;
    const sk = sent.knobFx;
    if (k.type !== sk.type) {
      host.send({ type: "knobFx.load", name: k.type });
      sk.type = k.type;
      sk.params = knobDefaults(k.type);
    }
    k.params.forEach((v, index) => {
      if (v === sk.params[index]) return;
      sk.params[index] = v;
      host.send({ type: "knobFx.param", index, value: v });
    });
    if (k.on !== sk.on) host.send({ type: "knobFx.on", on: (sk.on = k.on) });
    if (k.bypass !== sk.bypass) host.send({ type: "knobFx.bypass", bypass: (sk.bypass = k.bypass) });
    const changed: number[] = [];
    for (let i = 0; i < PAD_COUNT; i++) if (k.pads[i] !== sk.pads[i]) changed.push(i);
    if (changed.length > 16 && k.pads.every((v) => v === k.pads[0])) host.send({ type: "knobFx.all", on: k.pads[0] });
    else for (const pad of changed) host.send({ type: "knobFx.pad", pad, on: k.pads[pad] });
    sk.pads = k.pads.slice();
    project.padFx.params.forEach((row, pad) =>
      row.forEach((value, index) => {
        if (sent.padFx.params[pad]?.[index] === value) return;
        sent.padFx.params[pad][index] = value;
        host.send({ type: "padFx.param", pad, index, value });
      }),
    );
    if (project.padFx.latch !== sent.padFx.latch) host.send({ type: "padFx.latch", on: (sent.padFx.latch = project.padFx.latch) });
    const f = project.flexBeat;
    if (f.mode !== sent.flexBeat.mode) host.send({ type: "flex.mode", mode: f.mode });
    if (f.quantize !== sent.flexBeat.quantize) host.send({ type: "flex.quantize", on: f.quantize });
    if (f.mix !== sent.flexBeat.mix) host.send({ type: "flex.mix", value: f.mix });
    sent.flexBeat = { ...f };
    const c = project.compressor;
    const patch: Record<string, unknown> = {};
    for (const key of Object.keys(c) as (keyof typeof c)[]) if (c[key] !== sent.compressor[key]) patch[key] = c[key];
    if (Object.keys(patch).length > 0) host.send({ type: "comp.set", ...patch });
    sent.compressor = { ...c };
  }

  /** PAD FX pad pressed (pad 0-15); pressure 0..1 is how hard. */
  padFxDown(pad: number, pressure = 1): void {
    this.host?.send({ type: "padFx.down", pad, pressure });
  }
  padFxPressure(pad: number, pressure: number): void {
    this.host?.send({ type: "padFx.pressure", pad, pressure });
  }
  padFxUp(pad: number): void {
    this.host?.send({ type: "padFx.up", pad });
  }
  padFxUnlatch(pad: number): void {
    this.host?.send({ type: "padFx.unlatch", pad });
  }
  padFxParam(project: Project, pad: number, index: number, value: number): void {
    project.padFx.params[pad][index] = value;
    this.syncFx(project);
  }
  padFxLatch(project: Project, on: boolean): void {
    project.padFx.latch = on;
    this.syncFx(project);
  }
  /** Loads a Knob FX by name with its default parameters. */
  knobFxLoad(project: Project, name: string): void {
    project.knobFx.type = name;
    project.knobFx.params = knobDefaults(name);
    this.syncFx(project);
  }
  knobFxParam(project: Project, index: number, value: number): void {
    project.knobFx.params[index] = value;
    this.syncFx(project);
  }
  knobFxOn(project: Project, on: boolean): void {
    project.knobFx.on = on;
    this.syncFx(project);
  }
  knobFxBypass(project: Project, bypass: boolean): void {
    project.knobFx.bypass = bypass;
    this.syncFx(project);
  }
  /** Which pads (global 0..127) feed Knob FX. */
  knobFxPad(project: Project, pad: number, on: boolean): void {
    project.knobFx.pads[pad] = on;
    this.syncFx(project);
  }
  knobFxAll(project: Project, on: boolean): void {
    project.knobFx.pads.fill(on);
    this.syncFx(project);
  }
  /** FLEX BEAT pad (0 = Empty). */
  flexPad(pad: number): void {
    this.host?.send({ type: "flex.pad", pad });
  }
  flexSet(project: Project, patch: Partial<Project["flexBeat"]>): void {
    Object.assign(project.flexBeat, patch);
    this.syncFx(project);
  }
  compSet(project: Project, patch: Partial<Project["compressor"]>): void {
    Object.assign(project.compressor, patch);
    this.syncFx(project);
  }

  private loadSamples(project: Project): void {
    if (!this.host) return;
    const used = new Set(project.pads.map((p) => p.sample).filter((id): id is string => !!id));
    for (const id of used) {
      if (this.loaded.has(id) || this.loading.has(id)) continue;
      const entry = project.library.find((e) => e.id === id);
      if (!entry) continue;
      this.loadFile(id, this.resolve(entry.path));
    }
  }

  /** Loads a file into the engine under `id` (sync for 44.1 kHz WAV, else ffmpeg). */
  loadFile(id: string, path: string): void {
    const host = this.host;
    if (!host) return;
    const direct = readWav(path);
    if (direct) {
      host.send({ type: "loadSample", id, l: direct.l, r: direct.r });
      this.buffers.set(id, direct);
      this.loaded.add(id);
      return;
    }
    this.loading.add(id);
    decodeFile(path)
      .then((audio) => {
        host.send({ type: "loadSample", id, l: audio.l, r: audio.r });
        this.buffers.set(id, audio);
        this.loaded.add(id);
      })
      .catch((err: Error) => {
        this.lastError = err.message;
        this.onError(`could not read ${path}: ${err.message}`);
      })
      .finally(() => {
        this.loading.delete(id);
        this.onChange();
      });
  }

  padDown(project: Project, pad: number, vel: number, slice?: number): void {
    // The engine records and repeats hits even when its output is silent.
    this.host?.send({ type: "padDown", pad, vel, ...(slice === undefined ? {} : { slice }) });
    if (this.fallback) this.afplayHit(project, pad, vel, slice);
  }

  private afplayHit(project: Project, pad: number, vel: number, slice?: number): void {
    const own = project.pads[pad];
    const six = project.sixteenLevels;
    const p = six.on ? project.pads[six.pad] : own;
    const sample = this.sample(project, p?.sample ?? null);
    if (!own || !p || !sample || own.mute || p.mute) return;
    const snd = padSound(p, slice);
    let velocity = project.fullLevel ? 127 : vel;
    if (six.on) {
      // The same ramps as the engine, within afplay's tune and low-pass range.
      const n = (pad % PADS_PER_BANK) + 1;
      if (six.type === "velocity") velocity = Math.round((127 * n) / 16);
      else if (six.type === "tune") snd.tune = Math.min(1, Math.max(0, snd.tune + (n - 4) / 24));
      else snd.filter = (n <= 8 ? (p.cutoff * n) / 8 : p.cutoff + ((127 - p.cutoff) * (n - 8)) / 8) / 127;
    }
    snd.level *= velocityGain(velocity, p.velSens) * project.mainVolume * project.mainVolume * dbToGain(project.kitVolumeDb);
    const child = triggerSample(sample, snd, () => this.onChange());
    if (p.noteOn && child) {
      this.held.get(pad)?.kill("SIGKILL");
      this.held.set(pad, child);
    }
  }

  padUp(pad: number): void {
    this.host?.send({ type: "padUp", pad });
    if (!this.fallback) return;
    this.held.get(pad)?.kill("SIGKILL");
    this.held.delete(pad);
  }

  /** Plays a file once at unity (metronome, input test). */
  preview(id: string, path: string, gainDb = 0): void {
    if (this.fallback) {
      playFile(path, dbToGain(gainDb));
      return;
    }
    if (!this.loaded.has(id) && !this.loading.has(id)) this.loadFile(id, path);
    this.host?.send({ type: "preview", id, gainDb });
  }

  // ---- transport (the engine's sequencer; the status reports where it is) ----

  private cmdId = 0;
  private sendTransport(cmd: EngineCommand): void {
    if (!this.host) return;
    this.host.send({ ...cmd, id: ++this.cmdId });
  }
  /** False until the engine's status reflects the last transport command sent. */
  get transportSettled(): boolean {
    return (this.status?.cmdId ?? 0) >= this.cmdId;
  }

  /** PLAY from the top, or CONTINUE from the playhead. */
  play(cont = false): void {
    this.sendTransport({ type: "play", continue: cont });
  }
  /** Song playback from entry `from` (0 = the top). */
  playSong(from = 0): void {
    this.sendTransport({ type: "playSong", from });
  }
  /** STOP; `all` (a double STOP) also silences every voice. */
  stop(all = false): void {
    this.sendTransport({ type: "stop" });
    if (all) this.stopAll();
  }
  /** SEQ RECORD: arms while stopped, punches in/out while playing; no argument toggles. */
  record(on?: boolean): void {
    this.sendTransport({ type: "record", ...(on === undefined ? {} : { on }) });
  }
  /** Picks a sequence; while playing it is queued for the end of the current one. */
  selectSequence(index: number): void {
    this.sendTransport({ type: "selectSequence", index });
  }
  /** Moves the playhead by `delta` ticks (or to `tick`), wrapping in the sequence. */
  locate(delta: number, tick?: number): void {
    this.sendTransport({ type: "locate", ...(tick === undefined ? { delta } : { tick }) });
  }
  noteRepeat(on: boolean, division?: Division): void {
    this.sendTransport({ type: "noteRepeat", on, ...(division ? { division } : {}) });
  }
  /** Hold ERASE + pad while playing: the pad's events are erased as the playhead passes. */
  eraseHold(pad: number, on: boolean): void {
    this.host?.send({ type: "eraseHold", pad, on });
  }
  /** A knob or fader moved a pad parameter; recorded as automation while recording. */
  automate(pad: number, param: AutoParam, value: number): void {
    this.host?.send({ type: "automate", pad, param, value });
  }
  /** SHIFT+SEQ RECORD: the last loop's pad hits become events. */
  recall(): void {
    this.sendTransport({ type: "seqRecall" });
  }

  // ---- Sample Record (engine/record.ts) ----

  private sendRecConfig(project: Project, force: boolean): void {
    const cfg = recConfigOf(project, this.recFocus, MAX_REC_SECONDS);
    const key = JSON.stringify(cfg);
    if (!force && key === this.recKey) return;
    this.recKey = key;
    this.host?.send({ type: "recConfig", ...cfg });
  }
  /** Sample Record is on screen or not (Monitor Auto listens only while it is). */
  setRecFocus(focused: boolean): void {
    this.recFocus = focused;
    if (this.project) this.sendRecConfig(this.project, false);
  }
  /** Captured input (44.1 kHz stereo, see sampler.ts streamInput) for meters, Recall and takes. */
  feedInput(l: Float32Array, r: Float32Array): void {
    this.host?.send({ type: "input", l, r });
  }
  /** A pad tap in Sample Record: starts a take, stops it (same pad) or drops a chop point (another pad). */
  recPad(pad: number): void {
    this.host?.send({ type: "recPad", pad });
  }
  recStop(how: RecStop = "stop"): void {
    this.host?.send({ type: "recStop", how });
  }
  recCancel(): void {
    this.host?.send({ type: "recCancel" });
  }
  /** SHIFT+SAMPLE RECORD: the source's last 25 s arrive as a `capture` event for `pad`. */
  sampleRecall(pad: number): void {
    this.host?.send({ type: "sampleRecall", pad });
  }
  /** Manual chop: PAD 1 plays the pad's sample; each later tap reports a `chopMark` point. */
  chopPlay(pad: number): void {
    this.host?.send({ type: "chopPlay", pad });
  }
  chopMark(): void {
    this.host?.send({ type: "chopMark", latency: Math.max(0, this.recOffset) });
  }
  /** Puts audio already in memory (a take, an edit) into the engine and the render buffers. */
  loadAudio(id: string, audio: Pick<Audio, "l" | "r">): void {
    this.buffers.set(id, { l: audio.l, r: audio.r, frames: audio.l.length });
    this.display.delete(id);
    if (!this.host) return;
    this.host.send({ type: "loadSample", id, l: audio.l, r: audio.r });
    this.loaded.add(id);
  }

  /** Renders a sequence or the song in a worker with the loaded samples. */
  render(project: Project, opts: RenderOptions, onProgress?: Progress): Promise<RenderResult> {
    return renderInWorker(project, this.buffers, opts, onProgress);
  }

  /** Song audio mixdown into `dir` as `<name>.wav` (never replacing a file). Resolves to the path. */
  exportSong(project: Project, name: string, dir: string, onProgress?: Progress): Promise<string> {
    return exportSong(project, this.buffers, name, dir, { onProgress });
  }

  stopAll(): void {
    this.host?.send({ type: "stopAll" });
    for (const child of this.held.values()) child.kill("SIGKILL");
    this.held.clear();
  }

  async close(): Promise<void> {
    await this.host?.close();
  }
}

/** The afplay fallback's view of a pad: trim, tune, low-pass and level only. */
export function padSound(p: Pad, slice?: number): PadSound {
  let start = p.start;
  let end = p.end;
  if (slice !== undefined && slice < p.chop.points.length) {
    const span = end - start;
    const next = p.chop.points[slice + 1] ?? 1;
    end = start + next * span;
    start = start + p.chop.points[slice] * span;
  }
  return {
    start,
    end,
    tune: Math.min(1, Math.max(0, 0.5 + (p.semi + p.fine / 100) / 24)),
    filter: p.filterType === "off" ? 1 : p.cutoff / 127,
    level: Math.min(4, dbToGain(p.volumeDb)),
    reverse: p.reverse,
  };
}
