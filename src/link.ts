// The app's connection to the audio engine: starts the host, loads library
// samples into it, mirrors project edits as engine commands, and falls back
// to one afplay per hit when no sink can start.
import type { ChildProcess } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { decodeFile, readWav } from "./audiofile.ts";
import { playFile, triggerSample, type PadSound } from "./audio.ts";
import { EngineHost, type HostOptions, type HostStatus } from "./engine/host.ts";
import { dbToGain, PADS_PER_BANK, velocityGain, type Pad, type Project } from "./model.ts";
import { loadWav, type Sample } from "./wav.ts";

export interface LinkOptions extends HostOptions {
  /** Project files' relative paths resolve against this directory. */
  root: string;
  onChange?: () => void;
}

/** What the engine needs to hear about, besides pads. */
function kitKey(p: Project): string {
  return JSON.stringify([p.bpm, p.mainVolume, p.kitVolumeDb, p.fullLevel, p.sixteenLevels, p.knobFx.on, p.knobFx.bypass]);
}

export class EngineLink {
  host: EngineHost | null = null;
  /** Display copies (peaks for the waveform), by library id. */
  readonly display = new Map<string, Sample>();
  private loaded = new Set<string>();
  private loading = new Set<string>();
  private padKeys: string[] = [];
  private kit = "";
  private knobPads = "";
  private held = new Map<number, ChildProcess>();
  private root: string;
  private onChange: () => void;
  /** Told when a sample file cannot be decoded. */
  onError: (message: string) => void = () => {};
  lastError: string | null = null;

  constructor(opts: LinkOptions) {
    this.root = opts.root;
    this.onChange = opts.onChange ?? (() => {});
  }

  async start(opts: HostOptions = {}): Promise<void> {
    this.host = await EngineHost.start(opts);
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
    this.padKeys = [];
  }

  /** Brings the engine up to date with the project. Cheap when nothing changed. */
  sync(project: Project): void {
    this.loadSamples(project);
    const host = this.host;
    if (!host) return;
    const kit = kitKey(project);
    if (this.padKeys.length === 0) {
      host.send({ type: "setProject", project });
      this.padKeys = project.pads.map((p) => JSON.stringify(p));
      this.kit = kit;
      this.knobPads = JSON.stringify(project.knobFx.pads);
      return;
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
      host.send({ type: "bpm", bpm: project.bpm });
      host.send({ type: "mainVolume", value: project.mainVolume });
      host.send({ type: "kitVolume", db: project.kitVolumeDb });
      host.send({ type: "fullLevel", on: project.fullLevel });
      const six = project.sixteenLevels;
      host.send({ type: "sixteenLevels", on: six.on, kind: six.type, pad: six.pad });
    }
    const knobPads = JSON.stringify(project.knobFx.pads);
    if (kitChanged || knobPads !== this.knobPads) {
      this.knobPads = knobPads;
      host.send({ type: "knobFxPads", on: project.knobFx.on && !project.knobFx.bypass, pads: project.knobFx.pads });
    }
  }

  private loadSamples(project: Project): void {
    if (!this.host || this.fallback) return;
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
      this.loaded.add(id);
      return;
    }
    this.loading.add(id);
    decodeFile(path)
      .then((audio) => {
        host.send({ type: "loadSample", id, l: audio.l, r: audio.r });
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
    if (!this.fallback) {
      this.host?.send({ type: "padDown", pad, vel, ...(slice === undefined ? {} : { slice }) });
      return;
    }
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
    if (p.noteOn) {
      this.held.get(pad)?.kill("SIGKILL");
      this.held.set(pad, child);
    }
  }

  padUp(pad: number): void {
    if (!this.fallback) {
      this.host?.send({ type: "padUp", pad });
      return;
    }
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
