// Every lesson: text that fits the panel and the compact console, written
// docs that match the steps, and the menu, Skip/Back, settings and project
// rules shared by all of them.
import "../testenv.ts";
import assert from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

const { harness, closeHarness } = await import("./harness.ts");
const { LESSONS } = await import("./index.ts");
const { lessonDocs } = await import("./docs.ts");
const { wrap } = await import("../lesson.ts");
const { makeState } = await import("../state.ts");
const { newProject } = await import("../../model.ts");
const { LAYOUT, currentName, saveAppSettings } = await import("../session.ts");
const { loadState } = await import("../edit.ts");
const { PROJECT_ROOT } = await import("../ctx.ts");
after(closeHarness);

test("every lesson's text fits: titles, the five panel lines of why, three key lines, the compact line, the menu row", () => {
  for (const lesson of LESSONS) {
    assert.ok(lesson.title.length <= 18, lesson.title);
    assert.ok(lesson.learn.length <= 50, `${lesson.learn} (${lesson.learn.length})`);
    const state = makeState(() => 0);
    state.project = newProject("Untitled");
    lesson.setup?.(state);
    const steps = lesson.steps(state);
    assert.strictEqual(new Set(steps.map((s) => s.id)).size, steps.length, `${lesson.id}: step ids are unique`);
    assert.ok(steps.length >= 4 && steps.length <= 12, `${lesson.id}: ${steps.length} steps`);
    for (const s of steps) {
      const where = `${lesson.id}/${s.id}`;
      assert.ok(s.title.length <= 23, `${where} title ${s.title}`);
      assert.ok(wrap(s.say, 25).length <= 5, `${where}: "${s.say}" wraps to ${wrap(s.say, 25).length} lines`);
      if (lesson.id !== "first-song") assert.ok(s.keys.length <= 3 && s.keys.every((k) => k.length <= 25), `${where} keys ${s.keys.join(" | ")}`);
      assert.ok(s.line.length <= 62, `${where} line ${s.line} (${s.line.length})`);
    }
  }
});

test("docs/lessons/ is what the steps say (npm run docs:lessons writes it)", () => {
  const dir = join(PROJECT_ROOT, "docs", "lessons");
  for (const [name, text] of lessonDocs()) {
    const file = join(dir, name);
    assert.ok(existsSync(file), `${name} is missing: npm run docs:lessons`);
    assert.strictEqual(readFileSync(file, "utf8"), text, `${name} differs from the lesson steps: npm run docs:lessons`);
  }
  const readme = readFileSync(join(PROJECT_ROOT, "README.md"), "utf8");
  for (const name of lessonDocs().keys()) assert.ok(readme.includes(`docs/lessons/${name}`), `README links ${name}`);
});

test("the menu lists every lesson with its mark; arrows move, esc closes, any other key closes it and still does its job", async () => {
  const h = await harness(80, 24);
  h.state.guide.done = ["drums"];
  h.app.press("ctrl+g");
  const shown = h.screen();
  LESSONS.forEach((l, i) => assert.ok(shown.includes(`${i + 1} ${l.title}`), `${l.title}\n${shown}`));
  assert.match(shown, /✓ 2 Finger drumming/);
  assert.match(shown, /▸ · 1 First song/, "the cursor starts on the first lesson not done");
  h.app.press("down");
  assert.match(h.screen(), /▸ ✓ 2 Finger drumming/);
  h.app.press("escape");
  assert.strictEqual(h.state.guide.menu.open, false);
  assert.doesNotMatch(h.screen(), /esc closes/, "the menu's key hint goes with it");
  h.app.press("ctrl+g");
  h.app.press("z");
  assert.strictEqual(h.state.guide.menu.open, false);
  assert.match(h.state.status, /pad A1/, "the key that closed the menu played its pad");
});

test("starting a lesson keeps the open project: unsaved work is saved under a new name, a saved project stays saved", async () => {
  const h = await harness();
  h.state.project.sequences[0].events = [{ tick: 0, pad: 0, vel: 100, dur: 240 }];
  h.open("drums");
  assert.strictEqual(h.state.guide.lesson, "drums");
  const kept = join(LAYOUT.projectsDir, "Unsaved work", "project.json");
  assert.ok(existsSync(kept), "the unsaved work was saved first");
  assert.strictEqual(JSON.parse(readFileSync(kept, "utf8")).sequences[0].events.length, 1);
  assert.strictEqual(h.state.project.sequences[0].events.length, 0, "the lesson runs in a new project");
  assert.ok(h.state.project.pads[0].sample, "with the lesson's kit");
  // Again, from the lesson's own unsaved project: the first copy is not overwritten.
  h.state.project.sequences[1].events = [{ tick: 0, pad: 1, vel: 100, dur: 240 }];
  h.open("first-song");
  assert.strictEqual(JSON.parse(readFileSync(kept, "utf8")).sequences[0].events.length, 1);
  assert.ok(existsSync(join(LAYOUT.projectsDir, "Unsaved work 2", "project.json")));
  assert.strictEqual(currentName(), ".working");
});

test("asking first: a project with work in it needs a second enter, esc backs out and nothing changes", async () => {
  const h = await harness();
  h.state.project.sequences[3].events = [{ tick: 0, pad: 0, vel: 100, dur: 240 }];
  const before = JSON.stringify(h.state.project);
  h.app.press("ctrl+g");
  h.app.press("down");
  h.app.press("enter");
  assert.ok(h.state.guide.menu.confirm, "it asks");
  assert.match(h.screen(), /starts in a new, empty project/);
  h.app.press("escape");
  h.app.press("escape");
  assert.strictEqual(h.state.guide.menu.open, false);
  assert.strictEqual(JSON.stringify(h.state.project), before);
  assert.notStrictEqual(h.state.guide.lesson, "drums");
});

test("a finished lesson is kept in the app settings and read back on the next start", async () => {
  const h = await harness();
  h.state.guide.done = ["first-song", "drums"];
  saveAppSettings(h.state);
  const next = makeState();
  assert.ok(loadState(next));
  assert.deepStrictEqual(next.guide.done, ["first-song", "drums"]);
  const file = LAYOUT.override ?? join(LAYOUT.projectsDir, "settings.json");
  assert.match(readFileSync(file, "utf8"), /"lessonsDone"/);
});

test("after a new project, recording goes into SEQ 1 as the screen says, not the sequence picked before", async () => {
  const h = await harness();
  h.keys("ctrl+w", "c");
  assert.strictEqual(h.state.curSeq, 2);
  h.keys("$", "right", "right", "enter", "9");
  h.keys("$", "enter", "right", "enter", "9", "ctrl+w", "ctrl+r");
  h.app.press("space");
  h.take([[0.2, "z"], [0.7, "x"]], 4);
  h.keys(".");
  h.render(512);
  assert.deepStrictEqual(h.state.project.sequences.slice(0, 3).map((s) => s.events.length), [2, 0, 0]);
  assert.strictEqual(h.state.curSeq, 0);
});

test("skip and back with real keys: skipped steps show as skipped; back on the first step says so; no lesson, no effect", async () => {
  const h = await harness();
  h.app.press("ctrl+n");
  assert.strictEqual(h.state.guide.lesson, null, "^N does nothing before a lesson starts");
  h.open("drums");
  h.app.press("ctrl+b");
  assert.match(h.state.status, /first step/);
  h.app.press("ctrl+n");
  h.app.press("ctrl+n");
  assert.deepStrictEqual(h.marks(), { seq: "skip", metro: "skip" });
  assert.strictEqual(h.at(), "countin");
  assert.match(h.screen(), /--▸/);
  h.app.press("ctrl+b");
  assert.strictEqual(h.at(), "metro");
  h.keys("T");
  assert.strictEqual(h.at(), "countin");
});
