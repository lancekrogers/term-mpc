// term-mpc: a terminal implementation of the Akai MPC Sample.
//
// This entry reads the command line and the settings (src/config.ts) before
// anything starts the audio engine: list, config, help and version print
// and exit, and an argument mistake exits non-zero without opening the
// interface. The interface itself is src/ui/main.ts.
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { USAGE, createProject, initConfig, moveFolder, moveProjects, parseArgs, printConfig, printList, projectExistsIn, setConfig, tilde, version, type Io } from "./cli.ts";
import { SETTINGS, appConfig } from "./config.ts";
import { describe, heldBy } from "./lock.ts";
import { readFrom } from "./projects.ts";
import { osOf } from "./platform.ts";

const APP_ROOT = join(import.meta.dirname, "..");
const io: Io = { out: (l) => process.stdout.write(`${l}\n`), err: (l) => process.stderr.write(`${l}\n`) };

function fail(message: string, code = 2): never {
  io.err(`term-mpc: ${message}`);
  process.exit(code);
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

/** The audio settings reach the engine's worker and child processes through the environment. */
function exportAudio(): void {
  const c = appConfig();
  for (const key of ["sink", "latencyMs", "leadFrames", "input", "cacheDir"] as const) {
    const env = SETTINGS.find((d) => d.key === key)!.env;
    const s = c[key];
    if (s.source === "default" || s.value === null) delete process.env[env]; // unset, or a bad value that was reported
    else process.env[env] = String(s.value);
  }
}

/** The folder name to open, after creating it when asked to. */
async function projectToOpen(name: string, create: boolean): Promise<string> {
  if (process.env.TERM_MPC_STATE) fail("TERM_MPC_STATE names one project file; unset it to open a project by name");
  const dir = appConfig().projectsDir.value;
  const found = projectExistsIn(dir, name);
  if (create && found) fail(`a project named ${found} already exists (term-mpc "${found}" opens it)`, 1);
  if (found) {
    if (!readFrom(join(dir, found)).loaded) fail(`${tilde(join(dir, found, "project.json"))} cannot be read; nothing was opened or changed`, 1);
    const h = heldBy(join(dir, found));
    if (h) fail(`${found} is open in ${describe(h)}; close it there first`, 1);
    return found;
  }
  if (!create) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) fail(`no project named ${name} in ${tilde(dir)} (term-mpc --new "${name}" creates it)`, 1);
    if (!(await ask(`No project named ${name} in ${tilde(dir)}. Create it? [y/N] `))) fail("nothing created", 1);
  }
  try {
    return createProject(dir, APP_ROOT, name);
  } catch (err) {
    fail((err as Error).message, 1);
  }
}

async function entry(): Promise<void> {
  const smoke = process.env.TERM_MPC_SMOKE === "1";
  const cmd = smoke ? ({ kind: "run" } as const) : parseArgs(process.argv.slice(2));
  switch (cmd.kind) {
    case "error":
      fail(cmd.message);
    case "help":
      io.out(USAGE);
      return;
    case "version":
      io.out(`term-mpc ${version(APP_ROOT)}`);
      return;
    case "list": {
      const c = appConfig();
      for (const p of c.problems) io.err(p);
      process.exitCode = printList(c, io);
      return;
    }
    case "config": {
      const c = appConfig();
      if (cmd.action === "show") process.exitCode = printConfig(c, io);
      else if (cmd.action === "init") process.exitCode = initConfig(c, osOf(), io);
      else if (cmd.action === "set") process.exitCode = setConfig(c, cmd.name, cmd.words, process.cwd(), io);
      else if (cmd.action === "unset") process.exitCode = setConfig(c, cmd.name, null, process.cwd(), io);
      else if (cmd.action === "move") process.exitCode = moveFolder(c, cmd.to, process.cwd(), io);
      else process.exitCode = moveProjects(c, APP_ROOT, io);
      return;
    }
    case "run": {
      const open = cmd.open ? await projectToOpen(cmd.open, cmd.create === true) : undefined;
      if (!smoke) exportAudio();
      const { main } = await import("./ui/main.ts");
      await main(open);
    }
  }
}

void entry();
