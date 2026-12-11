// Lesson 6 with real keys: every step in order, then out of order and wrong.
import "../testenv.ts";
import assert from "node:assert";
import { after, test } from "node:test";

const { harness, closeHarness } = await import("./harness.ts");
const { sui } = await import("../screens/sample-state.ts");
type H = Awaited<ReturnType<typeof harness>>;
after(closeHarness);

function claps(h: H) {
  h.keys("ctrl+r");
  h.app.press("space");
  h.take(
    [
      [0.5, "v"],
      [1.5, "v"],
    ],
    4,
  );
  h.keys(".");
  h.render(512);
}
async function exportSong(h: H, name: string) {
  h.keys("7", "8");
  h.type(name);
  h.keys("enter");
  await h.wait(() => h.state.guide.exported !== null);
}
async function resample(h: H) {
  h.keys("E", "4");
  await h.wait(() => sui(h.state).rendering < 0);
}
const group = (h: H, pad: string) => h.keys(pad, "8", "8", "u");

test("build a song: each step done with real keys moves the lesson on, to the end", async () => {
  const h = await harness();
  h.open("song");
  assert.ok(h.state.project.sequences[0].events.length > 0, "SEQ 1 starts with a beat");
  const seen = [h.at()];
  const go = async (fn: () => void | Promise<void>) => {
    await fn();
    seen.push(h.at());
  };
  await go(() => h.keys("ctrl+w", "shift+backspace", "x", "backspace"));
  await go(() => {
    h.keys("x");
    claps(h);
  });
  await go(() => h.keys("ctrl+a", "m", "c", "m"));
  await go(() => {
    group(h, "c");
    h.keys("w", "u");
  });
  await go(() => h.keys("R", "z", "9", "x", "9", "z", "9"));
  await go(() => {
    h.keys("p");
    h.render(4096);
    h.keys(".");
  });
  await go(() => exportSong(h, "my song"));
  await go(() => resample(h));
  assert.deepStrictEqual(seen, ["copy", "vary", "mute", "group", "chain", "play", "export", "resample", "done"]);
});

test("build a song: wrong moves do not count, out of order is kept, nothing gets stuck", async () => {
  const h = await harness();
  h.open("song");
  // SEQ 1 played alone is not the song; a one-entry song is not the chain.
  h.keys("ctrl+w");
  h.app.press("space");
  h.render(4096);
  h.keys(".", "R", "z", "9");
  assert.strictEqual(h.at(), "copy");
  assert.strictEqual(h.marks().play, undefined);
  // Pressing COPY and cancelling copies nothing.
  h.keys("ctrl+w", "shift+backspace", "x", "escape");
  assert.strictEqual(h.at(), "copy");
  // A second part recorded straight into SEQ 3 is a different part too: the copy is skipped.
  h.keys("c");
  claps(h);
  assert.strictEqual(h.marks().vary, "done");
  assert.strictEqual(h.at(), "copy");
  h.keys("ctrl+n");
  assert.strictEqual(h.at(), "mute");
  // One pad in a mute group is not a group yet.
  h.keys("ctrl+a");
  group(h, "c");
  assert.strictEqual(h.marks().group, undefined);
  h.keys("ctrl+a");
  group(h, "w");
  assert.strictEqual(h.marks().group, "done");
  assert.strictEqual(h.at(), "mute");
  h.keys("ctrl+a", "m", "x", "m");
  assert.strictEqual(h.at(), "chain");
  h.keys("R", "c", "9", "z", "9");
  assert.strictEqual(h.at(), "play", "the earlier entry plus two makes three");
  h.keys("p");
  h.render(2048);
  h.keys(".");
  // Cancelling the export writes nothing.
  h.keys("7", "8", "escape");
  assert.strictEqual(h.at(), "export");
  await exportSong(h, "take two");
  await resample(h);
  assert.strictEqual(h.at(), "done");
});
