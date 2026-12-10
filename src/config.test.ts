import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { spawnSync } from "node:child_process";
import { audioEnv, loadConfig, parseJsonc, resolveConfig, template, typedValue, writeSetting, type ConfigInput } from "./config.ts";
import { configFile, dataDir } from "./platform.ts";

const scratch = mkdtempSync(join(tmpdir(), "term-mpc-config-"));
let n = 0;
const fresh = () => {
  const d = join(scratch, `t${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};

function input(text: string | null, over: Partial<ConfigInput> = {}): ConfigInput {
  return { env: {}, home: "/home/u", os: "linux", appRoot: fresh(), cwd: "/work", text, file: "/home/u/.config/term-mpc/config.json", ...over };
}

describe("config paths", () => {
  test("the file is under XDG_CONFIG_HOME or ~/.config on both platforms", () => {
    assert.equal(configFile({}, "/home/u"), "/home/u/.config/term-mpc/config.json");
    assert.equal(configFile({ XDG_CONFIG_HOME: "/x" }, "/home/u"), "/x/term-mpc/config.json");
    assert.equal(configFile({ XDG_CONFIG_HOME: "rel" }, "/home/u"), "/home/u/.config/term-mpc/config.json");
  });

  test("data is where the installer's launcher kept projects", () => {
    assert.equal(dataDir("mac", {}, "/Users/u"), "/Users/u/Library/Application Support/term-mpc");
    assert.equal(dataDir("linux", {}, "/home/u"), "/home/u/.local/share/term-mpc-data");
    assert.equal(dataDir("linux", { XDG_DATA_HOME: "/d" }, "/home/u"), "/d/term-mpc-data");
  });
});

describe("resolveConfig", () => {
  test("defaults with no file, from a checkout or installed alike", () => {
    const c = resolveConfig(input(null));
    assert.equal(c.fileFound, false);
    assert.deepEqual(c.problems, []);
    assert.deepEqual(c.projectsDir, { value: "/home/u/.local/share/term-mpc-data/projects", source: "default" });
    assert.deepEqual(c.sampleDirs.value, ["/home/u/Music/term-mpc"]);
    assert.equal(c.exportDir.value, null);
    assert.equal(c.recordingsDir.value, "/home/u/.local/share/term-mpc-data/recordings");
    assert.equal(c.sink.value, "auto");
    assert.equal(c.autoSave.value, true);
    assert.equal(c.legacy, null);
    const mac = resolveConfig(input(null, { os: "mac", home: "/Users/u" }));
    assert.equal(mac.projectsDir.value, "/Users/u/Library/Application Support/term-mpc/projects");
  });

  test("environment > file > default, per setting", () => {
    const text = `{
      // comments are fine
      "projectsDir": "~/beats",
      "sampleDirs": ["~/a", "/b", "rel"],
      "audio": { "sink": "null", "latencyMs": 50, "input": "USB Mic" }, /* block */
      "autoSave": false,
    }`;
    const c = resolveConfig(input(text, { env: { TERM_MPC_PROJECTS_DIR: "here", TERM_MPC_LEAD_FRAMES: "2048", TERM_MPC_AUTOSAVE: "on" } }));
    assert.deepEqual(c.problems, []);
    assert.deepEqual(c.projectsDir, { value: "/work/here", source: "env" });
    assert.deepEqual(c.sampleDirs, { value: ["/home/u/a", "/b", "/home/u/rel"], source: "file" });
    assert.deepEqual(c.sink, { value: "null", source: "file" });
    assert.deepEqual(c.latencyMs, { value: 50, source: "file" });
    assert.deepEqual(c.leadFrames, { value: 2048, source: "env" });
    assert.deepEqual(c.input, { value: "USB Mic", source: "file" });
    assert.deepEqual(c.autoSave, { value: true, source: "env" });
    assert.deepEqual(c.autoSaveSeconds, { value: 1, source: "default" });
  });

  test("TERM_MPC_SAMPLES_DIR may list several folders", () => {
    const c = resolveConfig(input(null, { env: { TERM_MPC_SAMPLES_DIR: "/a:~/b" } }));
    assert.deepEqual(c.sampleDirs.value, ["/a", "/home/u/b"]);
  });

  test("unknown keys and bad values: one line each naming the key, defaults kept", () => {
    const text = `{ "projectDir": "/x", "audio": { "sink": "speakers", "latency": 3, "leadFrames": 1.5 }, "autoSave": "maybe", "sampleDirs": [] }`;
    const c = resolveConfig(input(text, { env: { TERM_MPC_SINK_LATENCY_MS: "fast" } }));
    assert.equal(c.problems.length, 7, c.problems.join("\n"));
    for (const key of ['"projectDir"', '"audio.sink"', '"audio.latency"', '"audio.leadFrames"', '"autoSave"', '"sampleDirs"', "TERM_MPC_SINK_LATENCY_MS"]) {
      assert.ok(c.problems.some((p) => p.includes(key)), `${key} named`);
    }
    assert.ok(c.problems.every((p) => !p.includes("\n")));
    assert.equal(c.sink.value, "auto");
    assert.equal(c.latencyMs.source, "default");
    assert.equal(c.autoSave.value, true);
  });

  test("a file that is not JSON is reported, not thrown", () => {
    const c = resolveConfig(input("{ nope"));
    assert.equal(c.problems.length, 1);
    assert.match(c.problems[0], /not valid JSON/);
    assert.equal(c.projectsDir.source, "default");
  });

  test("the app folder's projects stay in use until the default folder has some", () => {
    const appRoot = fresh();
    const home = fresh();
    const write = (dir: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "project.json"), "{}");
    };
    write(join(appRoot, "projects", "Old Beat"));
    const c = resolveConfig(input(null, { appRoot, home }));
    assert.equal(c.legacy, join(appRoot, "projects"));
    assert.deepEqual(c.projectsDir, { value: join(appRoot, "projects"), source: "app folder" });
    // A file or env setting wins over it.
    assert.equal(resolveConfig(input(`{"projectsDir": "/p"}`, { appRoot, home })).legacy, null);
    assert.equal(resolveConfig(input(null, { appRoot, home, env: { TERM_MPC_PROJECTS_DIR: "/p" } })).projectsDir.value, "/p");
    // Once the default folder holds projects (after config move-projects), it is used.
    write(join(home, ".local/share/term-mpc-data/projects", "Old Beat"));
    const after = resolveConfig(input(null, { appRoot, home }));
    assert.equal(after.legacy, null);
    assert.equal(after.projectsDir.source, "default");
  });

  test("audioEnv carries only what was set", () => {
    const c = resolveConfig(input(`{"audio": {"sink": "null", "input": 2}}`, { env: { TERM_MPC_LEAD_FRAMES: "512" } }));
    assert.deepEqual(audioEnv(c), { TERM_MPC_SINK: "null", TERM_MPC_LEAD_FRAMES: "512", TERM_MPC_INPUT: "2" });
  });

  test("loadConfig: a missing file is normal", () => {
    const home = fresh();
    const c = loadConfig({}, { home, os: "linux", appRoot: fresh(), cwd: home });
    assert.equal(c.fileFound, false);
    assert.deepEqual(c.problems, []);
  });
});

describe("the config file", () => {
  test("the template parses and sets nothing", () => {
    for (const os of ["mac", "linux"] as const) {
      const c = resolveConfig(input(template(os)));
      assert.deepEqual(c.problems, []);
      assert.ok(c.fileFound);
      assert.equal(c.projectsDir.source, "default");
    }
  });

  test("writeSetting keeps comments and other keys, replaces the value in place", () => {
    const file = join(fresh(), "config.json");
    writeFileSync(file, template("linux"));
    writeSetting(file, "sampleDirs", ["/a", "/b c"]);
    writeSetting(file, "projectsDir", "/p");
    writeSetting(file, "projectsDir", "/q");
    const text = readFileSync(file, "utf8");
    assert.ok(text.includes("// term-mpc settings."));
    assert.equal(text.match(/"projectsDir": "\/q"/g)?.length, 1);
    assert.deepEqual(parseJsonc(text), { projectsDir: "/q", sampleDirs: ["/a", "/b c"] });
    writeFileSync(file, `{\n  "autoSave": false, // off\n  "sampleDirs": [\n    "/x"\n  ] /* mine */\n}\n`);
    writeSetting(file, "sampleDirs", ["/y"]);
    const after = readFileSync(file, "utf8");
    assert.deepEqual(parseJsonc(after), { autoSave: false, sampleDirs: ["/y"] });
    assert.ok(after.includes("// off") && after.includes("/* mine */"));
  });

  test("writeSetting creates a missing file and refuses a broken one", () => {
    const dir = fresh();
    const file = join(dir, "term-mpc", "config.json");
    writeSetting(file, "projectsDir", "/p");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { projectsDir: "/p" });
    writeFileSync(file, "{ broken");
    assert.throws(() => writeSetting(file, "projectsDir", "/q"), /has an error/);
    assert.equal(readFileSync(file, "utf8"), "{ broken");
  });

  test("writeSetting reaches into audio, keeps unknown keys, and null puts the default back", () => {
    const file = join(fresh(), "config.json");
    writeFileSync(file, `{\n  // mine\n  "future": 1,\n  "audio": { "sink": "null" }\n}\n`);
    writeSetting(file, "audio.latencyMs", 40);
    writeSetting(file, "audio.sink", null);
    writeSetting(file, "autoSave", false);
    writeSetting(file, "autoSave", null);
    const text = readFileSync(file, "utf8");
    assert.ok(text.includes("// mine"));
    assert.deepEqual(parseJsonc(text), { future: 1, audio: { latencyMs: 40 }, autoSave: null });
    const c = resolveConfig(input(text));
    assert.equal(c.latencyMs.value, 40);
    assert.equal(c.autoSave.source, "default");
    assert.deepEqual(c.problems, ['config: unknown key "future" (ignored)']);
  });

  test("typedValue checks a value the way the file is read", () => {
    assert.equal(typedValue("audio.latencyMs", ["40"], "/w", "/h"), 40);
    assert.equal(typedValue("autoSave", ["off"], "/w", "/h"), false);
    assert.equal(typedValue("projectsDir", ["beats"], "/w", "/h"), "/w/beats");
    assert.equal(typedValue("projectsDir", ["~/beats"], "/w", "/h"), "~/beats");
    assert.deepEqual(typedValue("sampleDirs", ["a", "/b"], "/w", "/h"), ["/w/a", "/b"]);
    assert.throws(() => typedValue("audio.latencyMs", ["4"], "/w", "/h"), /from 5 to 1000/);
    assert.throws(() => typedValue("audio.sink", ["speakers"], "/w", "/h"), /not a sink/);
    assert.throws(() => typedValue("projectDir", ["/x"], "/w", "/h"), /no setting named projectDir/);
    assert.throws(() => typedValue("projectsDir", ["/a", "/b"], "/w", "/h"), /one value/);
  });

  test("a config file that cannot be read is reported, and loading never writes it", () => {
    const dir = fresh();
    const file = join(dir, "config.json");
    mkdirSync(file);
    const c = loadConfig({}, { home: dir, os: "linux", appRoot: fresh(), cwd: dir, file });
    assert.match(c.problems[0], /cannot be read/);
    const half = join(dir, "half.json");
    writeFileSync(half, `{ "projectsDir": "/mine", "audio": { "sink": `);
    const h = loadConfig({}, { home: dir, os: "linux", appRoot: fresh(), cwd: dir, file: half });
    assert.match(h.problems[0], /not valid JSON/);
    assert.equal(readFileSync(half, "utf8"), `{ "projectsDir": "/mine", "audio": { "sink": `);
  });
});

describe("cache and the app folder", () => {
  test("cacheDir: environment > file > the platform's cache folder", () => {
    assert.equal(resolveConfig(input(null)).cacheDir.value, "/home/u/.cache/term-mpc");
    assert.equal(resolveConfig(input(null, { os: "mac", home: "/Users/u" })).cacheDir.value, "/Users/u/Library/Caches/term-mpc");
    assert.deepEqual(resolveConfig(input(`{"cacheDir": "~/c"}`)).cacheDir, { value: "/home/u/c", source: "file" });
    assert.deepEqual(resolveConfig(input(`{"cacheDir": "~/c"}`, { env: { TERM_MPC_CACHE_DIR: "/e" } })).cacheDir, { value: "/e", source: "env" });
  });

  test("an older checkout's projects/ is named when another folder is in use", () => {
    const appRoot = fresh();
    const home = fresh();
    for (const dir of [join(appRoot, "projects", "Old"), join(home, ".local/share/term-mpc-data/projects", "New")]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "project.json"), "{}");
    }
    const c = resolveConfig(input(null, { appRoot, home }));
    assert.equal(c.legacy, null);
    assert.equal(c.appFolderProjects, join(appRoot, "projects"));
    assert.equal(resolveConfig(input(null, { appRoot: fresh(), home })).appFolderProjects, null);
  });
});

describe("headless runs", () => {
  test("TERM_MPC_SMOKE pins every folder and the config file to temp folders, whatever HOME is", () => {
    const script = `import("./src/config.ts").then(({ appConfig }) => { const c = appConfig(); console.log(JSON.stringify({ file: c.file, p: c.projectsDir.value, s: c.sampleDirs.value, r: c.recordingsDir.value, c: c.cacheDir.value, sink: c.sink.value, x: process.env.TERM_MPC_EXPORT_DIR ?? null })); })`;
    const env = { PATH: process.env.PATH ?? "", HOME: "/nonexistent-term-mpc-home", TMPDIR: fresh(), TERM_MPC_SMOKE: "1", TERM_MPC_PROJECTS_DIR: "/nonexistent-term-mpc-home/p", TERM_MPC_SAMPLES_DIR: "/tmp/ok:/nonexistent-term-mpc-home/s" };
    const r = spawnSync(process.execPath, ["--experimental-strip-types", "-e", script], { cwd: join(import.meta.dirname, ".."), env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout) as { file: string; p: string; s: string[]; r: string; c: string; sink: string; x: string | null };
    for (const path of [out.file, out.p, ...out.s, out.r, out.c]) assert.ok(path.startsWith(env.TMPDIR) || path.startsWith("/private" + env.TMPDIR), path);
    assert.equal(out.sink, "null");
    assert.equal(out.x, null, "exports follow the takes");
  });
});
