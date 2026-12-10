// install.sh, uninstall.sh and doctor.sh under a faked `uname`, into a
// scratch prefix and HOME. `node` is a stub too, so the launcher prints what
// it would start the app with instead of starting it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const SCRIPTS = join(ROOT, ".justfiles", "scripts");
const dir = mkdtempSync(join(tmpdir(), "term-mpc-install-"));
const fakes = join(dir, "fakes");
mkdirSync(fakes);
const stub = (name: string, body: string) => {
  writeFileSync(join(fakes, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(fakes, name), 0o755);
};
stub("uname", 'echo "$FAKE_UNAME"');
// Only the tools the scripts need, so a real pw-cat or pactl on this machine is never found.
const core = join(dir, "core");
mkdirSync(core);
for (const tool of ["dirname", "mkdir", "cat", "chmod", "mv", "rm"]) {
  const real = spawnSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
  symlinkSync(real, join(core, tool));
}
const PATH = `${fakes}:${core}`;
stub("node", 'case "$1" in -p) echo 24 ;; -v) echo v24.0.0 ;; *) echo "PROJECTS=${TERM_MPC_PROJECTS_DIR:-unset} ARGS=$*" ;; esac');

let n = 0;
function run(script: string, args: string[], uname: string, extra: Record<string, string> = {}) {
  const home = join(dir, `home-${++n}`);
  mkdirSync(home);
  const env: Record<string, string> = { HOME: home, PATH, FAKE_UNAME: uname, ...extra };
  const out = spawnSync("/bin/sh", [join(SCRIPTS, script), ...args], { cwd: ROOT, env, encoding: "utf8" });
  return { home, env, code: out.status, out: out.stdout, err: out.stderr };
}

/** Runs an installed launcher with the stub node; returns what it passed on. */
function launch(launcher: string, env: Record<string, string>, args: string[] = []): string {
  const out = spawnSync("/bin/sh", [launcher, ...args], { env, encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout.trim();
}

describe("install", () => {
  test("Linux: installs; the launcher leaves the folders to the app and passes arguments on", () => {
    const prefix = join(dir, "prefix-linux");
    const r = run("install.sh", [prefix, "--link"], "Linux");
    assert.equal(r.code, 0, r.err);
    const launcher = join(prefix, "bin", "term-mpc");
    assert.match(r.out, new RegExp(`projects:  ${r.home}/.local/share/term-mpc-data/projects`));
    const env = { HOME: r.home, PATH: r.env.PATH };
    assert.equal(launch(launcher, env, ["--new", "My Beat"]), `PROJECTS=unset ARGS=--experimental-strip-types ${ROOT}/src/app.ts --new My Beat`);
    const own = join(dir, "own-projects");
    assert.match(launch(launcher, { ...env, TERM_MPC_PROJECTS_DIR: own }), new RegExp(`^PROJECTS=${own} `));
    assert.ok(!existsSync(join(r.home, ".local/share/term-mpc-data")), "the launcher creates nothing");
  });

  test("macOS: the launcher sets no folder either", () => {
    const prefix = join(dir, "prefix-mac");
    const r = run("install.sh", [prefix, "--link"], "Darwin");
    assert.equal(r.code, 0, r.err);
    const text = readFileSync(join(prefix, "bin", "term-mpc"), "utf8");
    assert.ok(!text.includes("TERM_MPC_PROJECTS_DIR"), text);
    assert.match(r.out, /projects:  ~\/Library\/Application Support\/term-mpc\/projects/);
  });

  test("other systems are refused", () => {
    const r = run("install.sh", [join(dir, "prefix-bsd"), "--link"], "FreeBSD");
    assert.equal(r.code, 1);
    assert.match(r.err, /macOS and Linux only \(found FreeBSD\)/);
    assert.ok(!existsSync(join(dir, "prefix-bsd")), "nothing was written");
  });

  test("uninstall removes only the command and names what it left", () => {
    const prefix = join(dir, "prefix-un");
    const r = run("install.sh", [prefix, "--link"], "Linux");
    assert.equal(r.code, 0, r.err);
    mkdirSync(join(r.home, ".local/share/term-mpc-data/projects/mine"), { recursive: true });
    mkdirSync(join(r.home, ".cache/term-mpc"), { recursive: true });
    const out = spawnSync("/bin/sh", [join(SCRIPTS, "uninstall.sh"), prefix], { env: r.env, encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
    assert.ok(!existsSync(join(prefix, "bin", "term-mpc")));
    assert.ok(existsSync(join(r.home, ".local/share/term-mpc-data/projects/mine")));
    assert.match(out.stdout, /left in place \(your projects\): .*\.local\/share\/term-mpc-data/);
    assert.match(out.stdout, /left in place \(audio helper\): .*\.cache\/term-mpc/);
  });
});

describe("doctor", () => {
  test("Linux: names the output player it found and pactl", () => {
    const linuxBins = join(dir, "linux-bins");
    mkdirSync(linuxBins);
    for (const name of ["paplay", "pactl"]) {
      writeFileSync(join(linuxBins, name), "#!/bin/sh\n");
      chmodSync(join(linuxBins, name), 0o755);
    }
    const found = run("doctor.sh", [], "Linux", { PATH: `${PATH}:${linuxBins}` });
    assert.match(found.out, new RegExp(`output\\s+paplay \\(${linuxBins}/paplay\\)`));
    assert.match(found.out, /pactl\s+found/);
    assert.doesNotMatch(found.out, /^cc /m);
    const none = run("doctor.sh", [], "Linux", {});
    assert.match(none.out, /output\s+missing — install pipewire/);
    assert.match(none.out, /pactl\s+missing/);
  });

  test("macOS: still reports the compiler", () => {
    const r = run("doctor.sh", [], "Darwin");
    assert.match(r.out, /^cc\s+/m);
    assert.doesNotMatch(r.out, /^output\s+/m);
  });
});
