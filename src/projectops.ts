// Whole-project operations on the projects folder: rename, duplicate, move to
// the trash, and copying another folder's projects in. Nothing here deletes:
// the trash is a rename into `<projects>/.trash/`, and a name that is taken
// is refused rather than replaced.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { SR } from "./engine/dsp.ts";
import { sequenceFrames } from "./engine/timing.ts";
import { readProject, type Project } from "./model.ts";
import { PROJECT_FILE, WORKING, listProjects, safeName } from "./projects.ts";

export const TRASH = ".trash";

/** The folder name for a typed name, or an error naming why it cannot be used. */
export function freeName(projectsDir: string, name: string, except?: string): string {
  const folder = safeName(name);
  if (!folder) throw new Error("that name has no letters or digits");
  const taken = listProjects(projectsDir).find((p) => p.name.toLowerCase() === folder.toLowerCase());
  if (taken && taken.name !== except) throw new Error(`a project named ${taken.name} already exists`);
  if (!taken && existsSync(join(projectsDir, folder))) throw new Error(`${folder} already exists in the projects folder`);
  return folder;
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

/** Renames a project folder (and the name inside it). Returns the new folder name. */
export function renameProject(projectsDir: string, from: string, to: string): string {
  const dir = mustExist(projectsDir, from);
  const folder = freeName(projectsDir, to, from);
  if (folder !== from) {
    // A change of case only goes through a temporary name on case-insensitive disks.
    const step = join(projectsDir, `.${folder}.renaming-${process.pid}`);
    renameSync(dir, step);
    renameSync(step, join(projectsDir, folder));
  }
  setName(join(projectsDir, folder), to.trim().slice(0, 64) || folder);
  return folder;
}

/** Copies a project under a new name; the original is untouched. Returns the new folder name. */
export function duplicateProject(projectsDir: string, from: string, to: string): string {
  const dir = mustExist(projectsDir, from);
  const folder = freeName(projectsDir, to);
  const step = join(projectsDir, `.${folder}.copying-${process.pid}`);
  cpSync(dir, step, { recursive: true, errorOnExist: true, force: false });
  setName(step, to.trim().slice(0, 64) || folder);
  renameSync(step, join(projectsDir, folder));
  return folder;
}

/** Moves a project into `<projects>/.trash/` (a numbered name when one is there already). Returns where it went. */
export function trashProject(projectsDir: string, name: string): string {
  const dir = mustExist(projectsDir, name);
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

export interface CopyResult {
  copied: string[];
  /** Names already in the target: nothing was copied. */
  clashes: string[];
  /** settings.json came along (the target had none). */
  settings: boolean;
}

/**
 * Copies every project in `from` (and the unsaved work) into `to`. Refuses
 * the whole copy when any name is already taken there; `from` is never
 * changed.
 */
export function copyProjects(from: string, to: string): CopyResult {
  const names = listProjects(from).map((p) => p.name);
  if (existsSync(join(from, WORKING, PROJECT_FILE))) names.push(WORKING);
  const clashes = names.filter((n) => existsSync(join(to, n)));
  if (clashes.length) return { copied: [], clashes, settings: false };
  mkdirSync(to, { recursive: true });
  for (const name of names) {
    const step = join(to, `.${name}.copying-${process.pid}`);
    cpSync(join(from, name), step, { recursive: true, errorOnExist: true, force: false });
    renameSync(step, join(to, name));
  }
  const settings = existsSync(join(from, "settings.json")) && !existsSync(join(to, "settings.json"));
  if (settings) cpSync(join(from, "settings.json"), join(to, "settings.json"), { errorOnExist: true, force: false });
  return { copied: names, clashes: [], settings };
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
