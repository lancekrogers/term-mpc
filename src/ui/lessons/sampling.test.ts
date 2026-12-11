// Lesson 4 with real keys. The input is the headless stub ("smoke device")
// fed a synthetic tone: no input device is listed or opened.
import "../testenv.ts";
import assert from "node:assert";
import { after, test } from "node:test";

const { harness, closeHarness } = await import("./harness.ts");
const { link } = await import("../ctx.ts");
type H = Awaited<ReturnType<typeof harness>>;
after(closeHarness);

function feed(h: H, seconds: number, amp: number) {
  const n = 2048;
  for (let done = 0; done < seconds * 44100; done += n) {
    const l = new Float32Array(n);
    for (let i = 0; i < n; i++) l[i] = amp * Math.sin(((done + i) * 2 * Math.PI * 220) / 44100);
    link.feedInput(l, l.slice());
    link.host!.render(n);
  }
  h.app.advance(20);
}
function take(h: H, pad: string) {
  h.keys(pad);
  feed(h, 0.2, 0.001);
  feed(h, 0.5, 0.5);
  h.keys(pad);
  h.render(256);
}
const threshold = (h: H) => {
  for (let i = 0; i < 56; i++) h.app.press("i");
};

test("sample a sound: each step done with real keys moves the lesson on, to the end", async () => {
  const h = await harness();
  h.open("sampling");
  const seen = [h.at()];
  const go = (fn: () => void) => {
    fn();
    seen.push(h.at());
  };
  go(() => h.keys("ctrl+e"));
  go(() => h.keys("y"));
  go(() => threshold(h));
  go(() => take(h, "z"));
  go(() => h.keys("ctrl+a", "z", "y", "y", "y"));
  go(() => {
    h.keys(":");
    h.type("My Clap");
    h.keys("enter");
  });
  assert.deepStrictEqual(seen, ["open", "source", "threshold", "take", "trim", "save", "done"]);
  assert.notStrictEqual(h.state.project.record.source, "");
  assert.match(h.state.status, /My Clap\.wav/);
});

test("sample a sound: wrong moves do not count; without an input the take is skipped and the rest still works", async () => {
  const h = await harness();
  h.open("sampling");
  h.keys("ctrl+e", "y");
  assert.strictEqual(h.at(), "threshold");
  // A quiet room under the threshold: armed, but nothing is recorded, so no take.
  threshold(h);
  h.keys("z");
  feed(h, 0.5, 0.001);
  assert.strictEqual(h.at(), "take");
  h.keys(".");
  h.render(256);
  assert.strictEqual(h.at(), "take", "an armed pad that never heard a sound is not a take");
  // No input at all: skip the take, load a built-in sound instead, trim and save it.
  h.keys("ctrl+n");
  assert.strictEqual(h.at(), "trim");
  h.keys("ctrl+a", "z", ";", "enter", "escape");
  assert.strictEqual(h.at(), "trim", "loading a sound is not trimming it");
  h.keys("u");
  assert.strictEqual(h.at(), "trim", "K2 up at the very end moves nothing");
  h.keys("j", "j");
  assert.strictEqual(h.at(), "save");
  // Cancelling the name entry saves nothing.
  h.keys(":", "escape");
  assert.strictEqual(h.at(), "save");
  h.keys(":");
  h.type("Desk Tap");
  h.keys("enter");
  assert.strictEqual(h.at(), "done");
  assert.strictEqual(h.marks().take, "skip");
});
