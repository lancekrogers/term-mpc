import assert from "node:assert";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { newProject, saveProject } from "./model.ts";
import {
  AutoSaver,
  IMPORTED,
  UNTITLED,
  WORKING,
  isInside,
  kitInto,
  layoutFor,
  listContent,
  listProjects,
  openStartup,
  readFrom,
  readSettings,
  resetData,
  safeName,
  userSamplesDir,
  writeSettings,
  writeTo,
} from "./projects.ts";

const APP_ROOT = resolve(import.meta.dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "term-mpc-projects-"));
let n = 0;

/** A fresh app root with the shipped samples, and nothing else unless asked. */
function appRoot(opts: { content?: boolean } = {}): string {
  const root = join(scratch, `root-${++n}`);
  mkdirSync(join(root, "samples"), { recursive: true });
  for (const f of ["kick.wav", "snare.wav"]) copyFileSync(join(APP_ROOT, "samples", f), join(root, "samples", f));
  if (opts.content) {
    const demo = join(root, "content", "demos", "Demo");
    mkdirSync(demo, { recursive: true });
    writeFileSync(join(demo, "project.json"), JSON.stringify({ version: 3, name: "Demo", bpm: 90, library: [{ id: "kick", path: "samples/kick.wav" }], pads: [{ sample: "kick" }] }));
  }
  return root;
}

test("layout: defaults under the app root, env overrides", () => {
  const d = layoutFor("/app", {});
  assert.strictEqual(d.projectsDir, "/app/projects");
  assert.strictEqual(d.legacyState, "/app/state.json");
  assert.strictEqual(d.override, null);
  const o = layoutFor("/app", { TERM_MPC_PROJECTS_DIR: "/p", TERM_MPC_STATE: "/s.json" });
  assert.strictEqual(o.projectsDir, "/p");
  assert.strictEqual(o.override, "/s.json");
  assert.strictEqual(userSamplesDir({}, "/home/u"), "/home/u/Music/term-mpc");
  assert.strictEqual(userSamplesDir({ TERM_MPC_SAMPLES_DIR: "/x" }, "/home/u"), "/x");
});

test("safeName keeps letters, digits, space, - _ . and drops leading dots", () => {
  assert.strictEqual(safeName("  My Beat 2 "), "My Beat 2");
  assert.strictEqual(safeName("../etc/passwd"), "-etc-passwd");
  assert.strictEqual(safeName("a/b:c"), "a-b-c");
  assert.strictEqual(safeName("..."), "");
  assert.strictEqual(safeName(WORKING), "working", "a typed name is never the working slot");
  assert.strictEqual(safeName("   "), "");
});

test("safeName keeps letters of any script, needs one letter or digit, and cuts at 48 characters", () => {
  assert.strictEqual(safeName("Café Noir"), "Café Noir");
  assert.strictEqual(safeName("Cafe\u0301"), "Café", "one spelling of an accent (NFC)");
  assert.strictEqual(safeName("日本のビート"), "日本のビート");
  assert.strictEqual(safeName("🎵🎵"), "", "symbols alone name nothing");
  assert.strictEqual(safeName("---"), "");
  assert.strictEqual(safeName(".hidden"), "hidden");
  assert.strictEqual(safeName("..\\.."), "");
  const long = "ä".repeat(60);
  assert.strictEqual(safeName(long), "ä".repeat(48));
  assert.strictEqual(safeName("😀".repeat(10) + "a"), "-a", "never cuts a character in half");
});

test("first run imports state.json once, leaves it in place, and remembers it", () => {
  const root = appRoot();
  const legacy = join(root, "state.json");
  const p = newProject("Old Beat");
  p.library.push({ id: "kick", path: "samples/kick.wav" });
  p.pads[0].sample = "kick";
  p.bpm = 101;
  saveProject(legacy, p, { introSeen: true, inputIndex: 3 });
  const bytes = readFileSync(legacy);
  const layout = layoutFor(root, {});

  const first = openStartup(layout);
  assert.strictEqual(first.source, "import");
  assert.strictEqual(first.name, "Old Beat");
  assert.strictEqual(first.project.bpm, 101);
  assert.strictEqual(first.extra.introSeen, true);
  assert.ok(existsSync(join(root, "projects", "Old Beat", "project.json")));
  assert.deepStrictEqual(readFileSync(legacy), bytes, "state.json untouched");
  assert.strictEqual(readSettings(layout.projectsDir).last, "Old Beat");
  assert.strictEqual(readSettings(layout.projectsDir).app.inputIndex, 3);

  // Changes to the imported project stick; state.json is not imported again.
  const changed = { ...first.project, bpm: 140 };
  writeTo(join(root, "projects", "Old Beat"), changed, layout);
  const second = openStartup(layout);
  assert.strictEqual(second.source, "last");
  assert.strictEqual(second.project.bpm, 140);
  assert.strictEqual(listProjects(layout.projectsDir).length, 1);
  assert.deepStrictEqual(readFileSync(legacy), bytes);
});

test("a version 2 state.json migrates on import", () => {
  const root = appRoot();
  writeFileSync(join(root, "state.json"), JSON.stringify({ version: 2, bpm: 96, introSeen: true, kit: { pads: [0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3] } }));
  const s = openStartup(layoutFor(root, {}));
  assert.strictEqual(s.source, "import");
  assert.strictEqual(s.project.version, 3);
  assert.strictEqual(s.project.bpm, 96);
  assert.strictEqual(s.extra.introSeen, true);
  assert.strictEqual(s.name, IMPORTED, "an Untitled state.json is not put in the working slot");
  const onDisk = JSON.parse(readFileSync(join(root, "projects", IMPORTED, "project.json"), "utf8"));
  assert.strictEqual(onDisk.version, 3);
});

test("the imported project survives the working project being replaced (a demo, New Project)", () => {
  const root = appRoot({ content: true });
  saveProject(join(root, "state.json"), { ...newProject(UNTITLED), bpm: 99 });
  const layout = layoutFor(root, {});
  assert.strictEqual(openStartup(layout).name, IMPORTED);
  // Loading a demo makes it the working project, which auto-saves into WORKING.
  writeTo(join(layout.projectsDir, WORKING), { ...newProject("Demo"), bpm: 90 }, layout);
  writeSettings(layout.projectsDir, { last: WORKING, app: {} });
  assert.strictEqual(readFrom(join(layout.projectsDir, IMPORTED)).project.bpm, 99);
  const again = openStartup(layout);
  assert.strictEqual(again.name, WORKING);
  assert.strictEqual(again.project.bpm, 90);
  assert.deepStrictEqual(listProjects(layout.projectsDir).map((p) => p.name), [IMPORTED], "the working slot is not a User project");
});

test("an unsaved working project reopens without a pointer and blocks a second import", () => {
  const root = appRoot();
  saveProject(join(root, "state.json"), newProject("Legacy"));
  const layout = layoutFor(root, {});
  writeTo(join(layout.projectsDir, WORKING), { ...newProject(UNTITLED), bpm: 123 }, layout);
  const s = openStartup(layout);
  assert.strictEqual(s.name, WORKING);
  assert.strictEqual(s.project.bpm, 123);
  assert.ok(!existsSync(join(layout.projectsDir, "Legacy")));
});

test("startup prefers the last-opened project, then the most recent, then a demo", () => {
  const root = appRoot({ content: true });
  const layout = layoutFor(root, {});
  const demo = openStartup(layout);
  assert.strictEqual(demo.source, "demo");
  assert.strictEqual(demo.name, WORKING);
  assert.strictEqual(demo.project.bpm, 90);
  assert.ok(!existsSync(layout.projectsDir), "a demo is not written until saved");

  writeTo(join(layout.projectsDir, "A"), { ...newProject("A"), bpm: 100 }, layout);
  writeTo(join(layout.projectsDir, "B"), { ...newProject("B"), bpm: 110 }, layout);
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(layout.projectsDir, "A", "project.json"), old, old);
  assert.strictEqual(openStartup(layout).name, "B", "most recent without a pointer");
  writeSettings(layout.projectsDir, { last: "A", app: {} });
  assert.strictEqual(openStartup(layout).name, "A", "the remembered one wins");
  writeSettings(layout.projectsDir, { last: "gone", app: {} });
  assert.strictEqual(openStartup(layout).name, "B");
});

test("an override file is the only thing read and nothing is imported", () => {
  const root = appRoot();
  saveProject(join(root, "state.json"), newProject("Legacy"));
  const file = join(root, "elsewhere.json");
  saveProject(file, { ...newProject("Over"), bpm: 77 });
  const layout = layoutFor(root, { TERM_MPC_STATE: file });
  const s = openStartup(layout);
  assert.strictEqual(s.source, "override");
  assert.strictEqual(s.name, null);
  assert.strictEqual(s.project.bpm, 77);
  assert.ok(!existsSync(layout.projectsDir));
});

test("Save copies outside samples beside the project and stores them relative to it", () => {
  const root = appRoot();
  const layout = layoutFor(root, {});
  const outside = join(scratch, `takes-${++n}`);
  mkdirSync(join(outside, "a"), { recursive: true });
  mkdirSync(join(outside, "b"), { recursive: true });
  copyFileSync(join(root, "samples", "snare.wav"), join(outside, "a", "take.wav"));
  copyFileSync(join(root, "samples", "kick.wav"), join(outside, "b", "take.wav"));
  const p = newProject("Song");
  p.library = [
    { id: "kick", path: "samples/kick.wav" },
    { id: "take", path: join(outside, "a", "take.wav") },
    { id: "take-2", path: join(outside, "b", "take.wav") },
    { id: "gone", path: join(outside, "missing.wav") },
  ];
  p.pads[0].sample = "kick";
  p.pads[1].sample = "take";
  p.pads[2].sample = "take-2";
  const dir = join(layout.projectsDir, "Song");
  const saved = writeTo(dir, p, layout, { copySamples: true });
  const disk = JSON.parse(readFileSync(join(dir, "project.json"), "utf8")).library as { id: string; path: string }[];
  assert.deepStrictEqual(
    disk.map((e) => e.path),
    ["samples/kick.wav", "./samples/take.wav", "./samples/take-2.wav", join(outside, "missing.wav")],
  );
  assert.deepStrictEqual(readdirSync(join(dir, "samples")).sort(), ["take-2.wav", "take.wav"]);
  assert.strictEqual(saved.library[1].path, join(dir, "samples", "take.wav"));
  assert.ok(existsSync(join(outside, "a", "take.wav")), "the source stays");
  const back = readFrom(dir);
  assert.deepStrictEqual(back.project.library, saved.library);
  assert.deepStrictEqual(
    back.project.pads.slice(0, 3).map((pad) => pad.sample),
    ["kick", "take", "take-2"],
  );
  // Saving again in place copies nothing new.
  writeTo(dir, back.project, layout, { copySamples: true });
  assert.strictEqual(readdirSync(join(dir, "samples")).length, 2);
  assert.ok(isInside(join(dir, "samples", "x.wav"), dir) && !isInside(dir, dir));
});

test("a kit loads with its sequences, or only its pads and samples into the project", () => {
  const project = newProject("Mine");
  project.library = [
    { id: "kick", path: "recordings/my-kick.wav" },
    { id: "snare", path: "samples/snare.wav" },
  ];
  project.pads[0].sample = "kick";
  project.sequences[0].events.push({ tick: 0, pad: 0, vel: 100, dur: 240 });
  const kit = newProject("Kit");
  kit.library = [
    { id: "kick", path: "samples/kick.wav" },
    { id: "snare", path: "samples/snare.wav" },
  ];
  kit.pads[0].sample = "kick";
  kit.pads[1].sample = "snare";
  kit.pads[1].semi = 3;
  kit.sequences[1].events.push({ tick: 240, pad: 1, vel: 90, dur: 240 });

  const whole = kitInto(project, kit, true);
  assert.strictEqual(whole.name, "Kit");
  assert.strictEqual(whole.sequences[1].events.length, 1);

  const only = kitInto(project, kit, false);
  assert.strictEqual(only.name, "Mine");
  assert.strictEqual(only.sequences[0].events.length, 1, "sequences kept");
  assert.strictEqual(only.sequences[1].events.length, 0);
  const pathOf = (id: string | null) => only.library.find((e) => e.id === id)?.path;
  assert.strictEqual(pathOf(only.pads[0].sample), "samples/kick.wav", "the kit's kick, not the project's");
  assert.notStrictEqual(only.pads[0].sample, "kick");
  assert.strictEqual(only.pads[1].sample, "snare", "same file, same id");
  assert.strictEqual(only.pads[1].semi, 3);
  assert.strictEqual(pathOf("kick"), "recordings/my-kick.wav", "the project's own sample stays");
});

test("auto-save writes after a quiet tick, during long edits at most every maxDelay, and on flush", () => {
  let value = "a";
  let now = 0;
  const writes: string[] = [];
  const saver = new AutoSaver(() => value, () => writes.push(value), { maxDelayMs: 4000, now: () => now });
  saver.markSaved();
  assert.strictEqual(saver.tick(), false);
  value = "b";
  assert.strictEqual(saver.tick(), false, "first sight of a change waits");
  now += 1000;
  assert.strictEqual(saver.tick(), true, "unchanged for a tick: written");
  assert.deepStrictEqual(writes, ["b"]);
  for (let i = 0; i < 4; i++) {
    value = `c${i}`;
    now += 1000;
    assert.strictEqual(saver.tick(), false);
  }
  value = "c9";
  now += 1000;
  assert.strictEqual(saver.tick(), true, "continuous change is written after maxDelay");
  value = "d";
  assert.strictEqual(saver.flush(), true);
  assert.strictEqual(saver.flush(), false);
  assert.deepStrictEqual(writes, ["b", "c9", "d"]);
});

test("auto-save errors go to onError and the change is tried again", () => {
  let value = "a";
  let fail = true;
  const saver = new AutoSaver(() => value, () => {
    if (fail) throw new Error("disk full");
  });
  saver.markSaved();
  value = "b";
  saver.tick();
  assert.throws(() => saver.tick(), /disk full/);
  fail = false;
  assert.strictEqual(saver.tick(), true);
  assert.strictEqual(saver.tick(), false);
});

test("the shipped demo and kits load, with every sample present", () => {
  const layout = layoutFor(APP_ROOT, {});
  const demos = listContent(layout, "demos");
  const kits = listContent(layout, "kits");
  assert.ok(demos.length >= 1 && kits.length >= 1);
  for (const [kind, names] of [["demos", demos], ["kits", kits]] as const) {
    for (const name of names) {
      const loaded = readFrom(join(layout.contentDir, kind, name));
      assert.ok(loaded.loaded, `${kind}/${name}`);
      const p = loaded.project;
      assert.ok(p.library.length >= 4);
      for (const e of p.library) assert.ok(statSync(join(APP_ROOT, e.path)).isFile(), e.path);
      assert.ok(p.pads.slice(0, 16).every((pad) => pad.sample !== null), `${name}: bank A is full`);
      const withNotes = p.sequences.filter((s) => s.events.length > 0).length;
      assert.ok(withNotes >= 4, `${name}: ${withNotes} sequences`);
    }
  }
  const demo = readFrom(join(layout.contentDir, "demos", demos[0])).project;
  assert.ok(demo.song.length > 0);
});

test("resetData: the app's files go, everything else stays", () => {
  const root = appRoot();
  const home = join(root, "home");
  const projects = join(root, "projects");
  const rec = join(root, "recordings");
  const put = (path: string) => (mkdirSync(join(path, ".."), { recursive: true }), writeFileSync(path, "x"));
  const state = join(root, "state.json");
  put(state);
  put(join(rec, "take.wav"));
  put(join(rec, "notes.txt"));
  put(join(rec, "keep", "deep.wav"));
  for (const name of ["Beat", WORKING]) {
    put(join(projects, name, "project.json"));
    put(join(projects, name, "samples", "rec-A1.wav"));
  }
  put(join(projects, "Beat", "cover.png"));
  put(join(projects, "Beat", "samples", "readme.txt"));
  put(join(projects, "settings.json"));
  put(join(projects, "loose", "a.wav")); // no project.json: not a project
  put(join(root, "outside.wav"));
  symlinkSync(join(root, "outside.wav"), join(rec, "linked.wav"));
  const removed = resetData({ state, records: rec, projects, roots: [home, root], sealed: [join(root, "samples")] });
  assert.strictEqual(removed, 7);
  assert.ok(!existsSync(state));
  assert.deepStrictEqual(readdirSync(rec).sort(), ["keep", "linked.wav", "notes.txt"]);
  assert.ok(existsSync(join(rec, "keep", "deep.wav")) && existsSync(join(root, "outside.wav")));
  assert.ok(!existsSync(join(projects, WORKING)), "the hidden working project goes too");
  assert.deepStrictEqual(readdirSync(join(projects, "Beat")).sort(), ["cover.png", "samples"]);
  assert.deepStrictEqual(readdirSync(join(projects, "Beat", "samples")), ["readme.txt"]);
  assert.ok(!existsSync(join(projects, "settings.json")) && existsSync(join(projects, "loose", "a.wav")));
  assert.ok(existsSync(join(root, "samples", "kick.wav")));
});

test("resetData refuses home, the app root, shipped trees and anything holding them", () => {
  const root = appRoot();
  const home = join(root, "home");
  const shipped = join(root, "samples");
  const user = join(home, "Music", "term-mpc");
  mkdirSync(user, { recursive: true });
  writeFileSync(join(user, "mine.wav"), "x");
  writeFileSync(join(home, "a.wav"), "x");
  mkdirSync(join(shipped, "sub"), { recursive: true });
  writeFileSync(join(shipped, "sub", "project.json"), "{}");
  writeFileSync(join(shipped, "sub", "x.wav"), "x");
  const paths = { state: join(shipped, "x.json"), roots: [home, root], sealed: [shipped, user] };
  for (const dir of [home, root, "/", shipped, join(shipped, "sub"), user, join(home, "Music"), scratch]) {
    assert.strictEqual(resetData({ ...paths, records: dir, projects: dir }), 0, dir);
  }
  assert.ok(existsSync(join(user, "mine.wav")) && existsSync(join(home, "a.wav")) && existsSync(join(shipped, "kick.wav")));
  assert.ok(existsSync(join(shipped, "sub", "project.json")) && existsSync(join(shipped, "sub", "x.wav")));
  assert.strictEqual(resetData({ ...paths, state: null, records: null, projects: null }), 0);
});
