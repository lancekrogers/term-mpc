// Sample Record through the engine with synthetic input only: every buffer is
// generated here and fed with the `input` command, as the app's stream does.
import assert from "node:assert";
import { describe, test } from "node:test";
import { newProject, type Project } from "../model.ts";
import { SR } from "./dsp.ts";
import { Engine, type EngineCommand, type EngineEvent, type FxSlot } from "./engine.ts";
import { EngineHost } from "./host.ts";
import { installRecorder, landingMode, recConfigOf, RESAMPLE_SOURCE, type RecCapture, type RecConfig } from "./record.ts";

const BLOCK = 256;
const LOOP = 176400; // 2 bars at 120 BPM

function setup(cfg: Partial<RecConfig> = {}, project: Project = newProject()) {
  const e = new Engine();
  const rec = installRecorder(e);
  e.apply({ type: "setProject", project });
  e.apply({ type: "recConfig", source: "mic", ...cfg } as EngineCommand);
  e.drain();
  return { e, rec };
}

/** Runs `blocks` blocks; `input(frame, i)` gives the input sample for absolute frame `frame`. */
function run(e: Engine, blocks: number, input?: (frame: number) => number, block = BLOCK) {
  const outL = new Float32Array(blocks * block);
  const outR = new Float32Array(blocks * block);
  const bl = new Float32Array(block);
  const br = new Float32Array(block);
  for (let b = 0; b < blocks; b++) {
    if (input) {
      const l = new Float32Array(block);
      for (let i = 0; i < block; i++) l[i] = input(e.currentFrame + i);
      e.apply({ type: "input", l, r: l.slice() } as EngineCommand);
    }
    e.process(bl, br, block);
    outL.set(bl, b * block);
    outR.set(br, b * block);
  }
  return { l: outL, r: outR };
}

function captures(events: EngineEvent[]): RecCapture[] {
  return events.filter((ev) => ev.type === "capture") as unknown as RecCapture[];
}
const cmd = (c: Record<string, unknown>) => c as EngineCommand;
/** Input that encodes its own frame number, so a take shows where it started. */
const stamp = (frame: number) => (frame + 1) / 1e6;

describe("Sample Record", () => {
  test("threshold auto-start begins on the first sample above the threshold", () => {
    const { e } = setup({ thresholdDb: -20 });
    const loud = 1000 + 3 * BLOCK + 77;
    e.apply(cmd({ type: "recPad", pad: 5 }));
    assert.equal(e.status().rec?.state, "waiting");
    run(e, 40, (f) => (f >= loud ? 0.5 : 0.01));
    assert.equal(e.status().rec?.state, "recording");
    e.apply(cmd({ type: "recPad", pad: 5 }));
    const [take] = captures(e.drain());
    assert.ok(take, "a take is emitted");
    assert.equal(take.pad, 5);
    assert.equal(take.kind, "record");
    assert.equal(take.stop, "pad");
    assert.equal(take.l[0], 0.5);
    assert.equal(take.l.length, 40 * BLOCK - loud);
    assert.ok(take.l.buffer instanceof SharedArrayBuffer);
  });

  test("threshold at -96 dB records from the tap, silence included", () => {
    const { e } = setup({ thresholdDb: -96 });
    e.apply(cmd({ type: "recPad", pad: 0 }));
    run(e, 10, () => 0);
    e.apply(cmd({ type: "recStop", how: "sampleRecord" }));
    const [take] = captures(e.drain());
    assert.equal(take.l.length, 10 * BLOCK);
    assert.equal(take.stop, "sampleRecord");
    assert.equal(landingMode("sampleRecord"), "sample");
    assert.equal(landingMode("pad"), "sampleRecord");
    assert.equal(landingMode("stop"), "sampleRecord");
  });

  test("the threshold indicator lights while the source is above it", () => {
    const { e } = setup({ thresholdDb: -12 });
    run(e, 4, () => 0.1);
    assert.equal(e.status().rec?.signal, false);
    run(e, 1, () => 0.5);
    assert.equal(e.status().rec?.signal, true);
    run(e, 30, () => 0);
    assert.equal(e.status().rec?.signal, false);
    const lit = e.drain().filter((ev) => ev.type === "sampleRec").map((ev) => (ev as { signal: boolean }).signal);
    assert.deepEqual(lit, [true, false]);
  });

  test("Free takes stop at the cap", () => {
    const { e } = setup({ maxSeconds: 0.5 });
    e.apply(cmd({ type: "recPad", pad: 1 }));
    run(e, 100, () => 0.25);
    const [take] = captures(e.drain());
    assert.equal(take.l.length, SR / 2);
    assert.equal(take.stop, "length");
  });

  test("Seq length while stopped is exactly the sequence's length", () => {
    const { e } = setup({ length: "seq" });
    e.apply(cmd({ type: "recPad", pad: 2 }));
    run(e, Math.ceil(LOOP / BLOCK) + 4, stamp);
    const [take] = captures(e.drain());
    assert.equal(take.l.length, LOOP);
    assert.equal(take.stop, "length");
    assert.ok(Math.abs(take.l[0] * 1e6 - 1) < 0.01, "starts at the tap");
  });

  // 120 BPM: the 2-bar loop is 176400 frames (a wrap mid-block at 256, on a boundary at 80).
  // 97 BPM: the loop end falls between frames. The sequencer reports whole ticks, so the
  // start is placed within half a tick of the loop end.
  for (const [bpm, block] of [
    [120, 256],
    [120, 80],
    [97, 256],
  ]) {
    test(`Seq length while playing starts at the end of the loop (${bpm} BPM, block ${block})`, () => {
      const p = newProject();
      p.bpm = bpm;
      const { e } = setup({ length: "seq" }, p);
      const tpf = (960 * bpm) / 60 / SR;
      const loop = 7680 / tpf;
      e.apply(cmd({ type: "play" }));
      const before = Math.floor(loop / 3 / block);
      run(e, before, stamp, block);
      e.apply(cmd({ type: "recPad", pad: 3 }));
      const rec = e.status().rec;
      assert.equal(rec?.state, "waiting");
      assert.ok(Math.abs((rec?.startIn ?? 0) - (loop - before * block)) <= 1 / tpf + 1, "startIn within one tick");
      run(e, Math.ceil((2 * loop) / block) + 4 - before, stamp, block);
      const [take] = captures(e.drain());
      assert.ok(take, "a take is emitted");
      const started = Math.round(take.l[0] * 1e6 - 1);
      assert.ok(Math.abs(started - loop) <= 0.5 / tpf + 1, `starts at the loop end ${loop} (got ${started})`);
      assert.equal(take.l.length, Math.round(loop));
    });
  }

  test("Seq wait falls back to the threshold when the transport stops", () => {
    const { e } = setup({ length: "seq", thresholdDb: -20 });
    e.apply(cmd({ type: "play" }));
    run(e, 10, () => 0);
    e.apply(cmd({ type: "recPad", pad: 3 }));
    e.apply(cmd({ type: "stop" }));
    run(e, 10, () => 0);
    assert.equal(e.status().rec?.state, "waiting");
    assert.equal(e.status().rec?.startIn, -1);
    run(e, 2, () => 0.5);
    assert.equal(e.status().rec?.state, "recording");
  });

  test("tapping other pads while recording drops chop points", () => {
    const { e } = setup();
    e.apply(cmd({ type: "recPad", pad: 0 }));
    run(e, 10, () => 0.1);
    e.apply(cmd({ type: "recPad", pad: 4 }));
    run(e, 10, () => 0.1);
    e.apply(cmd({ type: "recPad", pad: 7 }));
    e.apply(cmd({ type: "recPad", pad: 7 }));
    run(e, 20, () => 0.1);
    assert.equal(e.status().rec?.chops, 2);
    e.apply(cmd({ type: "recPad", pad: 0 }));
    const [take] = captures(e.drain());
    assert.equal(take.l.length, 40 * BLOCK);
    assert.deepEqual(take.points, [0, 0.25, 0.5]);
  });

  test("Resample records exactly what the engine output", () => {
    const { e } = setup({ source: RESAMPLE_SOURCE });
    const tone = new Float32Array(SR / 4);
    for (let i = 0; i < tone.length; i++) tone[i] = 0.4 * Math.sin((2 * Math.PI * 330 * i) / SR) * (1 - i / tone.length);
    e.apply({ type: "loadSample", id: "t", l: tone, r: tone.slice() });
    e.apply({ type: "setPad", pad: 0, params: { sample: "t", pan: 20 } });
    e.apply(cmd({ type: "recPad", pad: 9 }));
    e.apply({ type: "padDown", pad: 0, vel: 100 });
    const out = run(e, 50);
    e.apply(cmd({ type: "recStop" }));
    const [take] = captures(e.drain());
    assert.equal(take.source, RESAMPLE_SOURCE);
    assert.deepEqual(Array.from(take.l), Array.from(out.l));
    assert.deepEqual(Array.from(take.r), Array.from(out.r));
    assert.ok(Math.max(...take.l) > 0.1);
  });

  test("Recall returns the last 25 s of the selected source", () => {
    const { e } = setup();
    const blocks = Math.ceil((30 * SR) / BLOCK);
    run(e, blocks, stamp);
    assert.equal(e.status().recall, 25);
    e.apply(cmd({ type: "sampleRecall", pad: 12 }));
    const [take] = captures(e.drain());
    assert.equal(take.kind, "recall");
    assert.equal(take.pad, 12);
    assert.equal(take.l.length, 25 * SR);
    const end = blocks * BLOCK;
    assert.ok(Math.abs(take.l[take.l.length - 1] * 1e6 - end) < 0.1);
    assert.ok(Math.abs(take.l[0] * 1e6 - (end - 25 * SR + 1)) < 0.1);

    e.apply(cmd({ type: "recConfig", source: "another device" }));
    assert.equal(e.status().recall, 0);
    e.apply(cmd({ type: "sampleRecall", pad: 12 }));
    assert.deepEqual(
      e.drain().filter((ev) => ev.type !== "sampleRec").map((ev) => ev.type),
      ["recallEmpty"],
    );
  });

  test("Recall on Resample holds the output", () => {
    const { e } = setup({ source: RESAMPLE_SOURCE });
    const click = new Float32Array(1000).fill(0.3);
    e.apply({ type: "loadSample", id: "c", l: click, r: click.slice() });
    e.apply({ type: "setPad", pad: 0, params: { sample: "c" } });
    run(e, 20);
    e.apply({ type: "padDown", pad: 0, vel: 127 });
    const out = run(e, 20);
    e.apply(cmd({ type: "sampleRecall", pad: 1 }));
    const [take] = captures(e.drain());
    assert.deepEqual(Array.from(take.l), Array.from(out.l));
  });

  test("Monitor Off/Auto/On and the Resample source", () => {
    const heard = (cfg: Partial<RecConfig>) => {
      const { e } = setup(cfg);
      const out = run(e, 8, () => 0.2);
      return Math.max(...out.l.subarray(4 * BLOCK));
    };
    assert.equal(heard({ monitor: "off", focused: true }), 0);
    assert.equal(heard({ monitor: "auto", focused: false }), 0);
    assert.ok(heard({ monitor: "auto", focused: true }) > 0.19);
    assert.ok(heard({ monitor: "on", focused: false }) > 0.19);
    assert.equal(heard({ monitor: "on", source: RESAMPLE_SOURCE }), 0);
  });

  test("the recorder's monitor survives a project send", () => {
    const { e } = setup({ monitor: "auto", focused: true });
    e.apply({ type: "setProject", project: newProject() });
    const out = run(e, 4, () => 0.2);
    assert.ok(Math.max(...out.l.subarray(BLOCK)) > 0.19);
  });

  test("Rec Input Effects records the input through the input effect", () => {
    const double: FxSlot = {
      process(l, r, n) {
        for (let i = 0; i < n; i++) {
          l[i] *= 2;
          r[i] *= 2;
        }
      },
    };
    for (const inputFx of [false, true]) {
      const { e, rec } = setup({ inputFx });
      rec.inputFx = double;
      e.apply(cmd({ type: "recPad", pad: 0 }));
      run(e, 4, () => 0.1);
      e.apply(cmd({ type: "recStop" }));
      const [take] = captures(e.drain());
      assert.ok(Math.abs(take.l[100] - (inputFx ? 0.2 : 0.1)) < 1e-6);
    }
  });

  test("Manual chop marks the playhead of the playing pad", () => {
    const { e } = setup();
    e.apply({ type: "loadSample", id: "s", l: new Float32Array(SR), r: new Float32Array(SR) });
    e.apply({ type: "setPad", pad: 0, params: { sample: "s", start: 0, end: 0.5, semi: 12 } });
    e.apply(cmd({ type: "chopPlay", pad: 0 }));
    run(e, 20);
    e.apply(cmd({ type: "chopMark", latency: BLOCK }));
    const mark = e.drain().find((ev) => ev.type === "chopMark") as { pad: number; point: number } | undefined;
    assert.ok(mark);
    assert.equal(mark.pad, 0);
    assert.ok(Math.abs(mark.point - (19 * BLOCK * 2) / (SR / 2)) < 1e-9);
  });

  test("tapping the recording pad while waiting cancels with nothing emitted", () => {
    const { e } = setup({ thresholdDb: -10 });
    e.apply(cmd({ type: "recPad", pad: 0 }));
    run(e, 4, () => 0.01);
    e.apply(cmd({ type: "recPad", pad: 0 }));
    assert.equal(captures(e.drain()).length, 0);
    assert.equal(e.status().rec?.state, "idle");
  });

  test("malformed commands are ignored", () => {
    const { e } = setup();
    e.apply(cmd({ type: "input", l: [0.5, 0.5], r: null }));
    e.apply(cmd({ type: "input", l: new Float32Array(4), r: new Float32Array(2) }));
    e.apply(cmd({ type: "recPad", pad: "x" }));
    e.apply(cmd({ type: "recPad", pad: -1 }));
    e.apply(cmd({ type: "sampleRecall", pad: 1.5 }));
    e.apply(cmd({ type: "chopPlay", pad: 999 }));
    e.apply(cmd({ type: "chopMark", latency: "soon" }));
    e.apply(cmd({ type: "recConfig", thresholdDb: "loud", monitor: "maybe", length: 3 }));
    run(e, 2);
    assert.equal(e.status().rec?.state, "idle");
    assert.equal(e.status().inputPeak, 0);
    assert.deepEqual(e.drain().filter((ev) => ev.type !== "sampleRec"), []);
    e.apply(cmd({ type: "recPad", pad: 0 }));
    run(e, 1, () => 0.1);
    e.apply(cmd({ type: "recStop", how: "explode" }));
    assert.equal(captures(e.drain())[0].stop, "stop");
  });

  test("input queued past about 93 ms is dropped, not delayed", () => {
    const { e, rec } = setup();
    for (let k = 0; k < 10; k++) e.apply(cmd({ type: "input", l: new Float32Array(1024).fill(0.1), r: new Float32Array(1024).fill(0.1) }));
    assert.equal(rec.dropped, 5 * 1024);
    run(e, 20);
    e.apply(cmd({ type: "input", l: new Float32Array(1024).fill(0.1), r: new Float32Array(1024).fill(0.1) }));
    assert.equal(rec.dropped, 5 * 1024, "accepted again once drained");
  });

  test("cancel discards the take and reports idle", () => {
    const { e } = setup();
    e.apply(cmd({ type: "recPad", pad: 0 }));
    run(e, 2, () => 0.1);
    e.drain();
    e.apply(cmd({ type: "recCancel" }));
    const evs = e.drain();
    assert.equal(captures(evs).length, 0);
    assert.equal((evs.at(-1) as { state?: string }).state, "idle");
  });

  test("recConfigOf carries the project's settings", () => {
    const p = newProject();
    p.record = { source: "Mic", length: "seq", thresholdDb: -40, monitor: "on", inputFx: true };
    assert.deepEqual(recConfigOf(p, true, 60), { ...p.record, focused: true, maxSeconds: 60 });
  });

  test("in the worker: input in, a shared-buffer take out", async () => {
    const host = await EngineHost.start({ mode: "worker", sink: "null" });
    try {
      assert.equal(host.mode, "worker");
      const events: EngineEvent[] = [];
      host.onEvents((evs) => events.push(...evs));
      const until = async (ok: () => boolean, what: string) => {
        for (let t = 0; t < 300 && !ok(); t++) await new Promise((r) => setTimeout(r, 10));
        assert.ok(ok(), what);
      };
      host.send(cmd({ type: "recConfig", source: "mic" }));
      host.send(cmd({ type: "recPad", pad: 2 }));
      for (let k = 0; k < 4; k++) host.send(cmd({ type: "input", l: new Float32Array(1024).fill(0.25), r: new Float32Array(1024).fill(0.25) }));
      await until(() => (host.status.rec?.frames ?? 0) >= 4096, "the worker recorded the input");
      host.send(cmd({ type: "recStop", how: "pad" }));
      await until(() => captures(events).length > 0, "a capture event arrived");
      const [take] = captures(events);
      assert.equal(take.pad, 2);
      assert.equal(take.l.length, 4096);
      assert.equal(take.l[0], 0.25);
      assert.ok(take.l.buffer instanceof SharedArrayBuffer);
    } finally {
      await host.close();
    }
  });
});

test("a take stopped before any audio arrives reports that nothing was recorded", () => {
  const { e } = setup({ thresholdDb: -20 });
  e.apply(cmd({ type: "recPad", pad: 3 }));
  run(e, 4, () => 0.001);
  e.apply(cmd({ type: "recStop", how: "stop" }));
  const events = e.drain();
  assert.equal(captures(events).length, 0);
  const empty = events.find((ev) => ev.type === "recEmpty") as unknown as { pad: number; waiting: boolean; thresholdDb: number };
  assert.deepEqual([empty?.pad, empty?.waiting, empty?.thresholdDb], [3, true, -20]);
});
