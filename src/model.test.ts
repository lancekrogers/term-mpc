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
      events: [{ tick: 99999, pad: 1 }, { tick: 900, pad: 300, vel: 0 }, { pad: 1 }, null],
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
  assert.equal(q.sequences[0].events.length, 1, "an event past the end (1 bar of 1/4) is dropped");
  assert.deepEqual(q.sequences[0].events[0], { tick: 900, pad: 127, vel: 1, dur: 240 });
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
