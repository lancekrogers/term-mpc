import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { newProject } from "./model.ts";
import { TRASH, duplicateProject, recentFirst, relocate, renameProject, trashProject } from "./projectops.ts";
import { layoutFor, listProjects, readFrom, writeTo } from "./projects.ts";

const APP = join(import.meta.dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "term-mpc-ops-"));
let n = 0;

/** A projects folder with "Beat" (one sample of its own) and "Other". */
function folder(): string {
  const dir = join(scratch, `p${++n}`);
  const layout = layoutFor(APP, {}, dir);
  const beat = join(dir, "Beat");
  mkdirSync(join(beat, "samples"), { recursive: true });
  copyFileSync(join(APP, "samples", "kick.wav"), join(beat, "samples", "kick.wav"));
  const p = newProject("Beat");
  p.library.push({ id: "k", path: join(beat, "samples", "kick.wav") });
  p.pads[0].sample = "k";
  writeTo(beat, p, layout);
  writeTo(join(dir, "Other"), newProject("Other"), layout);
  return dir;
}

const names = (dir: string) => listProjects(dir).map((p) => p.name);
const nameIn = (dir: string, project: string) => JSON.parse(readFileSync(join(dir, project, "project.json"), "utf8")).name;

describe("rename", () => {
  test("moves the folder and the name inside it", () => {
    const dir = folder();
    assert.equal(renameProject(dir, "Beat", "Night Beat"), "Night Beat");
    assert.deepEqual(names(dir), ["Night Beat", "Other"]);
    assert.equal(nameIn(dir, "Night Beat"), "Night Beat");
    assert.ok(readFrom(join(dir, "Night Beat")).loaded);
  });

  test("refuses a taken name (any case) and leaves both projects", () => {
    const dir = folder();
    assert.throws(() => renameProject(dir, "Beat", "other"), /already exists/);
    assert.throws(() => renameProject(dir, "Beat", "..."), /no letters/);
    assert.throws(() => renameProject(dir, "Missing", "X"), /no project named Missing/);
    assert.deepEqual(names(dir), ["Beat", "Other"]);
    assert.equal(nameIn(dir, "Other"), "Other");
  });

  test("a change of case only", () => {
    const dir = folder();
    assert.equal(renameProject(dir, "Beat", "BEAT"), "BEAT");
    assert.deepEqual(names(dir), ["BEAT", "Other"]);
  });

  test("the open project: its samples are repointed and the next save lands in the new folder", () => {
    const dir = folder();
    const layout = layoutFor(APP, {}, dir);
    const open = readFrom(join(dir, "Beat")).project;
    assert.equal(open.library[0].path, join(dir, "Beat", "samples", "kick.wav"));
    renameProject(dir, "Beat", "Renamed");
    const moved = relocate(open, join(dir, "Beat"), join(dir, "Renamed"));
    assert.equal(moved.library[0].path, join(dir, "Renamed", "samples", "kick.wav"));
    assert.ok(existsSync(moved.library[0].path));
    writeTo(join(dir, "Renamed"), { ...moved, name: "Renamed" }, layout);
    assert.ok(!existsSync(join(dir, "Beat")), "nothing writes the old folder back");
    const disk = JSON.parse(readFileSync(join(dir, "Renamed", "project.json"), "utf8"));
    assert.equal(disk.library[0].path, "./samples/kick.wav");
  });
});

describe("duplicate", () => {
  test("copies the folder with its samples; the original is untouched", () => {
    const dir = folder();
    assert.equal(duplicateProject(dir, "Beat", "Beat copy"), "Beat copy");
    assert.ok(existsSync(join(dir, "Beat copy", "samples", "kick.wav")));
    assert.equal(nameIn(dir, "Beat copy"), "Beat copy");
    assert.equal(nameIn(dir, "Beat"), "Beat");
    assert.equal(readFrom(join(dir, "Beat copy")).project.library[0].path, join(dir, "Beat copy", "samples", "kick.wav"));
    assert.throws(() => duplicateProject(dir, "Beat", "Other"), /already exists/);
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(".")), [], "no half-copied folder left");
  });
});

describe("delete to trash", () => {
  test("renames into .trash, numbering repeats; nothing is unlinked", () => {
    const dir = folder();
    const first = trashProject(dir, "Beat");
    assert.equal(first, join(dir, TRASH, "Beat"));
    assert.ok(existsSync(join(first, "samples", "kick.wav")));
    assert.deepEqual(names(dir), ["Other"], "a trashed project is no longer listed");
    duplicateProject(dir, "Other", "Beat");
    assert.equal(trashProject(dir, "Beat"), join(dir, TRASH, "Beat (2)"));
    assert.ok(existsSync(join(dir, TRASH, "Beat", "project.json")), "the first one is still there");
    assert.throws(() => trashProject(dir, "Beat"), /no project named Beat/);
  });
});

describe("recentFirst", () => {
  test("most recently saved first", async () => {
    const dir = folder();
    await new Promise((r) => setTimeout(r, 20));
    writeTo(join(dir, "Beat"), newProject("Beat"), layoutFor(APP, {}, dir));
    assert.deepEqual(recentFirst(dir), ["Beat", "Other"]);
  });
});
