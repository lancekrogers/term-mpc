// The command line: what to open, and the commands that print and exit
// without starting the interface (--list, config, --help, --version).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SETTINGS, holdsProjects, template, type Config, type Key } from "./config.ts";
import { newProject } from "./model.ts";
import { copyProjects, recentFirst, summarize } from "./projectops.ts";
import { PROJECT_FILE, layoutFor, listProjects, safeName, writeTo } from "./projects.ts";
import type { Os } from "./platform.ts";

export type Command =
  | { kind: "run"; open?: string; create?: boolean }
  | { kind: "list" }
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "config"; action: "show" | "init" | "move-projects" }
  | { kind: "error"; message: string };

export const USAGE = `usage: term-mpc [<project> | --new <name> | --list | config [init|move-projects] | --help | --version]

  term-mpc                 open the last project
  term-mpc <name>          open that project (offers to create it)
  term-mpc --new <name>    create a new project and open it
  term-mpc --list          list projects, most recent first, with length
  term-mpc config          print the settings in effect and where each came from
  term-mpc config init     write a commented config file (never replaces one)
  term-mpc config move-projects
                           copy the projects in the app folder to the default folder
  term-mpc --help | --version`;

/** Arguments to a command; a mistake is a one-line error. */
export function parseArgs(argv: string[]): Command {
  const err = (message: string): Command => ({ kind: "error", message });
  if (argv.length === 0) return { kind: "run" };
  const [first, ...rest] = argv;
  if (first === "-h" || first === "--help") return rest.length ? err(`${first} takes nothing after it`) : { kind: "help" };
  if (first === "-V" || first === "--version") return rest.length ? err(`${first} takes nothing after it`) : { kind: "version" };
  if (first === "--list" || first === "-l") return rest.length ? err(`${first} takes nothing after it`) : { kind: "list" };
  if (first === "config") {
    if (rest.length === 0 || (rest.length === 1 && (rest[0] === "--show" || rest[0] === "show"))) return { kind: "config", action: "show" };
    if (rest.length === 1 && rest[0] === "init") return { kind: "config", action: "init" };
    if (rest.length === 1 && rest[0] === "move-projects") return { kind: "config", action: "move-projects" };
    return err(`unknown config command: ${rest.join(" ")} (config, config init, config move-projects)`);
  }
  if (first === "--new") {
    if (rest.length === 0) return err("--new needs a project name");
    if (rest.length > 1) return err(`--new takes one name (quote a name with spaces): ${rest.join(" ")}`);
    if (!safeName(rest[0])) return err(`"${rest[0]}" has no letters or digits to name a project`);
    return { kind: "run", open: rest[0], create: true };
  }
  if (first.startsWith("-")) return err(`unknown option ${first} (term-mpc --help)`);
  if (rest.length) return err(`one project name at a time (quote a name with spaces): ${argv.join(" ")}`);
  if (!safeName(first)) return err(`"${first}" has no letters or digits to name a project`);
  return { kind: "run", open: first };
}

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

const HOME = homedir();
/** A path for people: ~/… inside the home folder. */
export function tilde(path: string, home = HOME): string {
  return path === home ? "~" : path.startsWith(home + "/") ? `~/${path.slice(home.length + 1)}` : path;
}

export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function clock(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function printList(c: Config, io: Io, now = Date.now()): number {
  const dir = c.projectsDir.value;
  const names = recentFirst(dir);
  io.out(`projects in ${tilde(dir)}${c.legacy ? " (the app folder)" : ""}`);
  if (names.length === 0) {
    io.out("  (none yet: term-mpc --new <name> starts one)");
    return 0;
  }
  const rows = names.map((n) => summarize(dir, n));
  const width = Math.max(...rows.map((r) => r.name.length), 4);
  for (const r of rows) {
    const when = new Date(r.mtimeMs);
    const stamp = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")} ${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
    const length = r.seconds > 0 ? `${clock(r.seconds).padStart(6)}  ${r.what}` : `     -  ${r.what}`;
    io.out(`  ${r.name.padEnd(width)}  ${stamp}  ${ago(r.mtimeMs, now).padEnd(9)} ${length}`);
  }
  return 0;
}

const shown = (v: unknown): string => {
  if (v === null) return "";
  if (Array.isArray(v)) return v.map((p) => tilde(String(p))).join(", ");
  return typeof v === "string" ? tilde(v) : String(v);
};

function explain(key: Key, c: Config): string {
  const v = c[key];
  if (key === "exportDir" && v.value === null) return "(where the takes go)";
  if (key === "input" && v.value === null) return "(none: choose one in SAMPLE RECORD)";
  return shown(v.value);
}

export function printConfig(c: Config, io: Io): number {
  io.out(`config file  ${tilde(c.file)}${c.fileFound ? "" : "  (none: term-mpc config init writes one)"}`);
  io.out(`data folder  ${tilde(c.dataDir)}`);
  io.out("");
  const rows = SETTINGS.map((d) => {
    const s = c[d.key];
    const from = s.source === "env" ? `env ${d.env}` : s.source;
    return [d.name, explain(d.key, c), from];
  });
  const w0 = Math.max(...rows.map((r) => r[0].length));
  const w1 = Math.min(60, Math.max(...rows.map((r) => r[1].length)));
  for (const [name, value, from] of rows) io.out(`${name.padEnd(w0)}  ${value.padEnd(w1)}  ${from}`);
  io.out("");
  io.out("A project's takes go into its own samples/ folder; recordingsDir is for runs without one (TERM_MPC_STATE).");
  if (c.legacy) {
    io.out("");
    io.out(`note: using the projects in the app folder (${tilde(c.legacy)}) because ${tilde(c.defaultProjectsDir)} has none.`);
    io.out(`      term-mpc config move-projects copies them there; nothing is moved or deleted.`);
  }
  for (const p of c.problems) io.err(p);
  return 0;
}

export function initConfig(c: Config, os: Os, io: Io): number {
  if (existsSync(c.file)) {
    io.err(`config file already exists: ${tilde(c.file)} (left as it is)`);
    return 1;
  }
  mkdirSync(join(c.file, ".."), { recursive: true });
  writeFileSync(c.file, template(os), { flag: "wx" });
  io.out(`wrote ${tilde(c.file)}`);
  return 0;
}

/** Copies the app folder's projects to the default folder. Never deletes or replaces. */
export function moveProjects(c: Config, appRoot: string, io: Io): number {
  const from = join(appRoot, "projects");
  const to = c.defaultProjectsDir;
  if (c.projectsDir.source === "env" || c.projectsDir.source === "file") {
    io.err(`the projects folder is set (${c.projectsDir.source === "env" ? "TERM_MPC_PROJECTS_DIR" : "config file"}): ${tilde(c.projectsDir.value)}; nothing to move`);
    return 1;
  }
  if (!holdsProjects(from)) {
    io.out(`no projects in the app folder (${tilde(from)}); nothing to move`);
    return 0;
  }
  const r = copyProjects(from, to);
  if (r.clashes.length) {
    io.err(`not copied: ${tilde(to)} already has ${r.clashes.join(", ")}. Rename or remove those first; nothing was changed.`);
    return 1;
  }
  io.out(`copied ${r.copied.length} project${r.copied.length === 1 ? "" : "s"} to ${tilde(to)}${r.settings ? " (with settings.json)" : ""}: ${r.copied.join(", ")}`);
  io.out(`the originals are still in ${tilde(from)}; remove them yourself once you are happy.`);
  return 0;
}

/** Creates an empty project folder named `name` (refusing a taken name). Returns the folder name. */
export function createProject(projectsDir: string, appRoot: string, name: string): string {
  const folder = safeName(name);
  if (!folder) throw new Error(`"${name}" has no letters or digits`);
  if (listProjects(projectsDir).some((p) => p.name.toLowerCase() === folder.toLowerCase()) || existsSync(join(projectsDir, folder))) {
    throw new Error(`a project named ${folder} already exists`);
  }
  writeTo(join(projectsDir, folder), newProject(name.trim().slice(0, 64)), layoutFor(appRoot, {}, projectsDir));
  return folder;
}

export function projectExistsIn(projectsDir: string, name: string): string | null {
  const folder = safeName(name);
  const hit = listProjects(projectsDir).find((p) => p.name === folder) ?? listProjects(projectsDir).find((p) => p.name.toLowerCase() === folder.toLowerCase());
  return hit && existsSync(join(projectsDir, hit.name, PROJECT_FILE)) ? hit.name : null;
}

export function version(appRoot: string): string {
  try {
    return (JSON.parse(readFileSync(join(appRoot, "package.json"), "utf8")) as { version?: string }).version ?? "unknown";
  } catch {
    return "unknown";
  }
}
