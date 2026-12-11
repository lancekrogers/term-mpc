// Lesson 5 with real keys: every step in order, then out of order and wrong.
import "../testenv.ts";
import assert from "node:assert";
import { after, test } from "node:test";

const { harness, closeHarness } = await import("./harness.ts");
const { KNOB_FX_NAMES } = await import("../../engine/fx/index.ts");
type H = Awaited<ReturnType<typeof harness>>;
after(closeHarness);

function pickLp(h: H) {
  h.keys("shift+f4");
  const steps = KNOB_FX_NAMES.indexOf("LP Filter") - h.state.fx.listCursor;
  for (let i = 0; i < Math.abs(steps); i++) h.keys(steps > 0 ? "right" : "left");
  h.keys("enter", "x");
}
function holdPad(h: H, k: string) {
  h.app.press(k);
  h.render(2048);
  h.app.advance(600);
}

test("shape a sound: each step done with real keys moves the lesson on, to the end", async () => {
  const h = await harness();
  h.open("shape");
  const seen = [h.at()];
  const go = (fn: () => void) => {
    fn();
    seen.push(h.at());
  };
  go(() => h.keys("x", "8", "y", "y", "x"));
  go(() => h.keys("7", "7", "7", "y", "y", "y", "x"));
  h.keys("9", "h", "h", "h");
  assert.strictEqual(h.at(), "filter", "the cutoff alone does nothing while the filter type is OFF");
  go(() => h.keys("i", "i", "x"));
  go(() => {
    h.keys("ctrl+p");
    holdPad(h, "c");
    h.keys("ctrl+a");
  });
  go(() => pickLp(h));
  go(() => h.keys("ctrl+k", "h", "h", "h", "x", "ctrl+k"));
  go(() => h.keys("ctrl+a", "x", "l", "l"));
  go(() => h.keys("6", "^", "^", "q", "w"));
  assert.deepStrictEqual(seen, ["tune", "envelope", "filter", "padfx", "fxselect", "knobfx", "fader", "sixteen", "done"]);
  assert.ok(!h.state.project.knobFx.on, "Knob FX was turned off again");
});

test("shape a sound: out of order is kept, wrong moves do not count, nothing gets stuck", async () => {
  const h = await harness();
  h.open("shape");
  // 16 Levels with the wrong type is not the step; turning the fader first is kept for later.
  h.keys("x", "6");
  assert.strictEqual(h.at(), "tune");
  assert.strictEqual(h.marks().sixteen, undefined, "16 Levels on velocity is not TUNE");
  h.keys("6", "l");
  assert.strictEqual(h.marks().fader, "done");
  assert.strictEqual(h.at(), "tune");
  // Moving to a page is not changing anything on it.
  h.keys("8");
  assert.strictEqual(h.at(), "tune");
  h.keys("y");
  assert.strictEqual(h.at(), "envelope");
  // Turning the Knob FX before picking one does not count yet; PAD FX opened without holding a pad is not playing one.
  h.keys("ctrl+k", "h", "ctrl+k", "ctrl+a");
  assert.strictEqual(h.marks().knobfx, undefined);
  h.keys("ctrl+p", "ctrl+a");
  assert.strictEqual(h.marks().padfx, undefined);
  h.keys("ctrl+n", "ctrl+n");
  assert.strictEqual(h.at(), "padfx");
  h.keys("ctrl+p");
  holdPad(h, "v");
  assert.strictEqual(h.at(), "fxselect");
  h.keys("ctrl+a");
  pickLp(h);
  h.keys("ctrl+k", "y", "ctrl+k");
  assert.strictEqual(h.at(), "sixteen", "the fader turned earlier still counts");
  h.keys("ctrl+a", "6", "^", "^");
  assert.strictEqual(h.at(), "done");
  assert.deepStrictEqual(
    Object.entries(h.marks())
      .filter(([, m]) => m === "skip")
      .map(([id]) => id),
    ["envelope", "filter"],
  );
});
