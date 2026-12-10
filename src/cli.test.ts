import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createProject, moveProjects, parseArgs, printConfig, printList, projectExistsIn } from "./cli.ts";
import { resolveConfig } from "./config.ts";
import { newProject } from "./model.ts";
import { layoutFor, writeTo } from "./projects.ts";

const ROOT = join(import.meta.dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "term-mpc-cli-"));
let n = 0;
const fresh = () => {
  const d = join(scratch, `t${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const capture = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
};

describe("parseArgs", () => {
  test("commands", () => {
    assert.deepEqual(parseArgs([]), { kind: "run" });
    assert.deepEqual(parseArgs(["My Beat"]), { kind: "run", open: "My Beat" });
    assert.deepEqual(parseArgs(["--new", "My Beat"]), { kind: "run", open: "My Beat", create: true });
    assert.deepEqual(parseArgs(["--list"]), { kind: "list" });
    assert.deepEqual(parseArgs(["--help"]), { kind: "help" });
    assert.deepEqual(parseArgs(["-h"]), { kind: "help" });
    assert.deepEqual(parseArgs(["--version"]), { kind: "version" });
    assert.deepEqual(parseArgs(["config"]), { kind: "config", action: "show" });
    assert.deepEqual(parseArgs(["config", "--show"]), { kind: "config", action: "show" });
    assert.deepEqual(parseArgs(["config", "init"]), { kind: "config", action: "init" });
    assert.deepEqual(parseArgs(["config", "move-projects"]), { kind: "config", action: "move-projects" });
    assert.deepEqual(parseArgs(["list"]), { kind: "list" });
    assert.deepEqual(parseArgs(["new", "My Beat"]), { kind: "run", open: "My Beat", create: true });
    assert.deepEqual(parseArgs(["--", "list"]), { kind: "run", open: "list" });
    assert.deepEqual(parseArgs(["config", "set", "sampleDirs", "a", "b"]), { kind: "config", action: "set", name: "sampleDirs", words: ["a", "b"] });
    assert.deepEqual(parseArgs(["config", "unset", "autoSave"]), { kind: "config", action: "unset", name: "autoSave" });
    assert.deepEqual(parseArgs(["config", "move", "~/x"]), { kind: "config", action: "move", to: "~/x" });
  });

  test("mistakes are one-line errors", () => {
    for (const argv of [["--nope"], ["a", "b"], ["--new"], ["--new", "a", "b"], ["--list", "x"], ["config", "wipe"], ["..."], ["--new", "..."], ["new"], ["list", "x"], ["--"], ["config", "set", "x"], ["config", "move"], ["config", "move", "a", "b"], ["config", "unset"]]) {
      const c = parseArgs(argv);
      assert.equal(c.kind, "error", argv.join(" "));
      if (c.kind === "error") assert.ok(c.message.length > 0 && !c.message.includes("\n"));
    }
  });
});

describe("the entry", () => {
  const run = (args: string[], extra: Record<string, string> = {}) => {
    const home = fresh();
    const env = { PATH: process.env.PATH ?? "", HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "data"), TERM_MPC_SINK: "null", ...extra };
    return spawnSync(process.execPath, ["--experimental-strip-types", join(ROOT, "src", "app.ts"), ...args], { env, encoding: "utf8", cwd: home, input: "" });
  };

  test("argument errors exit non-zero with one line and never start the interface", () => {
    const r = run(["--bogus"]);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr.trim().split("\n").length, 1);
    assert.match(r.stderr, /unknown option --bogus/);
  });

  test("a missing project without a terminal is refused, not created", () => {
    const r = run(["Nothing Here"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no project named Nothing Here .*--new/);
    assert.equal(r.stdout, "");
  });

  test("--version, --help and config print and exit 0", () => {
    assert.match(run(["--version"]).stdout, /^term-mpc \d+\.\d+\.\d+/);
    assert.match(run(["--help"]).stdout, /usage: term-mpc/);
    const c = run(["config"], { TERM_MPC_LEAD_FRAMES: "512" });
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, /audio\.leadFrames\s+512\s+env TERM_MPC_LEAD_FRAMES/);
    assert.match(c.stdout, /projectsDir\s+~\/(data\/term-mpc-data|Library\/Application Support\/term-mpc)\/projects\s+default|projectsDir\s+\S.*\/projects\s+app folder/);
  });
});

describe("the entry: settings and projects on disk", () => {
  const home = fresh();
  const env = { PATH: process.env.PATH ?? "", HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "data"), TERM_MPC_SINK: "null" };
  const run = (args: string[], extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["--experimental-strip-types", join(ROOT, "src", "app.ts"), ...args], { env: { ...env, ...extra }, encoding: "utf8", cwd: home, input: "" });
  const file = join(home, ".config", "term-mpc", "config.json");

  test("config set and unset write the file, check the value, and say when a variable still wins", () => {
    let r = run(["config", "set", "audio.latencyMs", "45"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).audio.latencyMs, 45);
    r = run(["config", "set", "audio.latencyMs", "2"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /from 5 to 1000/);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).audio.latencyMs, 45, "a bad value is not written");
    r = run(["config", "set", "nope", "1"]);
    assert.equal(r.status, 2);
    r = run(["config", "set", "autoSave", "off"], { TERM_MPC_AUTOSAVE: "on" });
    assert.equal(r.status, 0);
    assert.match(r.stderr, /TERM_MPC_AUTOSAVE is set and still wins/);
    assert.match(run(["config"], { TERM_MPC_AUTOSAVE: "on" }).stdout, /autoSave\s+true\s+env TERM_MPC_AUTOSAVE/);
    assert.match(run(["config"]).stdout, /autoSave\s+false\s+file/);
    assert.equal(run(["config", "unset", "autoSave"]).status, 0);
    assert.match(run(["config"]).stdout, /autoSave\s+true\s+default/);
  });

  test("a broken config file: the commands still run, it is reported, and nothing writes over it", () => {
    const keep = readFileSync(file, "utf8");
    writeFileSync(file, `{ "projectsDir": "~/mine", `);
    const r = run(["config"]);
    assert.equal(r.status, 0);
    assert.match(r.stderr, /not valid JSON/);
    const s = run(["config", "set", "autoSave", "off"]);
    assert.equal(s.status, 1);
    assert.match(s.stderr, /fix it first/);
    assert.equal(run(["list"]).status, 0);
    assert.equal(run(["config", "init"]).status, 1);
    assert.equal(readFileSync(file, "utf8"), `{ "projectsDir": "~/mine", `);
    writeFileSync(file, keep);
  });

  test("new, list, open: a project that cannot be read or is open elsewhere is refused before the interface starts", () => {
    const projects = join(home, "projects");
    const pin = { TERM_MPC_PROJECTS_DIR: projects };
    mkdirSync(join(projects, "Broken"), { recursive: true });
    writeFileSync(join(projects, "Broken", "project.json"), "{ half");
    const b = run(["Broken"], pin);
    assert.equal(b.status, 1);
    assert.match(b.stderr, /cannot be read; nothing was opened or changed/);
    assert.equal(readFileSync(join(projects, "Broken", "project.json"), "utf8"), "{ half");
    createProject(projects, ROOT, "Busy");
    writeFileSync(join(projects, "Busy", ".term-mpc.lock"), JSON.stringify({ pid: process.pid, host: hostname() }));
    const h = run(["busy"], pin);
    assert.equal(h.status, 1);
    assert.match(h.stderr, /Busy is open in another term-mpc \(pid \d+\)/);
    const n = run(["new", "busy"], pin);
    assert.equal(n.status, 1);
    assert.match(n.stderr, /already exists/);
    assert.match(run(["list"], pin).stdout, /Busy/);
  });

  test("config move: copies, checks, switches; refuses an env-set folder, a folder inside, and a clash, changing nothing", () => {
    const h2 = fresh();
    const env2 = { HOME: h2, XDG_CONFIG_HOME: join(h2, ".config"), XDG_DATA_HOME: join(h2, "data") };
    const from = join(h2, "old projects");
    createProject(from, ROOT, "One");
    createProject(from, ROOT, "Two");
    const cfg = join(h2, ".config", "term-mpc", "config.json");
    assert.equal(run(["config", "set", "projectsDir", from], env2).status, 0);
    const before = readFileSync(cfg, "utf8");
    assert.match(run(["config", "move", join(h2, "x")], { ...env2, TERM_MPC_PROJECTS_DIR: from }).stderr, /TERM_MPC_PROJECTS_DIR sets the projects folder/);
    const inside = run(["config", "move", join(from, "One", "in")], env2);
    assert.equal(inside.status, 1);
    assert.match(inside.stderr, /inside the projects folder.*Nothing was changed/);
    mkdirSync(join(h2, "taken", "two"), { recursive: true });
    const clash = run(["config", "move", join(h2, "taken")], env2);
    assert.equal(clash.status, 1);
    assert.match(clash.stderr, /already has Two/);
    assert.equal(readFileSync(cfg, "utf8"), before, "the config file is not touched");
    const ok = run(["config", "move", "~/Music/beats"], env2);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /the originals are still in/);
    const to = join(h2, "Music", "beats");
    for (const name of ["One", "Two"]) assert.ok(existsSync(join(to, name, "project.json")) && existsSync(join(from, name, "project.json")));
    assert.equal(JSON.parse(readFileSync(cfg, "utf8")).projectsDir, to);
    assert.match(run(["list"], env2).stdout, /projects in ~\/Music\/beats/);
  });
});

describe("listing, creating, moving", () => {
  test("--list: most recent first, with modified time and length", () => {
    const dir = fresh();
    const layout = layoutFor(ROOT, {}, dir);
    const a = newProject("Older");
    writeTo(join(dir, "Older"), a, layout);
    const b = newProject("Newer");
    b.sequences[0].events.push({ tick: 0, pad: 0, vel: 100, dur: 10 });
    b.song = [0, 0];
    writeTo(join(dir, "Newer"), b, layout);
    const old = new Date(Date.now() - 3 * 86400_000);
    utimesSync(join(dir, "Older", "project.json"), old, old);
    const c = resolveConfig({ env: { TERM_MPC_PROJECTS_DIR: dir }, home: "/h", os: "linux", appRoot: fresh(), cwd: "/", text: null, file: "/h/c.json" });
    const cap = capture();
    assert.equal(printList(c, cap.io), 0);
    assert.equal(cap.out.length, 3);
    assert.match(cap.out[1], /^ {2}Newer\s+\d{4}-\d\d-\d\d \d\d:\d\d\s+just now\s+0:08\s+song, 2 parts$/);
    assert.match(cap.out[2], /^ {2}Older\s+.*3d ago\s+-\s+empty$/);
  });

  test("createProject refuses a taken name, any case", () => {
    const dir = fresh();
    assert.equal(createProject(dir, ROOT, "My Beat"), "My Beat");
    assert.ok(existsSync(join(dir, "My Beat", "project.json")));
    assert.equal(JSON.parse(readFileSync(join(dir, "My Beat", "project.json"), "utf8")).name, "My Beat");
    assert.throws(() => createProject(dir, ROOT, "my beat"), /already exists/);
    assert.equal(projectExistsIn(dir, "my beat"), "My Beat");
    assert.equal(projectExistsIn(dir, "Other"), null);
  });

  test("config move-projects copies, keeps the originals, and refuses a clash without copying anything", () => {
    const appRoot = fresh();
    const home = fresh();
    const from = join(appRoot, "projects");
    for (const name of ["A", "B", ".working"]) {
      mkdirSync(join(from, name, "samples"), { recursive: true });
      writeFileSync(join(from, name, "project.json"), JSON.stringify({ version: 3, name }));
      writeFileSync(join(from, name, "samples", "x.wav"), name);
    }
    writeFileSync(join(from, "settings.json"), JSON.stringify({ last: "B", app: {} }));
    const conf = () => resolveConfig({ env: {}, home, os: "linux", appRoot, cwd: home, text: null, file: join(home, "c.json") });
    const before = conf();
    assert.equal(before.legacy, from);
    const cap = capture();
    assert.equal(moveProjects(before, appRoot, cap.io), 0, cap.err.join());
    const to = before.defaultProjectsDir;
    for (const name of ["A", "B", ".working"]) {
      assert.equal(readFileSync(join(to, name, "samples", "x.wav"), "utf8"), name);
      assert.ok(existsSync(join(from, name, "project.json")), "original kept");
    }
    assert.equal(JSON.parse(readFileSync(join(to, "settings.json"), "utf8")).last, "B");
    assert.equal(conf().legacy, null, "the default folder is used from now on");
    // Run again: every name clashes, nothing changes.
    writeFileSync(join(to, "A", "project.json"), "mine");
    const again = capture();
    assert.equal(moveProjects(before, appRoot, again.io), 1);
    assert.match(again.err[0], /already has A, B\./);
    assert.equal(readFileSync(join(to, "A", "project.json"), "utf8"), "mine");
  });

  test("printConfig names the source of each setting and the app-folder note", () => {
    const appRoot = fresh();
    mkdirSync(join(appRoot, "projects", "Old"), { recursive: true });
    writeFileSync(join(appRoot, "projects", "Old", "project.json"), "{}");
    const c = resolveConfig({ env: {}, home: fresh(), os: "linux", appRoot, cwd: "/", text: `{"audio": {"sink": "null"}, "bogus": 1}`, file: "/x/config.json" });
    const cap = capture();
    printConfig(c, cap.io);
    const text = cap.out.join("\n");
    assert.match(text, /audio\.sink\s+null\s+file/);
    assert.match(text, /projectsDir\s+.*\/projects\s+app folder/);
    assert.match(text, /config move-projects/);
    assert.deepEqual(cap.err, ['config: unknown key "bogus" (ignored)']);
  });
});
