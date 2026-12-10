// The interface driven through the worker engine host (the mode the app runs
// in), with the null sink: a pad hit, a Knob FX load, a recorded note and a
// Sample Record take from synthetic input.
import { TEST_ROOT } from "./testenv.ts";
import assert from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

const { link, PROJECT_ROOT } = await import("./ctx.ts");
const { pressControl, turnControl } = await import("./controls.ts");
const { syncEngine } = await import("./edit.ts");
const { makeState, padAt } = await import("./state.ts");
const { mirrorTransport } = await import("./transport.ts");

const state = makeState();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for the worker's status or events to make `ok` true. */
async function until(what: string, ok: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    mirrorTransport(state);
    if (ok()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

/** Presses a control the way a key does, then lets the engine catch up with the edit. */
function press(id: string, shift = false): void {
  pressControl(state, id, { shift });
  syncEngine(state);
}

/** Streams a 220 Hz tone into the input at the real-time rate the recorder expects. */
async function feed(seconds: number, amp: number): Promise<void> {
  const total = Math.round(seconds * 44100);
  const start = Date.now();
  let sent = 0;
  while (sent < total) {
    const due = Math.min(total, Math.round(((Date.now() - start) / 1000) * 44100) + 1024);
    while (sent < due) {
      const n = Math.min(1024, total - sent);
      const l = new Float32Array(n);
      for (let i = 0; i < n; i++) l[i] = amp * Math.sin(((sent + i) * 2 * Math.PI * 220) / 44100);
      link.feedInput(l, l.slice());
      sent += n;
    }
    await sleep(10);
  }
}

before(async () => {
  await link.start({ mode: "worker", sink: "null" });
  syncEngine(state);
  await until("the engine's first status", () => link.status !== null);
});

after(async () => {
  link.stopAll();
  await link.close();
});

test("the worker host runs: null sink, no afplay fallback", () => {
  assert.strictEqual(link.status?.sink, "null");
  assert.strictEqual(link.fallback, false);
  assert.ok(TEST_ROOT.length > 0);
});

test("worker: a pad hit becomes a sounding voice", async () => {
  press("pad13"); // the kick in the default kit
  await until("a voice with signal", () => (link.status?.voices ?? 0) > 0 && (link.status?.peakL ?? 0) > 0);
});

test("worker: FX SELECT loads a Knob FX and the engine echoes it", async () => {
  press("knobfx", true);
  assert.strictEqual(state.mode, "fxselect");
  const loads = link.fxEcho.knobLoads;
  turnControl(state, "encoder", 1);
  press("encoder");
  const name = state.project.knobFx.type;
  await until("the effect echo", () => link.fxEcho.knobLoads > loads && link.fxEcho.knobFx === name);
  assert.notStrictEqual(name, "Delay");
  pressControl(state, "back");
});

test("worker: SEQ RECORD and PLAY record a pad hit into the sequence", async () => {
  press("seqrecord");
  press("play");
  await until("recording", () => link.status?.recording === true);
  press("pad14");
  await until("the recorded note", () => state.project.sequences[state.curSeq].events.some((e) => e.pad === 13));
  press("stop");
  await until("stopped", () => link.status?.playing === false && !state.seqRecord);
});

test("worker: a Sample Record take from synthetic input lands on its pad as a 24-bit WAV", async () => {
  state.project.record = { ...state.project.record, source: "smoke device", thresholdDb: -96, monitor: "off" };
  press("samplerecord");
  assert.strictEqual(state.mode, "record");
  const before = padAt(state, 1).sample;
  press("pad2");
  await feed(0.4, 0.5);
  await until("the take running", () => link.status?.rec?.state === "recording" && link.status.rec.frames > 4410);
  press("pad2"); // the same pad stops
  await until("the take on pad 2", () => padAt(state, 1).sample !== before);
  const path = state.project.library.find((e) => e.id === padAt(state, 1).sample)?.path ?? "";
  const abs = resolve(PROJECT_ROOT, path);
  assert.ok(abs.startsWith(join(TEST_ROOT, "recordings")), abs);
  assert.ok(existsSync(abs));
  assert.strictEqual(readFileSync(abs).readUInt16LE(34), 24, "bits per sample");
  const audio = link.buffers.get(padAt(state, 1).sample!);
  assert.ok(audio && audio.frames > 4410, `${audio?.frames} frames`);
});

test("worker: Flex Beat starts on PAD 1 (Empty) each time it is entered", async () => {
  press("padfx", true);
  assert.strictEqual(state.mode, "flexbeat");
  turnControl(state, "k1", 10); // Loop: the effect stays until another pad is chosen
  assert.strictEqual(state.project.flexBeat.mode, "loop");
  press("pad5");
  await until("the effect pad", () => link.fxEcho.flexPad === 4);
  await sleep(300);
  assert.strictEqual(link.fxEcho.flexPad, 4);
  press("sample");
  press("padfx", true);
  await until("Empty on entry", () => link.fxEcho.flexPad === 0);
  press("sample");
});
