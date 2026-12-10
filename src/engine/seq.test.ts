// Sequencer behaviour, checked on offline renders: onsets are located in the
// rendered output and compared with positions computed in closed form.
import assert from "node:assert";
import { describe, test } from "node:test";
import { defaultSequence, newProject, PPQ, type NoteEvent, type Project } from "../model.ts";
import { SR } from "./dsp.ts";
import { Engine, type EngineEvent } from "./engine.ts";
import { CLICK_HZ, sequenceFrames, swingTick, unswingTick } from "./timing.ts";

const BLOCK = 256;

/** A one-sample spike of height `amp`: every hit is a single non-zero output sample. */
function spike(amp: number, len = 64): Float32Array {
  const out = new Float32Array(len);
  out[0] = amp;
  return out;
}

function project(setup: (p: Project) => void = () => {}): Project {
  const p = newProject();
  p.library.push({ id: "a", path: "a.wav" }, { id: "b", path: "b.wav" }, { id: "tone", path: "tone.wav" });
  p.pads[0].sample = "a";
  p.pads[1].sample = "b";
  p.pads[2].sample = "tone";
  // Centre pan halves neither channel; velocity sensitivity off so a spike keeps its height.
  for (const pad of p.pads) pad.velSens = 0;
  setup(p);
  return p;
}

function engineFor(p: Project): Engine {
  const e = new Engine();
  const tone = new Float32Array(SR * 4);
  for (let i = 0; i < tone.length; i++) tone[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR);
  for (const [id, l] of [["a", spike(1)], ["b", spike(0.5)], ["tone", tone]] as const) {
    e.apply({ type: "loadSample", id, l, r: l.slice() });
  }
  e.apply({ type: "setProject", project: structuredClone(p) });
  return e;
}

function render(e: Engine, frames: number, block = BLOCK): Float32Array {
  const l = new Float32Array(frames);
  const r = new Float32Array(frames);
  const tl = new Float32Array(block);
  const tr = new Float32Array(block);
  for (let done = 0; done < frames; done += block) {
    const n = Math.min(block, frames - done);
    e.process(tl, tr, n);
    l.set(tl.subarray(0, n), done);
    r.set(tr.subarray(0, n), done);
  }
  return l;
}

function onsets(x: Float32Array, threshold = 1e-3): { at: number; amp: number }[] {
  const out: { at: number; amp: number }[] = [];
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > threshold) out.push({ at: i, amp: x[i] });
  return out;
}

function rms(x: Float32Array, from: number, to: number): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
}

function tone(x: Float32Array, hz: number, from: number, to: number): number {
  const w = (2 * Math.PI * hz) / SR;
  const c = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < to; i++) {
    const s0 = x[i] + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (2 * Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2))) / (to - from);
}

const framesPerTick = (bpm: number) => (60 * SR) / (bpm * PPQ);
const ev = (tick: number, pad = 0, vel = 127, dur = 240): NoteEvent => ({ tick, pad, vel, dur });
const notes = (events: EngineEvent[]) => events.filter((e) => e.type === "note") as Extract<EngineEvent, { type: "note" }>[];

describe("timing", () => {
  test("93.5 BPM, 60% swing: every 16th lands within one sample of its computed frame", () => {
    const p = project((p) => {
      p.bpm = 93.5;
      p.rtSwing = 60;
      p.sequences[0].bars = 2;
      p.sequences[0].events = Array.from({ length: 32 }, (_, i) => ev(i * 240));
    });
    const e = engineFor(p);
    e.apply({ type: "play" });
    const fpt = framesPerTick(93.5);
    const loop = 2 * 3840 * fpt;
    const out = render(e, Math.ceil(loop * 2));
    const expected: number[] = [];
    for (let pass = 0; pass < 2; pass++) {
      // 60% swing moves every second 16th by (60 - 50) / 50 of a 16th = 48 ticks.
      for (let i = 0; i < 32; i++) expected.push(pass * loop + (i * 240 + (i % 2 === 1 ? 48 : 0)) * fpt);
    }
    const got = onsets(out).map((o) => o.at);
    assert.equal(got.length, expected.length);
    for (let i = 0; i < expected.length; i++) {
      assert.ok(Math.abs(got[i] - expected[i]) <= 1, `hit ${i}: ${got[i]} vs ${expected[i].toFixed(2)}`);
    }
  });

  test("swing does not move stored ticks, and onsets are independent of block size", () => {
    const p = project((p) => {
      p.rtSwing = 66;
      p.sequences[0].events = [ev(0), ev(240), ev(700)];
    });
    const e1 = engineFor(p);
    e1.apply({ type: "play" });
    const e2 = engineFor(p);
    e2.apply({ type: "play" });
    assert.deepEqual(onsets(render(e1, 40000, 4096)).map((o) => o.at), onsets(render(e2, 40000, 64)).map((o) => o.at));
    assert.deepEqual(p.sequences[0].events.map((x) => x.tick), [0, 240, 700]);
    // The warp is monotonic: an off-grid event between two swung ones keeps its order.
    const q = 240;
    const ticks = [0, 100, 239, 240, 300, 479].map((t) => swingTick(t, q, 66));
    for (let i = 1; i < ticks.length; i++) assert.ok(ticks[i] > ticks[i - 1]);
  });

  test("tempo and time signature: a 3/4 bar at 100 BPM loops every 3 beats", () => {
    const p = project((p) => {
      p.bpm = 100;
      p.timeSig = [3, 4];
      p.sequences[0].bars = 1;
      p.sequences[0].events = [ev(0)];
    });
    const e = engineFor(p);
    e.apply({ type: "play" });
    const out = render(e, SR * 4);
    const bar = 3 * 60 / 100 * SR;
    assert.deepEqual(onsets(out).map((o) => o.at), [0, Math.ceil(bar), Math.ceil(2 * bar)].filter((f) => f < SR * 4));
    assert.equal(e.status().length, 2880);
  });

  test("SEQ BPM mode plays each sequence at its own tempo; GBL uses the project's", () => {
    const p = project((p) => {
      p.bpm = 120;
      p.bpmMode = "seq";
      p.sequences[0] = { ...defaultSequence(60), bars: 1, events: [ev(0)] };
    });
    const e = engineFor(p);
    e.apply({ type: "play" });
    assert.equal(e.status().bpm, 60);
    const out = render(e, SR * 5);
    assert.deepEqual(onsets(out).map((o) => o.at), [0, SR * 4]);
    e.apply({ type: "seqConfig", bpmMode: "gbl" });
    assert.equal(e.status().bpm, 120);
    assert.equal(e.bpm, 120, "the engine's tempo (Warp, Offset, effects) follows");
  });

  test("decimal tempo changes while playing re-anchor without a jump", () => {
    const p = project((p) => {
      p.sequences[0].bars = 1;
      p.sequences[0].events = [0, 960, 1920, 2880].map((t) => ev(t));
    });
    const e = engineFor(p);
    e.apply({ type: "play" });
    const first = render(e, 11025);
    e.apply({ type: "seqConfig", bpm: 60.5 });
    const rest = render(e, SR * 3);
    assert.deepEqual(onsets(first).map((o) => o.at), [0]);
    // Beat 2 was due at 22050 at 120 BPM; the remaining half beat now takes 0.5 * 60/60.5 s.
    const at = 11025 + 0.5 * (60 / 60.5) * SR;
    assert.ok(Math.abs(onsets(rest)[0].at + 11025 - at) <= 1);
  });
});

describe("transport", () => {
  test("stop keeps the playhead; continue plays from it, PLAY from the start", () => {
    const p = project((p) => {
      p.sequences[0].bars = 1;
      p.sequences[0].events = [ev(0, 0), ev(1920, 1)];
    });
    const e = engineFor(p);
    e.apply({ type: "play" });
    render(e, SR * 0.6);
    e.apply({ type: "stop" });
    const tick = e.status().tick;
    assert.ok(tick > 1000 && tick < 1920, `stopped at ${tick}`);
    assert.equal(e.status().playing, false);
    e.apply({ type: "play", continue: true });
    const cont = onsets(render(e, SR * 0.5));
    assert.equal(cont[0].amp, 0.5, "continue reaches pad 2's event first");
    e.apply({ type: "stop" });
    e.apply({ type: "play" });
    assert.equal(onsets(render(e, 512))[0].amp, 1, "PLAY starts at the top");
  });

  test("locate moves the playhead by beats while stopped and while playing", () => {
    const e = engineFor(project());
    e.apply({ type: "locate", delta: PPQ });
    assert.equal(e.status().tick, PPQ);
    e.apply({ type: "locate", delta: -2 * PPQ });
    assert.equal(e.status().tick, 2 * 3840 - PPQ, "wraps around the sequence");
    e.apply({ type: "play", continue: true });
    render(e, BLOCK);
    e.apply({ type: "locate", tick: 0 });
    render(e, BLOCK);
    assert.ok(e.status().tick < 20);
  });

  test("a sequence picked while playing waits for the end of the current one", () => {
    const p = project((p) => {
      p.sequences[0] = { ...defaultSequence(), bars: 1, events: [ev(0, 0)] };
      p.sequences[1] = { ...defaultSequence(), bars: 1, events: [ev(0, 1)] };
    });
    const e = engineFor(p);
    e.apply({ type: "play" });
    render(e, SR);
    e.apply({ type: "selectSequence", index: 1 });
    assert.equal(e.status().queued, 1);
    assert.equal(e.status().sequence, 0);
    const out = onsets(render(e, SR * 1.5));
    assert.deepEqual(out.map((o) => [o.at + SR, o.amp]), [[SR * 2, 0.5]], "switches exactly on the bar line");
    assert.equal(e.status().sequence, 1);
    assert.equal(e.status().queued, -1);
  });

  test("song plays its sequences in order; once stops at the end", () => {
    const p = project((p) => {
      p.sequences[0] = { ...defaultSequence(), bars: 1, events: [ev(0, 0)] };
      p.sequences[1] = { ...defaultSequence(), bars: 2, events: [ev(0, 1), ev(3840, 1)] };
      p.song = [0, 1, 0];
    });
    const e = engineFor(p);
    e.apply({ type: "playSong", once: true });
    const out = onsets(render(e, SR * 10));
    assert.deepEqual(out.map((o) => [o.at, o.amp]), [[0, 1], [SR * 2, 0.5], [SR * 4, 0.5], [SR * 6, 1]]);
    assert.equal(e.status().playing, false);
    e.apply({ type: "playSong", from: 1 });
    assert.equal(e.status().songPos, 1);
    assert.equal(e.status().sequence, 1);
  });

  test("mute skips a pad's events without deleting them", () => {
    const p = project((p) => {
      p.sequences[0].events = [ev(0, 0), ev(960, 1)];
    });
    const e = engineFor(p);
    e.apply({ type: "setPad", pad: 0, params: { mute: true } });
    e.apply({ type: "play" });
    assert.deepEqual(onsets(render(e, SR)).map((o) => o.amp), [0.5]);
    e.apply({ type: "setPad", pad: 0, params: { mute: false } });
    e.apply({ type: "play" });
    assert.deepEqual(onsets(render(e, SR)).map((o) => o.amp), [1, 0.5]);
  });

  test("events play their chop slice", () => {
    const p = project((p) => {
      p.library.push({ id: "two", path: "two.wav" });
      p.pads[3].sample = "two";
      p.pads[3].chop = { on: true, type: "manual", threshold: 50, points: [0, 0.5] };
      p.sequences[0].events = [{ tick: 0, pad: 3, vel: 127, dur: 240, slice: 1 }];
    });
    const e = engineFor(p);
    const two = new Float32Array(200);
    two[0] = 0.25;
    two[100] = 0.75;
    e.apply({ type: "loadSample", id: "two", l: two, r: two.slice() });
    e.apply({ type: "play" });
    assert.deepEqual(onsets(render(e, 1000)).map((o) => [o.at, o.amp]), [[0, 0.75]]);
  });

  test("a Note On event releases after its duration, and on stop", () => {
    const p = project((p) => {
      p.pads[2].noteOn = true;
      p.sequences[0].events = [ev(0, 2, 127, PPQ)];
    });
    const e = engineFor(p);
    e.apply({ type: "play" });
    const out = render(e, SR);
    const beat = SR / 2;
    assert.ok(rms(out, 1000, beat - 1000) > 0.2);
    assert.ok(rms(out, beat + 2000, beat + 6000) < 0.01, "released after one beat");
    p.sequences[0].events = [ev(0, 2, 127, 3840)];
    e.apply({ type: "setSequence", index: 0, sequence: p.sequences[0] });
    e.apply({ type: "play" });
    render(e, 4096);
    e.apply({ type: "stop" });
    const after = render(e, 8192);
    assert.ok(rms(after, 4096, 8192) < 0.01, "stop releases held notes");
  });
});

describe("recording", () => {
  test("SEQ RECORD arms; PLAY records hits with velocity at the playhead; reaching the end overdubs", () => {
    const p = project((p) => (p.sequences[0].bars = 1));
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    assert.equal(e.status().armed, true);
    e.apply({ type: "play" });
    assert.equal(e.status().recording, true);
    render(e, 22050); // one beat at 120 BPM
    e.apply({ type: "padDown", pad: 0, vel: 90 });
    const first = notes(e.drain());
    assert.equal(first.length, 1);
    assert.equal(first[0].tick, 960);
    assert.equal(first[0].vel, 90);
    assert.equal(first[0].seq, 0);
    // Rest of pass one: the live hit sounded once; it is not replayed in the same pass.
    const pass1 = onsets(render(e, SR * 2 - 22050));
    assert.deepEqual(pass1.map((o) => o.amp), [1], "the live hit sounds once, not again from the sequence");
    assert.equal(e.status().recording, true, "still recording: overdub");
    // Pass two plays the recorded hit at beat 2.
    const pass2 = onsets(render(e, SR * 2));
    assert.deepEqual(pass2.map((o) => o.at), [22050]);
    e.apply({ type: "padDown", pad: 1, vel: 50 });
    assert.equal(notes(e.drain())[0].tick, 0, "pass three: still stamping at the playhead");
  });

  test("Rec Quantize snaps to Q, wrapping the last division to the downbeat", () => {
    const p = project((p) => {
      p.recQuantize = true;
      p.q = "1/8";
      p.sequences[0].bars = 1;
    });
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    render(e, Math.round((500 * framesPerTick(120)) / BLOCK) * BLOCK); // ~tick 500
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    render(e, Math.round(((3800 - 500) * framesPerTick(120)) / BLOCK) * BLOCK);
    e.apply({ type: "padDown", pad: 1, vel: 100 });
    assert.deepEqual(notes(e.drain()).map((n) => n.tick), [480, 0]);
  });

  test("SEQ RECORD while playing toggles recording and keeps playing; STOP ends both", () => {
    const e = engineFor(project());
    e.apply({ type: "play" });
    e.apply({ type: "record" });
    assert.equal(e.status().recording, true);
    e.apply({ type: "record" });
    assert.equal(e.status().recording, false);
    assert.equal(e.status().playing, true);
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    assert.equal(notes(e.drain()).length, 0, "not recording: nothing stamped");
    e.apply({ type: "record", on: true });
    e.apply({ type: "stop" });
    assert.equal(e.status().recording, false);
    assert.equal(e.status().playing, false);
  });

  test("with RT swing, a hit played on the swung off-beat is stored on the grid and replays where it was played", () => {
    for (const t of [0, 37, 239, 240, 300, 479]) assert.ok(Math.abs(unswingTick(swingTick(t, 240, 66), 240, 66) - t) < 1e-9);
    const p = project((p) => {
      p.rtSwing = 66;
      p.sequences[0].bars = 1;
    });
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    const heard = swingTick(240, 240, 66) * framesPerTick(120); // 316.8 ticks
    render(e, Math.round(heard));
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    const [n] = notes(e.drain());
    assert.ok(Math.abs(n.tick - 240) <= 1, `stored at ${n.tick}`);
    const pass2 = onsets(render(e, SR * 4 - Math.round(heard)));
    const replay = pass2.map((o) => o.at + Math.round(heard)).filter((at) => at > SR);
    assert.ok(Math.abs(replay[0] - (SR * 2 + heard)) <= 25, `replayed at ${replay[0]}, played at ${SR * 2 + heard}`);
  });

  test("Note On pads record how long they were held", () => {
    const p = project((p) => (p.pads[2].noteOn = true));
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    e.apply({ type: "padDown", pad: 2, vel: 100 });
    assert.equal(notes(e.drain()).length, 0, "emitted on release");
    render(e, SR / 2);
    e.apply({ type: "padUp", pad: 2 });
    const [n] = notes(e.drain());
    assert.equal(n.tick, 0);
    assert.ok(Math.abs(n.dur - PPQ) <= 12, `dur ${n.dur}`);
  });

  test("FULL LEVEL records velocity 127; playback keeps the recorded velocity", () => {
    const p = project((p) => (p.pads[0].velSens = 127));
    const e = engineFor(p);
    e.apply({ type: "fullLevel", on: true });
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    e.apply({ type: "padDown", pad: 0, vel: 30 });
    assert.equal(notes(e.drain())[0].vel, 127);
    render(e, 512);
    e.apply({ type: "fullLevel", on: false });
    e.apply({ type: "setSequence", index: 0, sequence: { ...defaultSequence(), events: [ev(0, 0, 64)] } });
    e.apply({ type: "fullLevel", on: true });
    e.apply({ type: "stop" });
    e.apply({ type: "play" });
    const [hit] = onsets(render(e, 512));
    assert.ok(Math.abs(hit.amp - (64 / 127) ** 2) < 1e-3, "a sequenced hit is not forced to full level");
  });

  test("one-bar count-in before recording, with the metronome audible", () => {
    const p = project((p) => {
      p.countIn = true;
      p.metronome = "record";
      p.sequences[0].bars = 1;
      p.sequences[0].events = [ev(0, 1)];
    });
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    assert.equal(e.status().countIn, true);
    assert.equal(e.status().recording, false);
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    assert.equal(notes(e.drain()).length, 0, "hits during the count-in are not recorded");
    const out = render(e, SR * 2 + 4096);
    // Clicks on the four count-in beats, then the sequence's own event at the downbeat.
    for (let beat = 0; beat < 4; beat++) assert.ok(rms(out, beat * 22050 + 10, beat * 22050 + 600) > 0.01, `count-in beat ${beat}`);
    assert.ok(Math.abs(out[SR * 2] - 0.5) < 1e-3, "pad 2 sounds at the end of the count-in");
    assert.ok(Math.abs(out[0] - 1) < 1e-3, "only the live hit sounds at the start; the sequence waits for the count-in");
    assert.equal(e.status().countIn, false);
    assert.equal(e.status().recording, true);
  });

  test("metronome: accent on the downbeat, quieter higher-to-lower click on other beats, Off is silent", () => {
    const p = project((p) => {
      p.metronome = "on";
      p.metroVolume = 1;
    });
    const e = engineFor(p);
    e.apply({ type: "play" });
    const out = render(e, SR * 2);
    const n = 1200;
    assert.ok(tone(out, CLICK_HZ.accent, 0, n) > 2 * tone(out, CLICK_HZ.beat, 0, n), "downbeat is the accent");
    assert.ok(tone(out, CLICK_HZ.beat, 22050, 22050 + n) > 2 * tone(out, CLICK_HZ.accent, 22050, 22050 + n));
    assert.ok(rms(out, SR * 1.5 + 2000, SR * 2) < 1e-4, "click is short");
    e.apply({ type: "seqConfig", metronome: "record" });
    e.apply({ type: "play" });
    assert.ok(rms(render(e, 2000), 0, 2000) < 1e-6, "Record mode is silent while only playing");
    e.apply({ type: "seqConfig", metronome: "on", metroVolume: 0.25 });
    e.apply({ type: "play" });
    const quiet = render(e, 2000);
    assert.ok(Math.abs(rms(quiet, 0, 1000) / rms(out, 0, 1000) - 0.25) < 0.01, "volume scales the click");
  });

  test("hold ERASE erases a pad's events as the playhead passes, and reports it", () => {
    const p = project((p) => {
      p.sequences[0].bars = 1;
      p.sequences[0].events = [ev(0, 0), ev(960, 1), ev(1920, 0), ev(2880, 0)];
    });
    const e = engineFor(p);
    e.apply({ type: "play" });
    render(e, 22050 + BLOCK); // just past beat 2
    e.apply({ type: "eraseHold", pad: 0, on: true });
    const out = onsets(render(e, 44100));
    e.apply({ type: "eraseHold", pad: 0, on: false });
    assert.deepEqual(out.map((o) => o.amp), [], "erased events do not sound");
    const erased = e.drain().filter((x) => x.type === "erase") as Extract<EngineEvent, { type: "erase" }>[];
    assert.deepEqual(erased.flatMap((x) => x.ticks), [1920, 2880]);
    assert.ok(erased.every((x) => x.pad === 0 && x.seq === 0));
    const next = onsets(render(e, SR * 2));
    assert.deepEqual(next.map((o) => o.amp), [1, 0.5], "only the beat-1 kick and pad 2 remain");
  });

  test("SHIFT+SEQ RECORD Recall: the last loop's pad hits become events", () => {
    const p = project((p) => (p.sequences[0].bars = 1));
    const e = engineFor(p);
    e.apply({ type: "play" });
    render(e, 22050);
    e.apply({ type: "padDown", pad: 1, vel: 70 });
    render(e, SR * 2);
    assert.equal(e.status().seqRecall, true);
    e.apply({ type: "seqRecall" });
    const [n] = notes(e.drain());
    assert.deepEqual([n.tick, n.pad, n.vel], [960, 1, 70]);
    const out = onsets(render(e, SR * 2 + 1024));
    assert.ok(out.some((o) => o.amp === 0.5), "recalled hit plays");
  });
});

describe("note repeat", () => {
  test("held pad repeats at the division while playing; triplets; recorded when armed", () => {
    const p = project((p) => (p.sequences[0].bars = 1));
    const e = engineFor(p);
    e.apply({ type: "noteRepeat", on: true, division: "1/8" });
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    const out = onsets(render(e, SR * 2 - 64));
    assert.equal(out.length, 8, "the press plus seven repeats fill one bar of 1/8");
    const step = 480 * framesPerTick(120);
    out.forEach((o, i) => assert.ok(Math.abs(o.at - i * step) <= 1));
    assert.deepEqual(notes(e.drain()).map((n) => n.tick), [0, 480, 960, 1440, 1920, 2400, 2880, 3360]);
    e.apply({ type: "padUp", pad: 0 });
    e.apply({ type: "record", on: false });
    e.apply({ type: "noteRepeat", on: true, division: "1/8T" });
    e.apply({ type: "setSequence", index: 0, sequence: { ...defaultSequence(), bars: 1 } });
    e.apply({ type: "play" });
    e.apply({ type: "padDown", pad: 1, vel: 100 });
    assert.equal(onsets(render(e, SR * 2 - 64)).length, 12);
  });

  test("a repeat held across loop passes while recording records each grid point once and never doubles", () => {
    const p = project((p) => (p.sequences[0].bars = 1));
    const e = engineFor(p);
    e.apply({ type: "noteRepeat", on: true, division: "1/8" });
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    const out = onsets(render(e, SR * 6 - 64));
    assert.equal(out.length, 24, "eight hits per pass over three passes");
    assert.ok(out.every((o) => o.amp === 1), "no two hits on the same frame");
    assert.deepEqual(notes(e.drain()).map((n) => n.tick), [0, 480, 960, 1440, 1920, 2400, 2880, 3360]);
  });

  test("swing shifts every second repeat; repeats also run with the transport stopped", () => {
    const p = project((p) => (p.swing = 60));
    const e = engineFor(p);
    e.apply({ type: "noteRepeat", on: true, division: "1/16" });
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    const out = onsets(render(e, 4 * 240 * framesPerTick(120)));
    const fpt = framesPerTick(120);
    assert.deepEqual(
      out.map((o) => o.at),
      [0, 288, 480, 768].map((t) => Math.ceil(t * fpt - 1e-6)),
    );
    e.apply({ type: "padUp", pad: 0 });
    assert.equal(onsets(render(e, SR)).length, 0, "releasing stops the repeat");
  });
});

describe("automation", () => {
  test("recorded automation is emitted, and plays back by changing the rendered level", () => {
    const p = project((p) => {
      p.pads[2].noteOn = false;
      p.sequences[0].bars = 1;
      p.sequences[0].events = [ev(0, 2)];
    });
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    render(e, 22050);
    e.apply({ type: "setPad", pad: 2, params: { volumeDb: -20 } });
    e.apply({ type: "automate", pad: 2, param: "volume", value: -20 });
    const auto = e.drain().filter((x) => x.type === "auto") as Extract<EngineEvent, { type: "auto" }>[];
    assert.deepEqual(auto.map((a) => [a.tick, a.pad, a.param, a.value]), [[960, 2, "volume", -20]]);
    e.apply({ type: "stop" });
    // The UI puts the static value back; playback should then drop to -20 dB half way.
    e.apply({ type: "setPad", pad: 2, params: { volumeDb: 0 } });
    e.apply({ type: "play" });
    const out = render(e, SR * 2);
    const before = rms(out, 2000, 20000);
    const after = rms(out, 26000, 44000);
    assert.ok(Math.abs(20 * Math.log10(after / before) + 20) < 1, `${(20 * Math.log10(after / before)).toFixed(2)} dB`);
    e.apply({ type: "stop" });
    assert.equal(e.pads[2].volumeDb, 0, "stop restores the static value");
  });

  test("automation is not recorded unless recording", () => {
    const e = engineFor(project());
    e.apply({ type: "play" });
    e.apply({ type: "automate", pad: 0, param: "pan", value: 20 });
    assert.deepEqual(e.drain(), []);
  });
});

describe("robustness", () => {
  test("malformed sequencer commands are ignored, never thrown", () => {
    const p = project((p) => (p.sequences[0].events = [ev(0)]));
    const e = engineFor(p);
    const junk: Record<string, unknown>[] = [
      { type: "setSequence", index: -1, sequence: defaultSequence() },
      { type: "setSequence", index: 0 },
      { type: "setSequence", index: 1, sequence: { bars: 1, bpm: 120, events: [] } },
      { type: "setSequence", index: 1, sequence: { bars: 1, bpm: 120, events: [null, { tick: "x" }], automation: [null] } },
      { type: "setSequence", index: 999, sequence: defaultSequence() },
      { type: "selectSequence", index: 4000 },
      { type: "selectSequence", index: "x" },
      { type: "locate", delta: Number.NaN },
      { type: "seqConfig", bpm: Number.NaN, timeSig: [0, 3], song: [-5, 900, "a"], rtSwing: "lots" },
      { type: "playSong" },
      { type: "noteRepeat", on: true, division: "1/7" },
      { type: "eraseHold", pad: "all", on: true },
      { type: "automate", pad: 500, param: "volume", value: 1 },
      { type: "automate", pad: 0, param: "nonsense", value: 1 },
      { type: "padDown", pad: 900, vel: 100 },
      { type: "padDown", pad: 0, vel: Number.NaN },
      { type: "padUp", pad: -3 },
      { type: "bpm", bpm: Number.NaN },
    ];
    for (const cmd of junk) e.apply(cmd as never);
    const st = e.status();
    assert.equal(st.bpm, 120);
    assert.equal(st.length, 7680);
    assert.equal(st.sequence, 0);
    assert.equal(st.tick, 0);
    e.apply({ type: "seqRecall" });
    e.apply({ type: "play" });
    const out = onsets(render(e, 4096));
    assert.deepEqual(out.map((o) => o.at), [0], "still plays its first event");
    assert.deepEqual(e.drain(), []);
  });
});

describe("live input at the edges of a pass", () => {
  const tick = (frame: number) => frame / framesPerTick(120);

  test("a Note On pad held over the loop point keeps sounding, then replays with its held length", () => {
    const p = project((p) => {
      p.sequences[0].bars = 1;
      p.pads[2].noteOn = true;
    });
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    render(e, 22016);
    e.apply({ type: "padDown", pad: 2, vel: 127 });
    const held = render(e, 88200 + 44100 - 22016);
    assert.ok(rms(held, held.length - 10000, held.length) > 0.3, "still at full level a beat after the loop point");
    e.apply({ type: "padUp", pad: 2 });
    const [n] = notes(e.drain());
    assert.ok(Math.abs(n.dur - 4 * PPQ) <= 12, `dur ${n.dur}`);
    const next = render(e, 88200 + 22050);
    const at = 176400 + 22016 - 132300;
    assert.ok(rms(next, at - 4000, at - 1000) < 1e-3, "released");
    assert.ok(rms(next, at + 2000, at + 6000) > 0.1, "replays on the following pass");
  });

  test("a sequence sent without engine-recorded edits it had not seen keeps them; seen edits are replaced", () => {
    const p = project((p) => (p.sequences[0].bars = 1));
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    render(e, 22016);
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    const [n] = notes(e.drain());
    const edited = { ...defaultSequence(), bars: 1, events: [ev(1920, 1)] };
    e.apply({ type: "setSequence", index: 0, sequence: edited, seen: (n.n ?? 0) - 1 });
    const pass = onsets(render(e, 88200 * 2 - 22016));
    assert.deepEqual(pass.filter((o) => o.at > 88200 - 22016).map((o) => o.amp), [1, 0.5], "unseen hit kept beside the edit");
    e.apply({ type: "setSequence", index: 0, sequence: edited, seen: n.n });
    assert.deepEqual(onsets(render(e, 88200)).map((o) => o.amp), [0.5], "seen hit removed (an undo)");
  });

  test("a Note On pad held while the app sends its sequence keeps its event", () => {
    const p = project((p) => {
      p.sequences[0].bars = 1;
      p.pads[2].noteOn = true;
    });
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    render(e, 22016);
    e.apply({ type: "padDown", pad: 2, vel: 127 });
    render(e, 11008);
    e.apply({ type: "setSequence", index: 0, sequence: { ...defaultSequence(), bars: 1, events: [ev(2880, 1)] }, seen: 0 });
    e.apply({ type: "padUp", pad: 2 });
    assert.equal(notes(e.drain()).length, 1);
    const next = render(e, 88200);
    const at = 88200 + 22016 - 33024;
    assert.ok(rms(next, at + 2000, at + 6000) > 0.1, "the held note plays next pass");
  });

  test("Note Repeat held through the count-in starts on the downbeat; the count-in clicks with the metronome off", () => {
    const p = project((p) => {
      p.sequences[0].bars = 1;
      p.countIn = true;
      p.metronome = "off";
    });
    const e = engineFor(p);
    e.apply({ type: "noteRepeat", on: true, division: "1/4" });
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    const count = render(e, 44032);
    assert.ok(rms(count, 10, 600) > 0.01, "count-in click");
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    const out = onsets(render(e, 88200 - 44032 + 88200 - 64));
    assert.deepEqual(out.filter((o) => o.amp === 1).map((o) => o.at + 44032), [44032, 88200, 110250, 132300, 154350], "the press, then every beat from the downbeat");
    assert.deepEqual(notes(e.drain()).map((x) => x.tick), [0, 960, 1920, 2880]);
  });

  test("record off during the count-in plays from the start right away", () => {
    const p = project((p) => {
      p.countIn = true;
      p.sequences[0].events = [ev(0, 1)];
    });
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    render(e, 44032);
    e.apply({ type: "record", on: false });
    assert.equal(e.status().countIn, false);
    assert.equal(e.status().tick, 0);
    const out = onsets(render(e, 4096));
    assert.ok(out.length === 1 && out[0].amp === 0.5 && out[0].at < BLOCK);
  });

  test("with output latency, a hit heard at the end of a sequence is recorded there, not in the next one", () => {
    const p = project((p) => {
      p.sequences[0].bars = 1;
      p.sequences[1].bars = 1;
    });
    const e = engineFor(p);
    e.apply({ type: "seqConfig", recOffset: 2048 });
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    e.apply({ type: "selectSequence", index: 1 });
    render(e, 88576);
    assert.equal(e.status().sequence, 1);
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    const [n] = notes(e.drain());
    assert.equal(n.seq, 0);
    assert.ok(Math.abs(n.tick - tick(88576 - 2048)) <= 1, `tick ${n.tick}`);
  });

  test("a quantized hit just before the loop end is stored on the downbeat without sounding twice", () => {
    const p = project((p) => {
      p.sequences[0].bars = 1;
      p.recQuantize = true;
      p.q = "1/16";
    });
    const e = engineFor(p);
    e.apply({ type: "record", on: true });
    e.apply({ type: "play" });
    render(e, 87296);
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    assert.equal(notes(e.drain())[0].tick, 0);
    const out = onsets(render(e, 88200 * 2 - 87296 + 512));
    assert.deepEqual(out.map((o) => o.at + 87296), [87296, 176400], "the live hit, then the next pass's downbeat");
  });
});

describe("render helpers", () => {
  test("sequenceFrames matches the sequence length at its tempo", () => {
    const p = project();
    assert.equal(sequenceFrames(p, 0), 176400);
    p.bpmMode = "seq";
    p.sequences[3] = { ...defaultSequence(90), bars: 3 };
    assert.ok(Math.abs(sequenceFrames(p, 3) - (3 * 3840 * 60 * SR) / (90 * PPQ)) < 1e-6);
  });
});
