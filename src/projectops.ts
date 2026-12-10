// Whole-project operations on the projects folder: rename, duplicate, move to
// the trash, and copying a projects folder somewhere else. Nothing here
// deletes a project: the trash is a rename into `<projects>/.trash/`, a name
// that is taken is refused rather than replaced, and a copy is checked file by
// file before anything points at it.
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, isAbsolute, resolve } from "node:path";
import { SR } from "./engine/dsp.ts";
import { sequenceFrames } from "./engine/timing.ts";
import { LOCK_FILE, describe, heldBy, notLock } from "./lock.ts";
import { readProject, type Project } from "./model.ts";
import { PROJECT_FILE, WORKING, isInside, listProjects, safeName } from "./projects.ts";

export const TRASH = ".trash";

/** The folder name for a typed name, or an error naming why it cannot be used. */
export function freeName(projectsDir: string, name: string, except?: string): string {
  const folder = safeName(name);
  if (!folder) throw new Error("that name has no letters or digits");
  const taken = listProjects(projectsDir).find((p) => p.name.toLowerCase() === folder.toLowerCase());
  if (taken && taken.name !== except) throw new Error(`a project named ${taken.name} already exists`);
  if (!taken) {
    const other = entries(projectsDir).find((n) => n.toLowerCase() === folder.toLowerCase());
    if (other) throw new Error(`${other} already exists in the projects folder`);
  }
  return folder;
}

function entries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function setName(dir: string, name: string): void {
  const file = join(dir, PROJECT_FILE);
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  raw.name = name;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(raw, null, 2));
  renameSync(tmp, file);
}

function mustExist(projectsDir: string, name: string): string {
  const dir = join(projectsDir, name);
  if (!existsSync(join(dir, PROJECT_FILE))) throw new Error(`no project named ${name}`);
  return dir;
}

function notHeld(dir: string, name: string): void {
  const h = heldBy(dir);
  if (h) throw new Error(`${name} is open in ${describe(h)}`);
}

/** Renames a project folder (and the name inside it). Returns the new folder name. */
export function renameProject(projectsDir: string, from: string, to: string): string {
  const dir = mustExist(projectsDir, from);
  notHeld(dir, from);
  const folder = freeName(projectsDir, to, from);
  if (folder !== from) {
    if (folder.toLowerCase() === from.toLowerCase()) {
      // A change of case only goes through a temporary name on case-insensitive disks.
      const step = join(projectsDir, `.${folder}.renaming-${process.pid}`);
      renameSync(dir, step);
      renameSync(step, join(projectsDir, folder));
    } else renameSync(dir, join(projectsDir, folder));
  }
  setName(join(projectsDir, folder), to.trim().slice(0, 64) || folder);
  return folder;
}

/** Copies a project under a new name; the original is untouched. Returns the new folder name. */
export function duplicateProject(projectsDir: string, from: string, to: string): string {
  const dir = mustExist(projectsDir, from);
  const folder = freeName(projectsDir, to);
  const step = join(projectsDir, `.${folder}.copying-${process.pid}`);
  try {
    cpSync(dir, step, { recursive: true, errorOnExist: true, force: false, filter: notLock });
    setName(step, to.trim().slice(0, 64) || folder);
    renameSync(step, join(projectsDir, folder));
  } catch (err) {
    rmSync(step, { recursive: true, force: true });
    throw err;
  }
  return folder;
}

/** Moves a project into `<projects>/.trash/` (a numbered name when one is there already). Returns where it went. */
export function trashProject(projectsDir: string, name: string): string {
  const dir = mustExist(projectsDir, name);
  notHeld(dir, name);
  const trash = join(projectsDir, TRASH);
  mkdirSync(trash, { recursive: true });
  let dest = join(trash, name);
  for (let n = 2; existsSync(dest); n++) dest = join(trash, `${name} (${n})`);
  renameSync(dir, dest);
  return dest;
}

/** Library paths inside `from` point into `to` instead (a renamed folder of the open project). */
export function relocate(project: Project, from: string, to: string): Project {
  const library = project.library.map((e) => {
    const rel = relative(from, e.path);
    return isAbsolute(e.path) && rel && !rel.startsWith("..") && !isAbsolute(rel) ? { ...e, path: join(to, rel) } : e;
  });
  return { ...project, library };
}

/** The folder where a copy is put together before anything is moved into place. */
export const STAGING = ".term-mpc-copying";

/** Every file under `dir` (links as links) with its size, by path relative to it. */
function tree(dir: string, out = new Map<string, number>(), base = dir): Map<string, number> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === LOCK_FILE) continue;
    const st = lstatSync(path);
    if (st.isDirectory()) {
      out.set(relative(base, path) + "/", 0);
      tree(path, out, base);
    } else out.set(relative(base, path), st.size);
  }
  return out;
}

/** Throws unless every file of `from` is in `to` with the same bytes. */
function verifyCopy(from: string, to: string): void {
  const a = tree(from);
  const b = tree(to);
  for (const [rel, size] of a) {
    if (!b.has(rel)) throw new Error(`the copy is missing ${rel}`);
    if (b.get(rel) !== size) throw new Error(`the copy of ${rel} has a different size`);
    if (!rel.endsWith("/") && !lstatSync(join(from, rel)).isSymbolicLink() && !readFileSync(join(from, rel)).equals(readFileSync(join(to, rel)))) throw new Error(`the copy of ${rel} differs`);
  }
}

export interface CopyResult {
  copied: string[];
  /** Names already in the target: nothing was copied. */
  clashes: string[];
}

/**
 * Copies entries of `from` into `to`: each item is a name, or [name, where it
 * goes in `to`]. Refuses the whole copy when any destination is already taken.
 * The copy is put together in `to/STAGING`, checked byte for byte against
 * `from`, and only then moved into place, so a failure or an interruption
 * leaves `to` without any of it (a leftover STAGING folder from an interrupted
 * run is replaced on the next one). `from` is never changed.
 */
export function copyEntries(from: string, to: string, items: (string | [string, string])[]): CopyResult {
  const pairs = items.map((i): [string, string] => (typeof i === "string" ? [i, i] : i));
  const taken = (dest: string) => {
    const [head, ...rest] = dest.split("/");
    const hit = entries(to).find((n) => n.toLowerCase() === head.toLowerCase());
    return !!hit && (rest.length === 0 || existsSync(join(to, hit, ...rest)));
  };
  const clashes = pairs.filter(([, dest]) => taken(dest)).map(([, dest]) => dest);
  if (clashes.length) return { copied: [], clashes };
  const staging = join(to, STAGING);
  mkdirSync(to, { recursive: true });
  rmSync(staging, { recursive: true, force: true });
  const placed: [string, string][] = [];
  try {
    mkdirSync(staging);
    pairs.forEach(([src], i) => cpSync(join(from, src), join(staging, String(i)), { recursive: true, errorOnExist: true, force: false, filter: notLock, verbatimSymlinks: true }));
    pairs.forEach(([src], i) => {
      if (lstatSync(join(from, src)).isDirectory()) verifyCopy(join(from, src), join(staging, String(i)));
      else if (!readFileSync(join(from, src)).equals(readFileSync(join(staging, String(i))))) throw new Error(`the copy of ${src} differs`);
    });
    pairs.forEach(([, dest], i) => {
      mkdirSync(dirname(join(to, dest)), { recursive: true });
      renameSync(join(staging, String(i)), join(to, dest));
      placed.push([String(i), dest]);
    });
  } catch (err) {
    for (const [i, dest] of placed) renameSync(join(to, dest), join(staging, i));
    rmSync(staging, { recursive: true, force: true });
    throw err;
  }
  rmSync(staging, { recursive: true, force: true });
  return { copied: pairs.map(([src]) => src), clashes: [] };
}

/** What a projects folder holds that a move takes along: projects, the unsaved work, the trash, settings.json. */
export function folderEntries(dir: string): string[] {
  return entries(dir).filter((n) => {
    if (n === STAGING || n.endsWith(".tmp") || /\.(renaming|copying)-\d+$/.test(n)) return false;
    if (n === "settings.json" || n === TRASH) return true;
    return existsSync(join(dir, n, PROJECT_FILE));
  });
}

/** The real path of `p`, or of its nearest existing parent with the rest added. */
function real(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    const up = dirname(abs);
    return up === abs ? abs : join(real(up), basename(abs));
  }
}

/** Why `to` cannot take the projects in `from`, or null. */
export function moveProblem(from: string, to: string): string | null {
  const a = real(from);
  const b = real(to);
  if (a === b) return "that is the projects folder already";
  if (isInside(b, a)) return "the new folder is inside the projects folder";
  if (isInside(a, b)) return "the projects folder is inside the new folder";
  if (existsSync(b) && !statSync(b).isDirectory()) return `${to} is not a folder`;
  for (const name of folderEntries(a)) {
    const h = existsSync(join(a, name, PROJECT_FILE)) ? heldBy(join(a, name)) : null;
    if (h) return `${name} is open in ${describe(h)}; close it first`;
  }
  return null;
}

/**
 * Copies a whole projects folder into `to` (see copyEntries). A settings.json
 * already there is kept; a trash already there gets this one's as a folder
 * inside it. The caller switches the setting only after this returns; `from`
 * is left as it was.
 */
export function copyProjectsFolder(from: string, to: string, now = new Date()): CopyResult {
  const problem = moveProblem(from, to);
  if (problem) throw new Error(problem);
  const items: (string | [string, string])[] = [];
  for (const name of folderEntries(from)) {
    if (name === "settings.json" && existsSync(join(to, name))) continue;
    if (name === TRASH && existsSync(join(to, TRASH))) {
      const stamp = now.toISOString().slice(0, 16).replace("T", " ").replace(":", "-");
      items.push([TRASH, `${TRASH}/from ${basename(from)} ${stamp}`]);
    } else items.push(name);
  }
  return copyEntries(from, to, items);
}

/** The app folder's projects (and the unsaved work and settings.json) into `to`. */
export function copyProjects(from: string, to: string): CopyResult & { settings: boolean } {
  const names = listProjects(from).map((p) => p.name);
  // Unsaved work already in the target is kept; this one's stays where it is.
  if (existsSync(join(from, WORKING, PROJECT_FILE)) && !existsSync(join(to, WORKING))) names.push(WORKING);
  const settings = existsSync(join(from, "settings.json")) && !existsSync(join(to, "settings.json"));
  const r = copyEntries(from, to, settings ? [...names, "settings.json"] : names);
  return { ...r, copied: r.copied.filter((n) => n !== "settings.json"), settings: settings && r.clashes.length === 0 };
}

export interface Summary {
  name: string;
  mtimeMs: number;
  /** Seconds of the song, or of the first sequence with notes when the song is empty; 0 when empty. */
  seconds: number;
  what: string;
}

/** A saved project's name, modified time and length, for `--list`. */
export function summarize(projectsDir: string, name: string): Summary {
  const file = join(projectsDir, name, PROJECT_FILE);
  const mtimeMs = statSync(file).mtimeMs;
  const loaded = readProject(file);
  const p = loaded.project;
  if (!loaded.loaded) return { name, mtimeMs, seconds: 0, what: "unreadable" };
  if (p.song.length > 0) {
    const seconds = p.song.reduce((n, s) => n + sequenceFrames(p, s), 0) / SR;
    return { name, mtimeMs, seconds, what: `song, ${p.song.length} part${p.song.length === 1 ? "" : "s"}` };
  }
  const seq = p.sequences.findIndex((s) => s.events.length > 0);
  if (seq < 0) return { name, mtimeMs, seconds: 0, what: "empty" };
  return { name, mtimeMs, seconds: sequenceFrames(p, seq) / SR, what: `SEQ ${seq + 1}` };
}

/** Projects, most recently changed first. */
export function recentFirst(projectsDir: string): string[] {
  return listProjects(projectsDir)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map((p) => p.name);
}

export function trashCount(projectsDir: string): number {
  try {
    return readdirSync(join(projectsDir, TRASH)).length;
  } catch {
    return 0;
  }
}
