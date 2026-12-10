import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { audioEnv, loadConfig, parseJsonc, resolveConfig, template, writeSetting, type ConfigInput } from "./config.ts";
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
});
