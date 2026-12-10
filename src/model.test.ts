import assert from "node:assert";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  cutoffHz,
  cutoffValue,
  defaultPad,
  divisionTicks,
  gridToPad,
  loadProject,
  migrateV2,
  newProject,
  PAD_COUNT,
  readProject,
  saveProject,
  SEQUENCE_COUNT,
  ticksPerBar,
  copyPad,
  copySequence,
  doubleSeq,
  doubleSpeed,
  eraseAutomation,
  erasePad,
  eraseRange,
  eraseSequence,
  eventsAtStep,
  halfSeq,
  halfSpeed,
  History,
  nudge,
  removeEvent,
  setBars,
  setVelocity,
  songInsert,
  songRemove,
  songToSequence,
  stepBars,
  stepCount,
  timeCorrect,
  type AutoEvent,
  type NoteEvent,
  type Sequence,
} from "./model.ts";

const dir = mkdtempSync(join(tmpdir(), "term-mpc-model-"));

/** The shape the version 2 app's saveState wrote. */
function v2Fixture(): Record<string, unknown> {
  const fill = <T>(v: T) => new Array<T>(16).fill(v);
  const patterns = Array.from({ length: 8 }, () => Array.from({ length: 16 }, () => new Array<boolean>(32).fill(false)));
  for (const step of [0, 4, 8, 12]) patterns[0][0][step] = true; // kick, top-left pad
  patterns[1][15][3] = true; // bottom-right pad, sequence 2
  return {
    version: 2,
    bpm: 96,
    swing: 0.2,
    metronome: true,
    patternLen: 16,
    curSeq: 0,
    chain: [0, 1, 0, 9],
    recLength: "seq",
    chopType: "regions",
    regions: 8,
    threshold: 0.4,
    inputIndex: 2,
    inputName: "BlackHole 16ch",
    introSeen: true,
    kit: {
      pads: [0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3],
      start: [0.25, ...fill(0).slice(1)],
      end: fill(1),
      tune: [1, ...fill(0.5).slice(1)],
      filter: [0.5, ...fill(1).slice(1)],
      level: [0.5, ...fill(1).slice(1)],
      mute: [false, true, ...fill(false).slice(2)],
      reverse: [true, ...fill(false).slice(1)],
      noteOn: fill(false),
    },
    patterns,
    library: ["samples/kick.wav", "samples/snare.wav", "samples/hihat.wav", "recordings/kick.wav"],
  };
}

test("defaults follow the guide", () => {
  const pad = defaultPad();
  assert.equal(pad.volumeDb, 0);
  assert.equal(pad.pan, 0);
  assert.equal(pad.noteOn, false, "One Shot");
  assert.equal(pad.poly, "poly");
  assert.equal(pad.filterType, "off");
  assert.equal(pad.ampDecayFrom, "end");
  assert.equal(pad.loopLock, true);
  const p = newProject();
  assert.equal(p.version, 3);
  assert.equal(p.pads.length, PAD_COUNT);
  assert.equal(p.sequences.length, SEQUENCE_COUNT);
  assert.equal(p.sequences[0].bars, 2);
  assert.equal(p.sequences[0].bpm, 120);
  assert.deepEqual(p.timeSig, [4, 4]);
  assert.equal(p.q, "1/16");
  assert.equal(p.takeover.fader, "pickup");
  assert.equal(p.takeover.params, "scaled");
});

test("tick helpers", () => {
  assert.equal(ticksPerBar([4, 4]), 3840);
  assert.equal(ticksPerBar([3, 4]), 2880);
  assert.equal(ticksPerBar([7, 8]), 3360);
  assert.equal(divisionTicks("1/16"), 240);
  assert.equal(divisionTicks("1/8T"), 320);
  assert.equal(divisionTicks("1/32T"), 80);
  assert.equal(divisionTicks("1/4"), 960);
});

test("grid index maps to hardware pad numbers (pad 1 bottom-left)", () => {
  assert.equal(gridToPad(0), 13);
  assert.equal(gridToPad(3), 16);
  assert.equal(gridToPad(12), 1);
  assert.equal(gridToPad(15), 4);
  assert.ok(Math.abs(cutoffValue(cutoffHz(64)) - 64) < 1e-9);
});

test("save/load round trip, including a -INF pad", () => {
  const p = newProject("round trip");
  p.library.push({ id: "kick", path: "samples/kick.wav" });
  p.pads[0].sample = "kick";
  p.pads[0].volumeDb = -Infinity;
  p.pads[1].volumeDb = -12.5;
  p.pads[2].warp = 150;
  p.pads[3].chop = { on: true, type: "manual", threshold: 30, points: [0, 0.25, 0.5] };
  p.kitVolumeDb = -Infinity;
  p.sequences[5].events.push({ tick: 480, pad: 17, vel: 90, dur: 120, slice: 2 });
  p.sequences[5].automation.push({ tick: 0, pad: 17, param: "cutoff", value: 64 });
  p.song = [5, 0, 5];
  const path = join(dir, "rt.json");
  saveProject(path, p, { introSeen: true });
  assert.ok(!readdirSync(dir).some((f) => f.endsWith(".tmp")), "temp file renamed away");
  const back = readProject(path);
  assert.equal(back.loaded, true);
  assert.equal(back.migrated, false);
  assert.deepEqual(back.extra, { introSeen: true });
  assert.deepEqual(back.project, p);
  assert.equal(back.project.pads[0].volumeDb, -Infinity);
});

test("out-of-range and malformed fields are clamped or defaulted, never thrown", () => {
  const p = newProject() as unknown as Record<string, unknown>;
  const pads = p.pads as Record<string, unknown>[];
  pads[0] = { ...pads[0], volumeDb: 40, pan: -900, semi: 99, fine: "x", cutoff: -5, filterType: "notch", warp: 900, start: 0.9, end: 0.1 };
  pads[1] = "garbage" as unknown as Record<string, unknown>;
  pads[2] = { ...pads[2], sample: "missing-id", volumeDb: -80 };
  p.bpm = 9999;
  p.timeSig = [0, 3];
  p.q = "1/5";
  p.song = [1, -1, 500, "a", 2.5];
  p.sequences = [
    {
      bars: 1,
      bpm: 120,
      events: [{ tick: 999999, pad: 1 }, { tick: 900, pad: 300, vel: 0 }, { tick: 2000, pad: 2 }, { pad: 1 }, null],
      automation: [{ tick: 0, pad: 0, param: "bogus", value: 1 }],
    },
  ];
  const path = join(dir, "bad.json");
  writeFileSync(path, JSON.stringify(p));
  const q = loadProject(path);
  assert.equal(q.pads[0].volumeDb, 6);
  assert.equal(q.pads[0].pan, -50);
  assert.equal(q.pads[0].semi, 24);
  assert.equal(q.pads[0].fine, 0);
  assert.equal(q.pads[0].cutoff, 0);
  assert.equal(q.pads[0].filterType, "off");
  assert.equal(q.pads[0].warp, 200);
  assert.ok(q.pads[0].start <= q.pads[0].end);
  assert.deepEqual(q.pads[1], defaultPad());
  assert.equal(q.pads[2].sample, null, "a sample id not in the library is dropped");
  assert.equal(q.pads[2].volumeDb, -Infinity, "below -74 dB is -INF");
  assert.equal(q.bpm, 300);
  assert.deepEqual(q.timeSig, [1, 4]);
  assert.equal(q.q, "1/16");
  assert.deepEqual(q.song, [1]);
  assert.equal(q.sequences.length, SEQUENCE_COUNT);
  assert.equal(q.sequences[0].events.length, 2, "an event past 128 bars is dropped; one past the end is kept");
  assert.deepEqual(q.sequences[0].events[0], { tick: 900, pad: 127, vel: 1, dur: 240 });
  assert.equal(q.sequences[0].events[1].tick, 2000);
  assert.equal(q.sequences[0].automation.length, 0);
  writeFileSync(path, "{not json");
  assert.equal(readProject(path).loaded, false);
  assert.equal(readProject(join(dir, "absent.json")).loaded, false);
});

test("a version 2 state.json migrates: rows flipped into bank A, grids to events", () => {
  const path = join(dir, "v2.json");
  writeFileSync(path, JSON.stringify(v2Fixture()));
  const { project: p, migrated, loaded, extra } = readProject(path);
  assert.ok(loaded && migrated);
  assert.deepEqual(extra, { introSeen: true, inputIndex: 2, inputName: "BlackHole 16ch" }, "app settings carry over");
  const kick = p.sequences[0].events.filter((e) => e.pad === 12);
  assert.deepEqual(
    kick.map((e) => e.tick),
    [0, 960, 1920, 2880],
    "steps 1,5,9,13 of top-left pad 1 become pad 13 at quarter notes",
  );
  assert.ok(kick.every((e) => e.vel === 100 && e.dur === 240));
  assert.deepEqual(p.sequences[1].events, [{ tick: 720, pad: 3, vel: 100, dur: 240 }], "bottom-right v2 pad 16 is pad 4");
  assert.equal(p.sequences[0].bars, 1);
  assert.equal(p.sequences[0].bpm, 96);
  assert.deepEqual(p.song, [0, 1, 0]);
  assert.equal(p.bpm, 96);
  assert.equal(p.rtSwing, 60);
  assert.equal(p.metronome, "on");
  assert.equal(p.record.length, "seq");
  assert.equal(p.record.source, "BlackHole 16ch");
  assert.deepEqual(
    p.library.map((e) => e.id),
    ["kick", "snare", "hihat", "kick-2"],
  );
  const top = p.pads[12]; // v2 grid 0
  assert.equal(top.sample, "kick");
  assert.equal(top.start, 0.25);
  assert.equal(top.semi, 12, "tune 1.0 was 2x: +12 semitones");
  assert.equal(top.filterType, "lpf2");
  assert.ok(Math.abs(cutoffHz(top.cutoff) - 200 * Math.pow(2, 0.5 * 6.6439)) / 2000 < 0.05, "cutoff keeps its frequency");
  assert.ok(Math.abs(top.volumeDb - -6) < 0.1, "level 0.5 is -6 dB");
  assert.equal(top.reverse, true);
  assert.equal(p.pads[13].mute, true, "v2 grid 1 is pad 14");
  assert.equal(p.pads[13].sample, "snare");
  assert.equal(p.pads[0].sample, "kick", "v2 grid 12 (bottom-left) is pad 1");
  assert.equal(p.pads[16].sample, null, "bank B stays empty");
  assert.equal(p.pads[1].filterType, "off", "an open v2 filter stays off");
  const out = join(dir, "v3.json");
  saveProject(out, p);
  assert.equal(JSON.parse(readFileSync(out, "utf8")).version, 3);
});

test("migrateV2 tolerates junk", () => {
  assert.equal(migrateV2(null).version, 3);
  assert.equal(migrateV2({ kit: { pads: "x" }, patterns: [[["a"]]], library: [1, "a.wav"] }).library.length, 1);
});

// ---------------------------------------------------------------------------
// Sequence edits, song edits and history
// ---------------------------------------------------------------------------

const TS: [number, number] = [4, 4];
const note = (tick: number, pad = 0, vel = 100, dur = 240): NoteEvent => ({ tick, pad, vel, dur });
function seqOf(bars: number, events: NoteEvent[], automation: AutoEvent[] = []): Sequence {
  return { bars, bpm: 120, events, automation };
}
const ticks = (s: Sequence) => s.events.map((e) => e.tick);

test("halfSeq halves the length and drops what was past the new end", () => {
  const s = seqOf(4, [note(0), note(3840), note(7680), note(11520)], [{ tick: 9000, pad: 0, param: "pan", value: 10 }]);
  const h = halfSeq(s, TS);
  assert.equal(h.bars, 2);
  assert.deepEqual(ticks(h), [0, 3840]);
  assert.equal(h.automation.length, 0);
  assert.equal(halfSeq(seqOf(1, [note(0)]), TS).bars, 1, "one bar cannot halve");
  assert.equal(s.events.length, 4, "the input is untouched");
});

test("doubleSeq duplicates the events into the new second half; Half Seq undoes it", () => {
  const s = seqOf(2, [note(0, 1), note(960, 2, 80), note(5000, 3)], [{ tick: 100, pad: 1, param: "volume", value: -6 }]);
  const d = doubleSeq(s, TS);
  assert.equal(d.bars, 4);
  assert.deepEqual(ticks(d), [0, 960, 5000, 7680, 8640, 12680]);
  assert.deepEqual(d.automation.map((a) => a.tick), [100, 7780]);
  assert.deepEqual(halfSeq(d, TS), s);
  assert.equal(doubleSeq(seqOf(128, []), TS).bars, 128, "no doubling past 128 bars");
});

test("halfSpeed doubles ticks, durations and bars; doubleSpeed halves them", () => {
  const s = seqOf(2, [note(0), note(480, 1, 100, 120), note(7000)]);
  const slow = halfSpeed(s, TS);
  assert.equal(slow.bars, 4);
  assert.deepEqual(ticks(slow), [0, 960, 14000]);
  assert.equal(slow.events[1].dur, 240);
  const fast = doubleSpeed(slow, TS);
  assert.deepEqual(fast, s);
  const one = doubleSpeed(seqOf(1, [note(960, 0, 100, 1)]), TS);
  assert.equal(one.bars, 1, "never under one bar");
  assert.deepEqual([one.events[0].tick, one.events[0].dur], [480, 1]);
  const long = halfSpeed(seqOf(128, [note(3840 * 100), note(3840 * 127 + 10, 0, 100, 960)]), TS);
  assert.equal(long.bars, 256, "past 128 bars, like a song export");
  assert.deepEqual(long.events.map((e) => [e.tick, e.dur]), [[3840 * 200, 480], [3840 * 254 + 20, 1920]], "no event is dropped");
  assert.equal(setBars(long, 4), long, "its length is fixed");
  const longest = seqOf(2048, [note(0)]);
  assert.equal(halfSpeed(longest, TS), longest, "the longest sequence cannot double");
});

test("timeCorrect snaps selected pads to Q, swings, shifts and wraps", () => {
  const s = seqOf(1, [note(10, 0), note(250, 0), note(470, 1), note(3830, 0)]);
  const all = timeCorrect(s, null, "1/16", 0, 50, TS);
  assert.deepEqual(ticks(all), [0, 0, 240, 480]);
  const padOnly = timeCorrect(s, [0], "1/8", 0, 50, TS);
  assert.deepEqual(padOnly.events.map((e) => [e.tick, e.pad]), [[0, 0], [0, 0], [470, 1], [480, 0]], "3830 rounds to 3840, the downbeat");
  const swung = timeCorrect(seqOf(1, [note(240), note(480), note(720)]), null, "1/16", 0, 60, TS);
  assert.deepEqual(ticks(swung), [288, 480, 768], "every second 16th moves by 10/50 of a 16th");
  const shifted = timeCorrect(seqOf(1, [note(0), note(3840 - 240)]), null, "1/16", 30, 50, TS);
  assert.deepEqual(ticks(shifted), [30, 3630]);
  assert.deepEqual(ticks(timeCorrect(seqOf(1, [note(0)]), null, "1/16", -10, 50, TS)), [3830], "a negative shift wraps");
  assert.deepEqual(ticks(timeCorrect(seqOf(1, [note(170)]), null, "1/8T", 0, 75, TS)), [320], "triplet Q is not swung");
});

test("erasePad, eraseRange, eraseSequence and eraseAutomation", () => {
  const s = seqOf(1, [note(0, 0), note(240, 1), note(480, 0), note(720, 1)], [
    { tick: 0, pad: 0, param: "pan", value: 5 },
    { tick: 0, pad: 0, param: "volume", value: -3 },
    { tick: 0, pad: 1, param: "pan", value: 5 },
  ]);
  assert.deepEqual(erasePad(s, 0).events.map((e) => e.pad), [1, 1]);
  assert.deepEqual(ticks(eraseRange(s, 240, 720)), [0, 720]);
  assert.deepEqual(ticks(eraseRange(s, 0, 500, 1)), [0, 480, 720]);
  const empty = eraseSequence(s);
  assert.deepEqual([empty.events.length, empty.automation.length, empty.bars], [0, 0, 1]);
  assert.deepEqual(eraseAutomation(s, 0, "pan").automation.map((a) => [a.pad, a.param]), [[0, "volume"], [1, "pan"]]);
});

test("copySequence and copyPad copy onto each target, deep and without touching the source", () => {
  const p = newProject();
  p.sequences[2] = seqOf(4, [note(0, 5)]);
  const q = copySequence(p, 2, [3, 7, 2]);
  assert.deepEqual(q.sequences[3], p.sequences[2]);
  assert.deepEqual(q.sequences[7], p.sequences[2]);
  q.sequences[3].events.push(note(1));
  assert.equal(p.sequences[2].events.length, 1);
  assert.equal(p.sequences[3].events.length, 0, "the input project is untouched");
  p.pads[0] = { ...defaultPad(), semi: 7, chop: { on: true, type: "manual", threshold: 50, points: [0, 0.5] } };
  const r = copyPad(p, 0, [1, 20]);
  assert.equal(r.pads[20].semi, 7);
  assert.notEqual(r.pads[1].chop, p.pads[0].chop);
  assert.equal(p.pads[1].semi, 0);
});

test("setBars keeps events past the new end; K1 steps 1, 2, 4 … 128", () => {
  const s = seqOf(4, [note(0), note(10000)]);
  const short = setBars(s, 1);
  assert.equal(short.bars, 1);
  assert.equal(short.events.length, 2);
  assert.equal(setBars(s, 999).bars, 128);
  assert.equal(setBars(seqOf(200, []), 4).bars, 200, "a song-made sequence over 128 bars is not editable");
  assert.equal(stepBars(4, 1), 8);
  assert.equal(stepBars(5, -1), 4);
  assert.equal(stepBars(128, 1), 128);
  assert.equal(stepBars(1, -1), 1);
});

test("step edit: eventsAtStep, nudge, setVelocity, removeEvent", () => {
  const s = seqOf(1, [note(0, 2), note(0, 1), note(250, 3), note(480, 4)]);
  assert.deepEqual(eventsAtStep(s, 0, "1/16"), [0, 1]);
  assert.deepEqual(eventsAtStep(s, 1, "1/16"), [2]);
  assert.deepEqual(eventsAtStep(s, 0, "1/8"), [0, 1, 2]);
  assert.equal(stepCount(s, "1/16", TS), 16);
  const moved = nudge(s, 2, 300, TS);
  assert.equal(moved.seq.events[moved.index].tick, 550);
  assert.equal(moved.seq.events[moved.index].pad, 3);
  assert.deepEqual(ticks(moved.seq), [0, 0, 480, 550]);
  const wrapped = nudge(s, 0, -10, TS);
  assert.equal(wrapped.seq.events[wrapped.index].tick, 3830);
  assert.equal(setVelocity(s, 3, 200).events[3].vel, 127);
  assert.equal(setVelocity(s, 3, 0).events[3].vel, 1);
  assert.deepEqual(removeEvent(s, 1).events.map((e) => e.pad), [2, 3, 4]);
  assert.equal(removeEvent(s, 9), s);
});

test("song insert goes after the highlight; remove keeps the cursor in range", () => {
  let r = songInsert([], 0, 4);
  assert.deepEqual(r, { song: [4], cursor: 0 });
  r = songInsert(r.song, r.cursor, 5);
  r = songInsert(r.song, 0, 6);
  assert.deepEqual(r, { song: [4, 6, 5], cursor: 1 });
  assert.deepEqual(songRemove([4, 6, 5], 2), { song: [4, 6], cursor: 1 });
  assert.deepEqual(songRemove([4], 0), { song: [], cursor: 0 });
});

test("songToSequence joins the song into the next free slot, over 128 bars if it must", () => {
  const p = newProject();
  p.sequences[0] = seqOf(2, [note(0, 0), note(8000, 9)], [{ tick: 10, pad: 0, param: "pan", value: 3 }]);
  p.sequences[1] = { ...seqOf(1, [note(960, 1)]), bpm: 90 };
  p.song = [0, 1, 0];
  const out = songToSequence(p);
  if (!out) throw new Error("no sequence made");
  assert.equal(out.index, 2);
  const s = out.project.sequences[2];
  assert.equal(s.bars, 5);
  assert.equal(s.bpm, 120, "the first entry's tempo");
  assert.deepEqual(s.events.map((e) => [e.tick, e.pad]), [[0, 0], [7680 + 960, 1], [11520, 0]], "hidden events are not carried");
  assert.deepEqual(s.automation.map((a) => a.tick), [10, 11530]);
  assert.equal(p.sequences[2].events.length, 0, "the input project is untouched");
  p.sequences[0].bars = 100;
  p.song = [0, 0];
  const long = songToSequence(p)!;
  assert.equal(long.project.sequences[long.index].bars, 200);
  const path = join(dir, "long.json");
  saveProject(path, long.project);
  assert.equal(loadProject(path).sequences[long.index].bars, 200, "a long song sequence survives a save");
  assert.equal(songToSequence({ ...p, song: [] }), null);
  p.song = [0, 2, 0];
  assert.equal(songToSequence(p)!.index, 3, "an empty sequence the song plays as a rest is not overwritten");
});

test("History: undo/redo snapshots, one snapshot per recording take, slice edits are not undone", () => {
  const h = new History(3);
  const p = newProject();
  assert.equal(h.undo(p), null);
  h.push(p); // record armed: one snapshot
  p.sequences[0].events.push(note(0), note(240), note(480)); // three recorded hits
  p.pads[0].chop = { on: true, type: "manual", threshold: 50, points: [0, 0.3] }; // a slice edit
  const undone = h.undo(p)!;
  assert.equal(undone.sequences[0].events.length, 0, "one undo removes the whole take");
  assert.deepEqual(undone.pads[0].chop.points, [0, 0.3], "the slice edit stays");
  const redone = h.redo(undone)!;
  assert.equal(redone.sequences[0].events.length, 3);
  assert.equal(h.canRedo, false);
  for (let i = 0; i < 5; i++) h.push(redone);
  let n = 0;
  while (h.undo(redone)) n++;
  assert.equal(n, 3, "the history keeps at most `limit` steps");
});
