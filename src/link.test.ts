import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

// audio.ts reads these at load, so they are set before link.ts is imported.
const dir = mkdtempSync(join(tmpdir(), "term-mpc-link-"));
const fake = join(dir, "afplay");
const pidsFile = join(dir, "pids");
writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$$" >> "$TERM_MPC_TEST_PIDS"\nexec sleep 600\n');
chmodSync(fake, 0o755);
writeFileSync(pidsFile, "");
process.env.TERM_MPC_AFPLAY = fake;
process.env.TERM_MPC_TEST_PIDS = pidsFile;

const { EngineLink, padSound } = await import("./link.ts");
const { cloneProject, defaultPad, newProject, readProject, saveProject } = await import("./model.ts");
const { stopAllChildren } = await import("./proc.ts");

const ROOT = join(import.meta.dirname, "..");

function kitProject() {
  const p = newProject("link test");
  p.library.push({ id: "kick", path: "samples/kick.wav" });
  p.pads[0].sample = "kick";
  p.pads[1].sample = "kick";
  return p;
}

/** Renders `frames` and returns the peak seen since the last read. */
function peakAfter(link: InstanceType<typeof EngineLink>, frames: number): number {
  link.host!.render(frames);
  const s = link.host!.status;
  return Math.max(s.peakL, s.peakR);
}

async function started() {
  const link = new EngineLink({ root: ROOT });
  await link.start({ mode: "inline", sink: "null", manual: true });
  return link;
}

after(() => stopAllChildren());

test("pad edits reach the engine through sync", async () => {
  const link = await started();
  const p = kitProject();
  link.sync(p);
  assert.equal(link.fallback, false);

  link.padDown(p, 0, 127);
  assert.ok(peakAfter(link, 1024) > 0.05, "a loaded pad sounds");

  link.stopAll();
  peakAfter(link, 2048);
  p.pads[0].mute = true;
  link.sync(p);
  link.padDown(p, 0, 127);
  assert.equal(peakAfter(link, 1024), 0, "a muted pad is silent");
  assert.equal(link.host!.status.voices, 0);

  p.pads[0].mute = false;
  p.pads[0].volumeDb = -Infinity;
  link.sync(p);
  link.padDown(p, 0, 127);
  assert.equal(peakAfter(link, 1024), 0, "-INF level is silent");
  link.stopAll();
  peakAfter(link, 2048);

  // Undo swaps in a whole cloned project; the per-pad diff still applies it.
  const restored = cloneProject(p);
  restored.pads[0].volumeDb = 0;
  link.sync(restored);
  link.padDown(restored, 0, 127);
  assert.ok(peakAfter(link, 1024) > 0.05, "the swapped-in project is live");
  await link.close();
});

test("kit-level settings are sent when they change", async () => {
  const link = await started();
  const p = kitProject();
  link.sync(p);
  link.padDown(p, 0, 127);
  const loud = peakAfter(link, 1024);
  link.stopAll();
  peakAfter(link, 2048);

  p.mainVolume = 0;
  link.sync(p);
  peakAfter(link, 512); // the output gain ramps over one block
  link.padDown(p, 0, 127);
  assert.equal(peakAfter(link, 1024), 0, "main volume 0 mutes the output");
  assert.ok(loud > 0.05);
  await link.close();
});

test("Note On pads stop on padUp; one-shots ignore it", async () => {
  const link = await started();
  const p = kitProject();
  p.pads[0].noteOn = true;
  link.sync(p);
  link.padDown(p, 0, 127);
  link.padDown(p, 1, 127);
  link.host!.render(512);
  assert.equal(link.host!.status.voices, 2);
  link.padUp(0);
  link.padUp(1);
  link.host!.render(4096);
  assert.equal(link.host!.status.voices, 1, "only the one-shot (pad 2) is still sounding");
  await link.close();
});

test("a chopped pad still plays its whole region without a slice", async () => {
  const link = await started();
  const p = kitProject();
  p.pads[0].chop = { on: true, type: "regions4", threshold: 50, points: [0, 0.25, 0.5, 0.75] };
  link.sync(p);
  link.padDown(p, 0, 127, 3);
  link.host!.render(8192);
  const sliceVoices = link.host!.status.voices;
  link.stopAll();
  link.host!.render(2048);
  link.padDown(p, 0, 127);
  link.host!.render(8192);
  assert.equal(link.host!.status.voices, 1, "the whole 0.45 s kick is still playing after 8192 frames");
  assert.equal(sliceVoices, 0, "its last quarter (the quiet tail) has already ended");
  const path = join(dir, "chop.json");
  saveProject(path, p);
  assert.equal(readProject(path).project.pads[0].chop.type, "regions4", "the chop type survives a save");
  await link.close();
});

test("non-WAV files load through ffmpeg", async () => {
  const link = await started();
  const p = newProject();
  // samples/ only holds WAVs; an AIFF copy of the kick is made with ffmpeg.
  const aiff = join(dir, "kick.aiff");
  const { spawnSync } = await import("node:child_process");
  const made = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", join(ROOT, "samples/kick.wav"), aiff]);
  if (made.status !== 0) return; // no ffmpeg on this machine
  p.library.push({ id: "aiff", path: aiff });
  p.pads[0].sample = "aiff";
  link.sync(p);
  for (let i = 0; i < 100 && link.host!.status.voices === 0; i++) {
    await new Promise((r) => setTimeout(r, 50));
    link.sync(p);
    link.padDown(p, 0, 127);
    link.host!.render(256);
  }
  assert.ok(link.host!.status.voices > 0, "the AIFF pad sounds once decoded");
  await link.close();
});

test("with no sink, pads fall back to afplay and Note On kills it on release", async () => {
  const link = new EngineLink({ root: ROOT });
  process.env.TERM_MPC_SINK_BIN = join(dir, "no-such-sink");
  await link.start({ mode: "inline", sink: "native" });
  delete process.env.TERM_MPC_SINK_BIN;
  assert.equal(link.fallback, true);
  const p = kitProject();
  p.pads[0].noteOn = true;
  link.sync(p);
  link.padDown(p, 0, 100);
  const pids = () => readFileSync(pidsFile, "utf8").split("\n").filter(Boolean).map(Number);
  for (let i = 0; i < 40 && pids().length === 0; i++) await new Promise((r) => setTimeout(r, 50));
  const [pid] = pids();
  assert.ok(pid, "afplay was spawned");
  link.padUp(0);
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(pid, 0), "the held afplay is gone after release");

  // 16 Levels: an empty pad plays the source pad's sample.
  p.pads[0].noteOn = false;
  p.sixteenLevels = { on: true, type: "tune", pad: 0 };
  link.padDown(p, 7, 100);
  for (let i = 0; i < 40 && pids().length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(pids().length, 2, "the empty pad 8 sounded through 16 Levels");

  // The engine's sequencer still keeps time; its hits come back to be played through afplay.
  p.sixteenLevels.on = false;
  p.sequences[0].events = [{ tick: 0, pad: 1, vel: 100, dur: 240 }];
  link.sync(p);
  link.play();
  for (let i = 0; i < 40 && pids().length < 3; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(pids().length, 3, "the sequenced hit sounded through afplay");
  link.stop();
  await link.close();
});

test("sequences and transport settings are mirrored to the engine's sequencer", async () => {
  const link = await started();
  const p = kitProject();
  p.sequences[0].events = [{ tick: 0, pad: 0, vel: 127, dur: 240 }];
  link.sync(p);
  link.play();
  assert.ok(peakAfter(link, 1024) > 0.05, "the first event plays");
  link.stop(true); // a double STOP also silences the ringing kick
  peakAfter(link, 4096);
  assert.equal(link.host!.status.playing, false);

  p.bpm = 90;
  p.sequences[0].events = [{ tick: 960, pad: 1, vel: 127, dur: 240 }];
  link.sync(p);
  link.host!.render(256);
  assert.equal(link.host!.status.bpm, 90);
  link.play();
  assert.equal(peakAfter(link, 1024), 0, "the edited sequence no longer has a hit at the top");
  assert.ok(peakAfter(link, 30000) > 0.05, "beat 2 at 90 BPM (29400 frames) sounds");
  await link.close();
});

test("recorded hits come back into the project and are not sent back to the engine", async () => {
  const link = await started();
  const p = kitProject();
  link.sync(p);
  const sent: string[] = [];
  const send = link.host!.send.bind(link.host!);
  link.host!.send = (cmd) => (sent.push(cmd.type), send(cmd));
  link.record(true);
  link.play();
  assert.equal(link.transportSettled, false, "the status has not caught up with PLAY yet");
  link.host!.render(22050);
  assert.equal(link.transportSettled, true);
  assert.equal(link.host!.status.recording, true);
  link.padDown(p, 1, 90);
  link.host!.render(256);
  assert.deepEqual(p.sequences[0].events, [{ tick: 960, pad: 1, vel: 90, dur: 240 }]);
  link.sync(p);
  assert.ok(!sent.includes("setSequence"), "no echo of the engine's own edit");
  // An edit made on the UI side is sent.
  p.sequences[0].events.push({ tick: 1920, pad: 0, vel: 100, dur: 240 });
  link.sync(p);
  assert.equal(sent.filter((t) => t === "setSequence").length, 1);
  // A UI edit sent before a hit the engine just recorded has come back does not erase that hit.
  link.padDown(p, 0, 70);
  p.sequences[0].events.push({ tick: 2880, pad: 1, vel: 100, dur: 240 });
  link.sync(p);
  link.host!.render(256);
  const engineSeq = (link.host as unknown as { runner: { engine: { seq: { seqs: { events: unknown[] }[] } } } }).runner.engine.seq
    .seqs[0];
  assert.equal(p.sequences[0].events.length, 4);
  assert.deepEqual(engineSeq.events, p.sequences[0].events, "engine and project agree");
  await link.close();
});

test("padSound maps the pad onto afplay's controls", () => {
  const pad = { ...defaultPad(), start: 0.2, end: 0.6, semi: 12, volumeDb: -6, filterType: "lpf2" as const, cutoff: 64 };
  const s = padSound(pad);
  assert.equal(s.tune, 1);
  assert.ok(Math.abs(s.level - 0.501) < 0.01);
  assert.ok(Math.abs(s.filter - 64 / 127) < 1e-9);
  pad.chop = { on: true, type: "regions4", threshold: 50, points: [0, 0.5] };
  const slice = padSound(pad, 1);
  assert.ok(Math.abs(slice.start - 0.4) < 1e-9 && Math.abs(slice.end - 0.6) < 1e-9);
  assert.equal(padSound({ ...defaultPad() }).filter, 1, "filter off is fully open");
});

test("Sample Record through the link: settings, monitor, a take and Recall", async () => {
  const link = await started();
  const events: { type: string; [k: string]: unknown }[] = [];
  link.host!.onEvents((evs) => events.push(...evs));
  const p = newProject("rec");
  p.record.monitor = "auto";
  link.sync(p);
  const feed = (n: number, v: number) => {
    const l = new Float32Array(n).fill(v);
    link.feedInput(l, l.slice());
    link.host!.render(n);
  };
  feed(1024, 0.2);
  assert.equal(link.status!.rec?.monitoring, false, "Auto is silent until Sample Record has focus");
  link.setRecFocus(true);
  feed(1024, 0.2);
  assert.equal(link.status!.rec?.monitoring, true);
  assert.ok(link.status!.peakL > 0.19, "the input is monitored");

  p.record.thresholdDb = -10;
  link.sync(p);
  link.recPad(4);
  feed(1024, 0.2);
  assert.equal(link.status!.rec?.state, "waiting", "the project's threshold reached the engine");
  feed(1024, 0.5);
  link.recStop("pad");
  link.host!.render(256);
  const take = events.find((e) => e.type === "capture" && e.kind === "record") as { pad: number; l: Float32Array } | undefined;
  assert.ok(take);
  assert.equal(take.pad, 4);
  assert.equal(take.l.length, 1024);

  link.sampleRecall(9);
  link.host!.render(256);
  const recall = events.find((e) => e.type === "capture" && e.kind === "recall") as { l: Float32Array } | undefined;
  assert.equal(recall?.l.length, 4096);
  await link.close();
});
