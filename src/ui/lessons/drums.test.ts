// Lesson 2 with real keys: every step in order, then out of order and wrong.
import "../testenv.ts";
import assert from "node:assert";
import { after, test } from "node:test";

const { harness, closeHarness } = await import("./harness.ts");
type H = Awaited<ReturnType<typeof harness>>;
after(closeHarness);

/** Arms, plays through the count-in bar when it is on, taps, stops. */
function record(h: H, taps: [number, string][], beats: number) {
  const lead = h.state.project.countIn ? 4 : 0;
  h.keys("ctrl+r");
  h.app.press("space");
  h.take(
    taps.map(([b, k]) => [b + lead, k]),
    beats + lead,
  );
  h.keys(".");
  h.render(512);
}
const BEAT_TAKE: [number, string][] = [
  [0.3, "z"],
  [1.1, "x"],
  [2.27, "z"],
  [3.05, "x"],
  [4.3, "z"],
  [5.1, "x"],
];
const HATS: [number, string][] = [
  [0.1, "c"],
  [0.6, "c"],
  [1.1, "c"],
  [1.55, "c"],
];

test("finger drumming: each step done with real keys moves the lesson on, to the end", async () => {
  const h = await harness();
  h.open("drums");
  assert.strictEqual(h.state.guide.lesson, "drums");
  assert.ok(h.state.project.pads[0].sample, "the lesson opens with the kit on the pads");
  const seen: string[] = [h.at()];
  const go = (fn: () => void) => {
    fn();
    seen.push(h.at());
  };
  go(() => h.keys("ctrl+w"));
  go(() => h.keys("T"));
  go(() => h.keys("V"));
  go(() => record(h, BEAT_TAKE, 8));
  go(() => record(h, HATS, 4));
  go(() => h.keys("ctrl+z"));
  go(() => h.keys("ctrl+r", "backspace", "x", "ctrl+r"));
  go(() => h.keys("@", "8", "9"));
  go(() => h.keys("i", "i", "i", "i", "i", "i", "i", "i"));
  assert.deepStrictEqual(seen, ["seq", "metro", "countin", "record", "overdub", "undo", "erase", "quantize", "swing", "done"]);
  assert.ok(Object.values(h.marks()).every((m) => m === "done"));
  assert.ok(h.state.guide.done.includes("drums"), "the lesson is marked finished");
  assert.match(h.screen(), /FINGER DRUMMING {2}done/);
});

test("finger drumming: out of order is kept, wrong moves do not count, nothing gets stuck", async () => {
  const h = await harness();
  h.open("drums");
  h.keys("ctrl+w");
  // A beat before the metronome: kept, but the lesson still asks for the metronome first.
  record(h, BEAT_TAKE, 8);
  assert.strictEqual(h.at(), "metro");
  assert.strictEqual(h.marks().record, "done");
  h.keys("T", "V");
  assert.strictEqual(h.at(), "overdub", "the beat already recorded is not asked for again");
  // Overdubbing only one note is not an overdub yet.
  record(h, [[0.5, "c"]], 4);
  assert.strictEqual(h.at(), "overdub");
  record(h, HATS, 4);
  assert.strictEqual(h.at(), "undo");
  // Erasing while not armed erases a whole sequence (SEQ 1 here): not the step, and undo brings it back without counting as the undo step.
  h.keys("backspace", "z");
  assert.strictEqual(h.state.project.sequences[0].events.length, 0);
  assert.strictEqual(h.at(), "undo");
  h.keys("ctrl+z");
  assert.ok(h.state.project.sequences[0].events.length > 0);
  assert.strictEqual(h.at(), "undo", "undoing the wipe is not undoing the overdub");
  h.keys("ctrl+z");
  assert.strictEqual(h.at(), "erase");
  // Time correct before erasing: done early and kept; the erase is still asked for.
  h.keys("@", "8", "9");
  assert.strictEqual(h.marks().quantize, "done");
  assert.strictEqual(h.at(), "erase");
  // Skip and back: never stuck.
  h.keys("ctrl+n");
  assert.strictEqual(h.at(), "swing");
  h.keys("ctrl+b");
  assert.strictEqual(h.at(), "quantize", "back reopens the step before, even one already done");
  h.render(2048);
  assert.strictEqual(h.at(), "quantize", "and it stays open until something changes");
  h.keys("ctrl+b");
  assert.strictEqual(h.at(), "erase");
  h.keys("ctrl+r", "backspace", "x", "ctrl+r");
  assert.strictEqual(h.at(), "swing");
  h.keys("i");
  assert.strictEqual(h.at(), "done");
});
