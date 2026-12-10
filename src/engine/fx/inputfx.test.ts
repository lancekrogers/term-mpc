// Rec Input Effects: the recorded input runs through a second Knob FX that
// follows the engine's own, so the effect is printed into the take.
import assert from "node:assert";
import { test } from "node:test";
import { newProject } from "../../model.ts";
import { SR } from "../dsp.ts";
import { Engine, type EngineCommand, type EngineEvent } from "../engine.ts";
import { installRecorder } from "../record.ts";
import { installFx } from "./index.ts";

const BLOCK = 256;
const cmd = (c: Record<string, unknown>) => c as EngineCommand;

function take(inputFx: boolean, setup: (e: Engine) => void): Float32Array {
  const e = new Engine();
  const fx = installFx(e);
  installRecorder(e).inputFx = fx.inputFx;
  e.apply({ type: "setProject", project: newProject() });
  e.apply(cmd({ type: "recConfig", source: "mic", inputFx }));
  setup(e);
  e.drain();
  e.apply(cmd({ type: "recPad", pad: 0 }));
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  for (let b = 0; b < 80; b++) {
    const input = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) input[i] = 0.5 * Math.sin((2 * Math.PI * 6000 * (e.currentFrame + i)) / SR);
    e.apply(cmd({ type: "input", l: input, r: input.slice() }));
    e.process(l, r, BLOCK);
  }
  e.apply(cmd({ type: "recPad", pad: 0 }));
  const capture = e.drain().find((ev: EngineEvent) => ev.type === "capture") as { l: Float32Array } | undefined;
  assert.ok(capture, "the take is emitted");
  return capture.l;
}

function rms(x: Float32Array, from: number): number {
  let s = 0;
  for (let i = from; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, x.length - from));
}

const lowPass = (e: Engine) => {
  e.apply(cmd({ type: "knobFx.load", name: "LP Filter" }));
  e.apply(cmd({ type: "knobFx.param", index: 0, value: 0 }));
  e.apply(cmd({ type: "knobFx.on", on: true }));
};

test("Rec Input Effects prints the loaded Knob FX into the take", () => {
  const dry = take(false, lowPass);
  const wet = take(true, lowPass);
  assert.ok(dry.length > 4096 && wet.length > 4096);
  assert.ok(rms(dry, 2048) > 0.3, `dry take keeps the input (${rms(dry, 2048)})`);
  assert.ok(rms(wet, 2048) < 0.05 * rms(dry, 2048), `wet take is low-passed (${rms(wet, 2048)})`);
});

test("the input effect is off while Knob FX is off", () => {
  const off = take(true, (e) => {
    e.apply(cmd({ type: "knobFx.load", name: "LP Filter" }));
    e.apply(cmd({ type: "knobFx.param", index: 0, value: 0 }));
  });
  assert.ok(rms(off, 2048) > 0.3);
});
