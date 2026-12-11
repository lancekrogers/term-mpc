// Lesson 1 with real keys: the path the first-song demo takes, then a run
// that wanders and does things out of order.
import "../testenv.ts";
import assert from "node:assert";
import { after, test } from "node:test";

const { harness, closeHarness } = await import("./harness.ts");
const { offerGuide } = await import("../guide.ts");
const { sui } = await import("../screens/sample-state.ts");
type H = Awaited<ReturnType<typeof harness>>;
after(closeHarness);

function record(h: H, keys: string, seq?: string) {
  if (seq) h.keys(seq);
  h.keys("ctrl+r");
  h.app.press("space");
  h.take(
    [...keys].map((k, i) => [0.2 + i * 0.5, k] as [number, string]),
    8,
  );
  h.keys(".");
  h.render(512);
}

const loadKit = (h: H) => h.keys("$", "enter", "right", "enter", "9");
async function resample(h: H, pad: string) {
  h.keys("E", pad);
  await h.wait(() => sui(h.state).rendering < 0);
}
async function exportSong(h: H) {
  h.keys("7", "8");
  h.type("mix");
  h.keys("enter");
  await h.wait(() => h.state.seqUi.progress === null && h.state.guide.exported !== null);
}

test("first song: an empty project opens it, and each step done with real keys moves it on, to the end", async () => {
  const h = await harness();
  offerGuide(h.state);
  assert.strictEqual(h.state.guide.lesson, "first-song");
  const seen = [h.at()];
  const step = async (fn: () => void | Promise<void>) => {
    await fn();
    seen.push(h.at());
  };
  await step(() => loadKit(h));
  await step(() => record(h, "zcxczcxc", "ctrl+w"));
  await step(() => resample(h, "4"));
  await step(() => record(h, "4zvz4zvz", "x"));
  await step(() => h.keys("R", "z", "9", "x", "9"));
  await step(() => exportSong(h));
  await step(() => {
    h.keys("$", "right", "enter");
    h.type("Lesson Song");
    h.keys("enter");
  });
  assert.deepStrictEqual(seen, ["sounds", "beat", "take", "second", "song", "export", "save", "done"]);
  assert.match(h.screen(), /FIRST SONG {2}done/);
  assert.ok(h.state.guide.done.includes("first-song"));
});

test("first song: out of order and wrong moves do not tick a step; the path still finishes", async () => {
  const h = await harness();
  offerGuide(h.state);
  // A pad with no sound, a sequence with no notes: nothing is ticked.
  h.keys("z", "ctrl+w", "ctrl+r");
  h.app.press("space");
  h.render(4 * 22050);
  h.keys(".");
  h.render(512);
  assert.strictEqual(h.at(), "sounds");
  assert.deepStrictEqual(h.marks(), {});
  // A song before any beat: SONG and its insert work, but an entry of an empty sequence is not the song step.
  h.keys("escape", "R", "z", "9");
  assert.deepStrictEqual(h.marks(), {});
  h.keys("escape");
  loadKit(h);
  assert.strictEqual(h.at(), "beat");
  // A loaded file is not a recorded sample.
  h.keys("ctrl+a", "x", ";", "enter");
  assert.strictEqual(h.at(), "beat");
  record(h, "zxzx", "ctrl+w");
  record(h, "zvzv", "x");
  assert.strictEqual(h.marks().second, "done", "the second sequence counts before the sample");
  assert.strictEqual(h.at(), "take");
  await resample(h, "4");
  assert.strictEqual(h.at(), "song");
  h.keys("R", "z", "9", "x", "9");
  await exportSong(h);
  h.keys("$", "right", "enter");
  h.type("Wander");
  h.keys("enter");
  assert.strictEqual(h.at(), "done");
});
