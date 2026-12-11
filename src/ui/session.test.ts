// The current project against the projects folder (no TERM_MPC_STATE here,
// unlike testenv.ts): name clashes in any case, Delete of the open project,
// another running term-mpc holding a project, and moving the projects folder.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { tempDir } from "../tempdir.ts";

const ROOT_DIR = tempDir("term-mpc-session-");
const PROJECTS = join(ROOT_DIR, "projects");
Object.assign(process.env, {
  TERM_MPC_RECORD_DIR: join(ROOT_DIR, "recordings"),
  TERM_MPC_PROJECTS_DIR: PROJECTS,
  TERM_MPC_SAMPLES_DIR: join(ROOT_DIR, "samples"),
  TERM_MPC_SINK: "null",
  XDG_CONFIG_HOME: join(ROOT_DIR, "config"),
  XDG_DATA_HOME: join(ROOT_DIR, "data"),
  TERM_MPC_SMOKE: "1",
});
delete process.env.TERM_MPC_STATE;

const assert = (await import("node:assert/strict")).default;
const { after, test } = await import("node:test");
const { newProject } = await import("../model.ts");
const { layoutFor, writeTo, writeSettings } = await import("../projects.ts");
const { LOCK_FILE } = await import("../lock.ts");

// Another process that stays alive while the tests run: its pid holds locks.
const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
after(() => other.kill());
const lockFor = (name: string, pid: number) => writeFileSync(join(PROJECTS, name, LOCK_FILE), JSON.stringify({ pid, host: hostname() }));

const layout = layoutFor(join(import.meta.dirname, "..", ".."), {}, PROJECTS);
for (const name of ["My Beat", "Locked", "Other"]) writeTo(join(PROJECTS, name), newProject(name), layout);
writeFileSync(join(PROJECTS, "settings.json"), JSON.stringify({ last: "Locked", app: {} }));
lockFor("Locked", other.pid!);

const session = await import("./session.ts");
const { makeState } = await import("./state.ts");
const { loadState } = await import("./edit.ts");
const nameIn = (dir: string) => JSON.parse(readFileSync(join(dir, "project.json"), "utf8")).name;

test("a last project open in another term-mpc opens without saving over it", () => {
  const state = makeState();
  loadState(state);
  assert.equal(session.currentName(), "Locked");
  assert.match(session.readOnlyReason() ?? "", /another term-mpc \(pid \d+\)/);
  state.project = { ...state.project, bpm: 133 };
  session.saveCurrent(state);
  assert.notEqual(JSON.parse(readFileSync(join(PROJECTS, "Locked", "project.json"), "utf8")).bpm, 133);
  // Save As keeps a copy and takes it over.
  session.saveCopyAs(state, "Mine Now");
  assert.equal(session.readOnlyReason(), null);
  assert.equal(JSON.parse(readFileSync(join(PROJECTS, "Mine Now", LOCK_FILE), "utf8")).pid, process.pid);
});

test("a project open in another term-mpc is not opened, renamed or deleted here", () => {
  const state = makeState();
  assert.ok(session.projectHeld("Locked"));
  assert.equal(session.loadUser(state, "Locked"), false);
  assert.throws(() => session.renameSaved(state, "Locked", "Gone"), /open in another term-mpc/);
  assert.throws(() => session.trashSaved(state, "Locked"), /open in another term-mpc/);
  assert.ok(existsSync(join(PROJECTS, "Locked", "project.json")));
  // A lock left by a process that is gone is taken over.
  lockFor("Other", 2 ** 22 + 12345);
  assert.equal(session.projectHeld("Other"), null);
  assert.ok(session.loadUser(state, "Other"));
  assert.equal(JSON.parse(readFileSync(join(PROJECTS, "Other", LOCK_FILE), "utf8")).pid, process.pid);
});

test("a name that differs only in case is the same project: Save Project asks, Save As refuses", () => {
  const state = makeState();
  session.loadUser(state, "Other");
  assert.equal(session.projectExists("my beat"), "My Beat");
  assert.equal(session.projectExists("MY BEAT "), "My Beat");
  assert.throws(() => session.saveCopyAs(state, "my beat"), /a project named My Beat already exists/);
  assert.equal(nameIn(join(PROJECTS, "My Beat")), "My Beat");
  assert.equal(session.currentName(), "Other");
});

test("a name that lands on a file of the projects folder is refused", () => {
  const state = makeState();
  const before = readFileSync(join(PROJECTS, "settings.json"), "utf8");
  assert.throws(() => session.saveAs(state, "settings.json"), /already exists in the projects folder/);
  assert.throws(() => session.saveCopyAs(state, "Settings.JSON"), /already exists/);
  assert.equal(readFileSync(join(PROJECTS, "settings.json"), "utf8"), before);
});

test("Delete of the open project keeps its latest changes in the trash", () => {
  const state = makeState();
  writeTo(join(PROJECTS, "Doomed"), newProject("Doomed"), layout);
  assert.ok(session.loadUser(state, "Doomed"));
  state.project = { ...state.project, bpm: 147 };
  const dest = session.trashSaved(state, "Doomed");
  assert.equal(JSON.parse(readFileSync(join(dest, "project.json"), "utf8")).bpm, 147);
  assert.ok(!existsSync(join(dest, LOCK_FILE)), "the lock does not go to the trash");
  assert.notEqual(session.currentName(), "Doomed");
});

test("a new projects folder gets a checked copy and is used at once; the old one stays", async () => {
  const state = makeState();
  session.loadUser(state, "Other");
  const from = session.LAYOUT.projectsDir;
  // TERM_MPC_PROJECTS_DIR sets it here: refused.
  assert.match(session.setProjectsFolder(state, join(ROOT_DIR, "elsewhere")), /TERM_MPC_PROJECTS_DIR/);
  assert.ok(!existsSync(join(ROOT_DIR, "elsewhere")));
  session.CONFIG.projectsDir = { value: from, source: "default" };
  assert.throws(() => session.setProjectsFolder(state, join(from, "My Beat", "inside")), /inside the projects folder/);
  // Locked is open in the other process: nothing is copied while it is.
  assert.throws(() => session.setProjectsFolder(state, join(ROOT_DIR, "elsewhere")), /Locked is open in another term-mpc/);
  const gone = new Promise((resolve) => other.once("exit", resolve));
  other.kill();
  await gone;
  const to = join(ROOT_DIR, "elsewhere");
  mkdirSync(to);
  writeFileSync(join(to, "notes.txt"), "mine");
  state.project = { ...state.project, bpm: 101 };
  assert.match(session.setProjectsFolder(state, to), /in use; the originals stay/);
  assert.equal(session.LAYOUT.projectsDir, to);
  for (const name of ["My Beat", "Locked", "Other", "Mine Now"]) {
    assert.ok(existsSync(join(to, name, "project.json")), name);
    assert.ok(existsSync(join(from, name, "project.json")), `${name} kept`);
  }
  assert.ok(existsSync(join(to, ".trash", "Doomed", "project.json")), "the trash comes along");
  assert.equal(JSON.parse(readFileSync(join(to, "Other", "project.json"), "utf8")).bpm, 101, "saved before the copy");
  assert.equal(readFileSync(join(to, "notes.txt"), "utf8"), "mine");
  assert.match(readFileSync(session.CONFIG.file, "utf8"), new RegExp(JSON.stringify(to).replace(/[/.]/g, "\\$&")));
  // From now on it saves into the new folder.
  state.project = { ...state.project, bpm: 102 };
  session.saveCurrent(state);
  assert.equal(JSON.parse(readFileSync(join(to, "Other", "project.json"), "utf8")).bpm, 102);
  assert.equal(JSON.parse(readFileSync(join(from, "Other", "project.json"), "utf8")).bpm, 101);
});
