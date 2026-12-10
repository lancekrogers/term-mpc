import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { newProject } from "./model.ts";
import { LOCK_FILE, acquire, heldBy, release } from "./lock.ts";
import { STAGING, TRASH, copyProjectsFolder, duplicateProject, freeName, moveProblem, recentFirst, relocate, renameProject, trashProject } from "./projectops.ts";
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

describe("names that collide", () => {
  test("a file or folder of the projects folder is never a project's new name", () => {
    const dir = folder();
    writeFileSync(join(dir, "settings.json"), "{}");
    mkdirSync(join(dir, "notes"));
    assert.throws(() => freeName(dir, "settings.json"), /already exists in the projects folder/);
    assert.throws(() => freeName(dir, "NOTES"), /notes already exists/);
    assert.throws(() => duplicateProject(dir, "Beat", "Settings.json"), /already exists/);
    assert.throws(() => renameProject(dir, "Beat", "notes"), /already exists/);
    assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), "{}");
    assert.equal(freeName(dir, "日本"), "日本");
  });

  test("a trashed name that comes back is numbered again; each copy stays recoverable", () => {
    const dir = folder();
    for (let i = 0; i < 3; i++) {
      duplicateProject(dir, "Other", "Twin");
      trashProject(dir, "Twin");
    }
    assert.deepEqual(readdirSync(join(dir, TRASH)).sort(), ["Twin", "Twin (2)", "Twin (3)"]);
  });
});

describe("another running term-mpc", () => {
  test("a held project is not renamed or trashed; a lock from a process that is gone is taken over; copies leave it behind", async () => {
    const dir = folder();
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    try {
      writeFileSync(join(dir, "Beat", LOCK_FILE), JSON.stringify({ pid: other.pid, host: hostname() }));
      assert.equal(heldBy(join(dir, "Beat"))?.pid, other.pid);
      assert.ok(acquire(join(dir, "Beat")), "acquire reports the holder");
      assert.throws(() => renameProject(dir, "Beat", "X"), /open in another term-mpc/);
      assert.throws(() => trashProject(dir, "Beat"), /open in another term-mpc/);
      duplicateProject(dir, "Beat", "Beat copy");
      assert.ok(!existsSync(join(dir, "Beat copy", LOCK_FILE)));
      assert.match(moveProblem(dir, join(scratch, `away${n}`)) ?? "", /Beat is open/);
    } finally {
      const gone = new Promise((r) => other.once("exit", r));
      other.kill();
      await gone;
    }
    assert.equal(heldBy(join(dir, "Beat")), null);
    assert.equal(acquire(join(dir, "Beat")), null);
    assert.equal(JSON.parse(readFileSync(join(dir, "Beat", LOCK_FILE), "utf8")).pid, process.pid);
    release(join(dir, "Beat"));
    assert.ok(!existsSync(join(dir, "Beat", LOCK_FILE)));
    // A lock written on another machine (a shared folder) counts as held.
    writeFileSync(join(dir, "Other", LOCK_FILE), JSON.stringify({ pid: process.pid, host: "elsewhere" }));
    assert.equal(heldBy(join(dir, "Other"))?.host, "elsewhere");
  });
});

describe("copying a projects folder", () => {
  const away = () => join(scratch, `to${++n}`);

  test("everything comes along, checked; the source is untouched", () => {
    const dir = folder();
    trashProject(dir, "Other");
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ last: "Beat" }));
    const to = away();
    const r = copyProjectsFolder(dir, to);
    assert.deepEqual(r.clashes, []);
    assert.deepEqual(readdirSync(to).sort(), [TRASH, "Beat", "settings.json"]);
    assert.ok(readFileSync(join(to, "Beat", "samples", "kick.wav")).equals(readFileSync(join(dir, "Beat", "samples", "kick.wav"))));
    assert.ok(existsSync(join(to, TRASH, "Other", "project.json")));
    assert.deepEqual(readdirSync(dir).sort(), [TRASH, "Beat", "settings.json"], "source unchanged");
  });

  test("a folder that already has projects: names that clash refuse it all; its own settings.json and trash are kept", () => {
    const dir = folder();
    trashProject(dir, "Other");
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ last: "Beat" }));
    const to = away();
    mkdirSync(join(to, TRASH, "Old"), { recursive: true });
    writeFileSync(join(to, "settings.json"), "theirs");
    writeFileSync(join(to, "readme.txt"), "x");
    const r = copyProjectsFolder(dir, to, new Date("2026-12-10T12:34:00Z"));
    assert.deepEqual(r.clashes, []);
    assert.equal(readFileSync(join(to, "settings.json"), "utf8"), "theirs");
    assert.ok(existsSync(join(to, TRASH, "Old")));
    assert.ok(existsSync(join(to, TRASH, `from ${dir.split("/").pop()} 2026-12-10 12-34`, "Other", "project.json")));
    const again = copyProjectsFolder(dir, away());
    assert.deepEqual(again.clashes, []);
    const clash = away();
    mkdirSync(join(clash, "beat"), { recursive: true });
    assert.deepEqual(copyProjectsFolder(dir, clash).clashes, ["Beat"]);
    assert.deepEqual(readdirSync(clash), ["beat"], "nothing copied");
  });

  test("the same folder, one inside the other, through a link, or a file: refused before anything is written", () => {
    const dir = folder();
    assert.match(moveProblem(dir, dir) ?? "", /already/);
    assert.match(moveProblem(dir, join(dir, "Beat", "deeper")) ?? "", /inside the projects folder/);
    assert.match(moveProblem(join(dir, "Beat"), dir) ?? "", /projects folder is inside/);
    const file = join(scratch, `file${++n}`);
    writeFileSync(file, "x");
    assert.match(moveProblem(dir, file) ?? "", /not a folder/);
    assert.throws(() => copyProjectsFolder(dir, join(dir, "sub")), /inside/);
    assert.ok(!existsSync(join(dir, "sub")));
  });

  test("an unwritable target or a file that cannot be read: nothing is left in the target, the source is whole, a rerun works", () => {
    const dir = folder();
    const locked = away();
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    try {
      assert.throws(() => copyProjectsFolder(dir, join(locked, "projects")));
      assert.deepEqual(readdirSync(locked), []);
    } finally {
      chmodSync(locked, 0o700);
    }
    const sample = join(dir, "Other", "unreadable.wav");
    writeFileSync(sample, "x");
    chmodSync(sample, 0o000);
    const to = away();
    try {
      assert.throws(() => copyProjectsFolder(dir, to));
      assert.deepEqual(readdirSync(to), [], "no partial copy and no staging folder");
    } finally {
      chmodSync(sample, 0o600);
    }
    // An interrupted earlier run left its staging folder: it is replaced.
    mkdirSync(join(to, STAGING, "0"), { recursive: true });
    writeFileSync(join(to, STAGING, "0", "half"), "x");
    assert.deepEqual(copyProjectsFolder(dir, to).clashes, []);
    assert.deepEqual(readdirSync(to).sort(), ["Beat", "Other"]);
    assert.ok(existsSync(join(dir, "Beat", "project.json")) && existsSync(join(dir, "Other", "unreadable.wav")));
  });

});
