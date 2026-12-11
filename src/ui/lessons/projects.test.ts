// Lesson 7 with real keys: every step in order, then out of order and wrong.
import "../testenv.ts";
import assert from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

const { harness, closeHarness } = await import("./harness.ts");
const { projectView } = await import("../screens/project.ts");
const { LAYOUT, currentName } = await import("../session.ts");
type H = Awaited<ReturnType<typeof harness>>;
after(closeHarness);

/** PROJECT, then the encoder to `item`, wherever the menu's cursor was left. */
function menu(h: H, item: string) {
  h.keys("$");
  const at = projectView(h.state).items.indexOf(item);
  const d = at - projectView(h.state).cursor;
  for (let i = 0; i < Math.abs(d); i++) h.keys(d > 0 ? "right" : "left");
  h.keys("enter");
}
function named(h: H, item: string, name: string) {
  menu(h, item);
  h.type(name);
  h.keys("enter");
}
function pick(h: H, name: string) {
  menu(h, "Projects");
  const d = projectView(h.state).items.indexOf(name) - projectView(h.state).cursor;
  for (let i = 0; i < Math.abs(d); i++) h.keys(d > 0 ? "down" : "up");
  h.keys("enter");
}

test("projects: each step done with real keys moves the lesson on, to the end", async () => {
  const h = await harness();
  h.open("projects");
  const seen = [h.at()];
  const go = (fn: () => void) => {
    fn();
    seen.push(h.at());
  };
  go(() => named(h, "Save Project", "Beat One"));
  go(() => named(h, "Save As", "Beat Two"));
  go(() => pick(h, "Beat One"));
  go(() => {
    menu(h, "New Project");
    h.keys("9");
  });
  go(() => pick(h, "Beat Two"));
  assert.deepStrictEqual(seen, ["save", "saveas", "open", "new", "recent", "done"]);
  for (const name of ["Beat One", "Beat Two"]) assert.ok(existsSync(join(LAYOUT.projectsDir, name, "project.json")), name);
  assert.strictEqual(h.state.project.sequences[0].events.length, 24, "the copy came back with its beat");
});

test("projects: wrong moves do not count, nothing is cleared without B3, nothing gets stuck", async () => {
  const h = await harness();
  h.open("projects");
  // A name entry cancelled saves nothing; Save As before any save is not the copy step.
  menu(h, "Save Project");
  h.keys("escape");
  assert.strictEqual(h.at(), "save");
  assert.strictEqual(currentName(), ".working");
  named(h, "Save As", "Copy First");
  assert.strictEqual(h.marks().saveas, undefined, "a first save is not a copy of a saved one");
  assert.strictEqual(h.at(), "saveas", "Save As of unsaved work counts as saving it");
  // New Project without B3 changes nothing; opening the same project again is not opening the first one.
  menu(h, "New Project");
  h.keys("enter", "7", "escape");
  assert.strictEqual(currentName(), "Copy First");
  assert.ok(h.state.project.sequences[0].events.length > 0, "nothing was cleared");
  named(h, "Save As", "Copy Second");
  assert.strictEqual(h.at(), "open");
  pick(h, "Copy Second");
  assert.strictEqual(h.at(), "open", "the copy is not the first one");
  pick(h, "Copy First");
  assert.strictEqual(h.at(), "new");
  // Back, then on again by itself once something changes.
  h.keys("ctrl+b");
  assert.strictEqual(h.at(), "open");
  pick(h, "Copy Second");
  pick(h, "Copy First");
  assert.strictEqual(h.at(), "new");
  menu(h, "New Project");
  h.keys("9");
  pick(h, "Copy Second");
  assert.strictEqual(h.at(), "done");
});
