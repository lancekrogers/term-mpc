import assert from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readWav } from "../audiofile.ts";
import { defaultSequence, newProject, type Project } from "../model.ts";
import { SR } from "./dsp.ts";
import { BLOCK, CEILING, Engine } from "./engine.ts";
import { exportPath, exportSong, renderInWorker, renderLength, renderOffline } from "./render.ts";
import { tempDir } from "../tempdir.ts";

function spike(amp: number): Float32Array {
  const out = new Float32Array(64);
  out[0] = amp;
  return out;
}
const samples = (): [string, { l: Float32Array; r: Float32Array }][] => {
  const ring = new Float32Array(SR);
  for (let i = 0; i < ring.length; i++) ring[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / SR) * (1 - i / ring.length);
  return [
    ["a", { l: spike(1), r: spike(1) }],
    ["b", { l: spike(0.5), r: spike(0.5) }],
    ["ring", { l: ring, r: ring.slice() }],
  ];
};

function project(setup: (p: Project) => void = () => {}): Project {
  const p = newProject();
  p.library.push({ id: "a", path: "a.wav" }, { id: "b", path: "b.wav" }, { id: "ring", path: "ring.wav" });
  p.pads[0].sample = "a";
  p.pads[1].sample = "b";
  p.pads[2].sample = "ring";
  for (const pad of p.pads) pad.velSens = 0;
  setup(p);
  return p;
}
const hits = (x: Float32Array) => {
  const out: [number, number][] = [];
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 1e-3) out.push([i, x[i]]);
  return out;
};

test("a 2-bar sequence at 120 BPM renders to exactly 176400 frames with its onsets in place", () => {
  const p = project((p) => (p.sequences[0].events = [0, 960, 1920, 3840, 7000].map((tick) => ({ tick, pad: 0, vel: 127, dur: 240 }))));
  const out = renderOffline(p, samples(), { sequence: 0 });
  assert.equal(out.frames, 176400);
  assert.equal(out.l.length, 176400);
  const fpt = (60 * SR) / (120 * 960);
  assert.deepEqual(hits(out.l).map(([at]) => at), [0, 960, 1920, 3840, 7000].map((t) => Math.ceil(t * fpt - 1e-6)));
  assert.equal(renderLength(p, { sequence: 0 }), 176400);
});

test("a two-entry song renders both sequences back to back, each at its own tempo in SEQ mode", () => {
  const p = project((p) => {
    p.bpmMode = "seq";
    p.sequences[0] = { ...defaultSequence(120), bars: 1, events: [{ tick: 0, pad: 0, vel: 127, dur: 240 }] };
    p.sequences[5] = { ...defaultSequence(60), bars: 1, events: [{ tick: 0, pad: 1, vel: 127, dur: 240 }, { tick: 1920, pad: 1, vel: 127, dur: 240 }] };
    p.song = [0, 5];
  });
  const out = renderOffline(p, samples(), { song: true });
  assert.equal(out.frames, 2 * SR + 4 * SR);
  assert.deepEqual(hits(out.l), [[0, 1], [2 * SR, 0.5], [4 * SR, 0.5]]);
  const fromSecond = renderOffline(p, samples(), { song: true, from: 1 });
  assert.deepEqual(hits(fromSecond.l), [[0, 0.5], [2 * SR, 0.5]]);
});

test("the tail lets voices ring out without the next loop's downbeat, and is trimmed at silence", () => {
  const p = project((p) => {
    p.sequences[0] = { ...defaultSequence(), bars: 1, events: [{ tick: 0, pad: 0, vel: 127, dur: 240 }, { tick: 3600, pad: 2, vel: 127, dur: 240 }] };
  });
  const out = renderOffline(p, samples(), { sequence: 0, tailSeconds: 4 });
  assert.equal(out.musicalFrames, 2 * SR);
  const ringStart = Math.ceil((3600 * 60 * SR) / (120 * 960) - 1e-6);
  assert.ok(out.frames > 2 * SR && out.frames <= ringStart + SR + 1, `tail ends with the sample (${out.frames})`);
  assert.ok(Math.abs(out.l[2 * SR]) < 0.6, "no downbeat spike after the end");
});

test("an offline render matches live playback sample for sample, including the effect slots", () => {
  const p = project((p) => {
    p.rtSwing = 58;
    p.sequences[0].events = [0, 240, 480, 1000, 3000, 5000].map((tick, i) => ({ tick, pad: i % 3, vel: 100 + i, dur: 240 }));
  });
  const halve = (e: Engine) => e.setSlot("compressor", { process: (l, r, n) => { for (let i = 0; i < n; i++) (l[i] *= 0.5), (r[i] *= 0.5); } });
  const off = renderOffline(p, samples(), { sequence: 0 }, undefined, halve);
  const live = new Engine();
  halve(live);
  for (const [id, a] of samples()) live.apply({ type: "loadSample", id, l: a.l, r: a.r });
  live.apply({ type: "setProject", project: structuredClone(p) });
  live.apply({ type: "play" });
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  for (let done = 0; done < off.frames; done += BLOCK) {
    const n = Math.min(BLOCK, off.frames - done);
    live.process(l, r, n);
    for (let i = 0; i < n; i++) assert.equal(off.l[done + i], l[i], `frame ${done + i}`);
  }
  // Half as loud through the pads instead of the slot (the plain mix would reach the master limiter).
  const quiet = structuredClone(p);
  for (const pad of quiet.pads) pad.volumeDb = 20 * Math.log10(0.5);
  const plain = renderOffline(quiet, samples(), { sequence: 0 });
  for (let i = 0; i < plain.frames; i += 97) assert.ok(Math.abs(off.l[i] - plain.l[i]) < 1e-6, "the slot was in the path");
});

test("the metronome and main volume stay out of a render", () => {
  const p = project((p) => {
    p.metronome = "on";
    p.mainVolume = 0.2;
    p.sequences[0].events = [{ tick: 0, pad: 0, vel: 127, dur: 240 }];
  });
  assert.deepEqual(hits(renderOffline(p, samples(), {}).l), [[0, 1]]);
});

test("the worker render returns the same audio and reports progress", async () => {
  const p = project((p) => (p.sequences[0].events = [{ tick: 100, pad: 2, vel: 127, dur: 240 }]));
  const toShared = samples().map(([id, a]) => {
    const l = new Float32Array(new SharedArrayBuffer(a.l.length * 4));
    const r = new Float32Array(new SharedArrayBuffer(a.r.length * 4));
    l.set(a.l);
    r.set(a.r);
    return [id, { l, r }] as [string, { l: Float32Array; r: Float32Array }];
  });
  const seen: number[] = [];
  const out = await renderInWorker(p, toShared, { sequence: 0 }, (done) => seen.push(done));
  const sync = renderOffline(p, samples(), { sequence: 0 });
  assert.equal(out.frames, sync.frames);
  assert.deepEqual(out.l, sync.l);
  assert.equal(seen.at(-1), sync.frames);
  assert.ok(seen.length > 2);
});

test("song export writes a named 24-bit WAV and never replaces an existing file", async () => {
  const dir = tempDir("term-mpc-export-");
  const p = project((p) => {
    p.sequences[0] = { ...defaultSequence(), bars: 1, events: [{ tick: 0, pad: 2, vel: 127, dur: 240 }] };
    p.song = [0, 0];
  });
  const path = await exportSong(p, samples(), "My Song/1", dir, { worker: false });
  assert.equal(path, join(dir, "My Song-1.wav"));
  const bytes = readFileSync(path);
  assert.equal(bytes.readUInt16LE(34), 24, "24-bit");
  const wav = readWav(path);
  assert.ok(wav && wav.frames >= 4 * SR && wav.frames <= 4 * SR + 4 * SR);
  writeFileSync(join(dir, "again.wav"), "x");
  assert.equal(exportPath(dir, "again"), join(dir, "again-2.wav"));
  assert.equal(exportPath(dir, "..."), join(dir, "song.wav"));
});

test("the master limiter keeps a loud mixdown from clipping and leaves material under 0 dBFS untouched", () => {
  const loud = project((p) => {
    p.sequences[0].events = [0, 480, 960, 1440].flatMap((tick) => [0, 1, 2].map((pad) => ({ tick, pad, vel: 127, dur: 240 })));
    for (const i of [0, 1, 2]) p.pads[i].volumeDb = 6;
  });
  const out = renderOffline(loud, samples(), { sequence: 0 });
  let peak = 0;
  let flat = 0;
  for (const x of [out.l, out.r])
    for (let i = 0; i < x.length; i++) {
      peak = Math.max(peak, Math.abs(x[i]));
      if (i > 0 && Math.abs(x[i]) >= 0.99 && x[i] === x[i - 1]) flat++;
    }
  assert.ok(peak <= CEILING && peak > 0.85, `peak ${peak}`);
  assert.equal(flat, 0, "flat tops at full scale");
  const quiet = renderOffline(project((p) => (p.sequences[0].events = [{ tick: 0, pad: 1, vel: 127, dur: 240 }])), samples(), { sequence: 0 });
  assert.equal(quiet.l[0], 0.5);
});
