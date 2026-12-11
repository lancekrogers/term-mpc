// Lesson 3 with real keys: every step in order, then out of order and wrong.
import "../testenv.ts";
import assert from "node:assert";
import { after, test } from "node:test";

const { harness, closeHarness } = await import("./harness.ts");
type H = Awaited<ReturnType<typeof harness>>;
after(closeHarness);

const LOOP_ROW = 3; // clap, hihat, kick, loop, snare, tick
function load(h: H, pad: string) {
  h.keys(pad, ";");
  for (let i = 0; i < LOOP_ROW; i++) h.keys("down");
  h.keys("enter", "escape");
}
function record(h: H, taps: string) {
  h.keys("ctrl+r");
  h.app.press("space");
  h.take(
    [...taps].map((k, i) => [0.1 + i * 0.5, k] as [number, string]),
    8,
  );
  h.keys(".");
  h.render(512);
}

test("chop a loop: each step done with real keys moves the lesson on, to the end", async () => {
  const h = await harness();
  h.open("chop");
  const seen = [h.at()];
  const go = (fn: () => void) => {
    fn();
    seen.push(h.at());
  };
  go(() => load(h, "z"));
  go(() => h.keys("5"));
  go(() => h.keys("i", "i"));
  go(() => h.keys("z", "x", "c"));
  go(() => h.keys("y", "y"));
  go(() => record(h, "cazxdcaf"));
  go(() => {
    h.keys("ctrl+w");
    h.app.press("space");
  });
  h.keys(".");
  assert.deepStrictEqual(seen, ["load", "open", "regions", "play", "trim", "record", "hear", "done"]);
  assert.ok(h.state.guide.done.includes("chop"));
});

test("chop a loop: wrong moves do not count, other pads and orders are fine, nothing gets stuck", async () => {
  const h = await harness();
  h.open("chop");
  // CHOP on an empty pad, and a kick loaded instead of the loop: not the loop.
  h.keys("5", "escape");
  assert.strictEqual(h.at(), "load");
  h.keys("x", ";", "down", "down", "enter", "escape");
  assert.strictEqual(h.at(), "load");
  // The loop on pad 2 works as well as pad 1.
  load(h, "x");
  assert.strictEqual(h.at(), "open");
  h.keys("5");
  assert.strictEqual(h.at(), "regions", "the default threshold chop is not the 8 slices asked for");
  // Moving a slice edge before cutting in 8 is not the trim step; cutting in 8 afterwards still is.
  h.keys("y");
  assert.strictEqual(h.at(), "regions");
  h.keys("i");
  assert.strictEqual(h.at(), "regions", "K3 up from MANUAL stays there");
  h.keys("k");
  assert.strictEqual(h.at(), "play");
  // Recording without slices (SEQ mode, plain pads) does not count for the slice beat.
  h.keys("ctrl+n");
  assert.strictEqual(h.at(), "trim");
  h.keys("k", "k");
  assert.strictEqual(h.at(), "trim", "changing the chop type is not trimming");
  h.keys("u");
  assert.strictEqual(h.at(), "record");
  h.keys("ctrl+w");
  record(h, "zxzx");
  assert.strictEqual(h.at(), "record", "SEQ pads pick sequences: no slices recorded");
  h.keys("ctrl+a", "x", "5");
  record(h, "zxcv");
  assert.strictEqual(h.at(), "hear");
  h.keys("ctrl+w", "x");
  h.app.press("space");
  h.render(2048);
  assert.strictEqual(h.at(), "hear", "playing an empty sequence is not hearing the beat");
  h.keys(".", "z");
  h.app.press("space");
  assert.strictEqual(h.at(), "done");
  assert.strictEqual(h.marks().play, "skip");
});

test("CHOP: after MANUAL was picked and left for REGIONS, trimming a slice does not make PAD 1 wipe the slices", async () => {
  const h = await harness();
  load(h, "z");
  h.keys("5", "i", "i", "i", "i");
  assert.strictEqual(h.state.project.pads[0].chop.type, "manual");
  h.keys("k", "k");
  assert.strictEqual(h.state.project.pads[0].chop.type, "regions8");
  h.keys("c", "y");
  assert.strictEqual(h.state.project.pads[0].chop.type, "manual");
  h.keys("z");
  assert.strictEqual(h.state.project.pads[0].chop.points.length, 8, "pad 1 played slice 1 and kept the eight slices");
  assert.match(h.state.status, /slice 1\/8/);
});
