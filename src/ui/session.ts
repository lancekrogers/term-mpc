// The current project: where it is saved, auto-save, switching to another
// project, a demo, a kit or a new one, and renaming, copying or trashing one.
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { History, newProject, readProject, saveProject, type LoadedProject, type Project } from "../model.ts";
import {
  AutoSaver,
  UNTITLED,
  WORKING,
  isInside,
  kitInto,
  layoutFor,
  listContent,
  listProjects,
  openStartup,
  projectDir,
  readFrom,
  readSettings,
  safeName,
  userSamplesDir,
  writeSettings,
  writeTo,
  type ResetPaths,
} from "../projects.ts";
import { appConfig, writeSetting } from "../config.ts";
import { acquire, describe, heldBy, release, type Holder } from "../lock.ts";
import { copyProjectsFolder, duplicateProject, freeName, recentFirst, relocate, renameProject, trashProject } from "../projectops.ts";
import { PROJECT_ROOT, RECORD_DIR, SMOKE, link, setRecordDir, shownPath } from "./ctx.ts";
import { type State } from "./state.ts";
import { stopTransport } from "./transport.ts";

export const CONFIG = appConfig();
export const LAYOUT = layoutFor(PROJECT_ROOT, process.env, CONFIG.projectsDir.value);
let samples = CONFIG.sampleDirs.value.slice();
/** The first user sample folder. */
export const USER_SAMPLES_DIR = samples[0] ?? userSamplesDir(process.env, homedir());

/** The user sample folders the browser shows, in order. */
export function sampleDirs(): string[] {
  return samples;
}

export type ContentKind = "demos" | "kits";

let current = WORKING;
let started = false;
let saver: AutoSaver | null = null;

/** The folder the current project saves into (with an override file, the name it was last saved or loaded as). */
export function currentName(): string {
  return current;
}

/** The current project's folder as a person reads it. */
export function currentLabel(): string {
  return current === WORKING ? "unsaved" : current;
}

/** The current project as the header names it: its folder, or its name and "unsaved". */
export function projectBadge(state: State): string {
  if (LAYOUT.override || current === WORKING) return `${state.project.name}${LAYOUT.override ? "" : " (unsaved)"}`;
  return current;
}

export function overrideFile(): string | null {
  return LAYOUT.override;
}

/** Set when the current project is open in another term-mpc: nothing is written to it. */
let heldElsewhere: Holder | null = null;

/** Why the current project is not being saved, or null. */
export function readOnlyReason(): string | null {
  return heldElsewhere ? `open in ${describe(heldElsewhere)}: not saving here (Save As keeps a copy)` : null;
}

process.on("exit", () => {
  if (!LAYOUT.override) release(projectDir(LAYOUT, current));
});

function setCurrent(name: string): void {
  if (!LAYOUT.override) release(projectDir(LAYOUT, current));
  current = name;
  heldElsewhere = LAYOUT.override ? null : acquire(projectDir(LAYOUT, name));
  if (!LAYOUT.override) setRecordDir(join(projectDir(LAYOUT, name), "samples"));
}

/** Another running term-mpc that has the saved project `name` open, or null. */
export function projectHeld(name: string): Holder | null {
  return LAYOUT.override || name === current ? null : heldBy(projectDir(LAYOUT, name));
}

/** The current project from disk: at startup, the one `openStartup` picks; later, the current one again. */
let wanted: string | undefined;
/** The project named on the command line opens at startup. */
export function openAtStart(name: string): void {
  wanted = name;
}

export function readCurrent(): LoadedProject {
  if (!started) {
    started = true;
    const s = openStartup(LAYOUT, wanted);
    if (s.name) setCurrent(s.name);
    return s;
  }
  if (LAYOUT.override) return readProject(LAYOUT.override);
  return { ...readFrom(projectDir(LAYOUT, current)), extra: readSettings(LAYOUT.projectsDir).app };
}

function appSettings(state: State): Record<string, unknown> {
  return { introSeen: state.introSeen, inputIndex: state.inputIndex, inputName: state.inputName, guideOff: state.guide.off, lessonsDone: state.guide.done };
}

/** Writes the app settings now (a finished lesson), without the project when it has a folder. */
export function saveAppSettings(state: State): void {
  if (LAYOUT.override) return saveCurrent(state);
  writeSettings(LAYOUT.projectsDir, { ...readSettings(LAYOUT.projectsDir), app: appSettings(state) });
}

/** Writes the current project where it lives (auto-save, ctrl+s, quit). */
export function saveCurrent(state: State): void {
  if (heldElsewhere) return;
  if (LAYOUT.override) saveProject(LAYOUT.override, state.project, appSettings(state));
  else {
    writeTo(projectDir(LAYOUT, current), state.project, LAYOUT);
    writeSettings(LAYOUT.projectsDir, { last: current, app: appSettings(state) });
  }
  saver?.markSaved();
}

/** Background saving of the current project; never started in a headless run. */
export function startAutoSave(state: State, onError: (message: string) => void): void {
  if (SMOKE || saver || !CONFIG.autoSave.value) return;
  saver = new AutoSaver(
    () => JSON.stringify(state.project),
    () => saveCurrent(state),
    { intervalMs: CONFIG.autoSaveSeconds.value * 1000, onError: (err) => onError(`auto-save failed: ${(err as Error).message}`) },
  );
  saver.start();
}

function flush(state: State): void {
  try {
    saveCurrent(state);
  } catch {
    /* the project being left keeps its last auto-save */
  }
}

/** Swaps in another project: transport stopped, engine reloaded, undo history cleared. */
function apply(state: State, project: Project): void {
  if (state.playing || state.seqRecord) stopTransport(state);
  state.project = project;
  link.reset();
  state.history = new History();
  state.copy = null;
  state.take = null;
  state.guide.exported = null;
  state.cursor = 0;
  state.bank = 0;
  state.curSeq = 0;
  // The engine plays and records the sequence it last picked: SEQ 1 now, as the screen says.
  link.selectSequence(0);
  state.seqSel = 0;
  state.songCursor = 0;
  saver?.markSaved();
}

function remember(name: string): void {
  setCurrent(name);
  if (LAYOUT.override) return;
  const settings = readSettings(LAYOUT.projectsDir);
  writeSettings(LAYOUT.projectsDir, { ...settings, last: name });
}

export function userProjects(): string[] {
  return listProjects(LAYOUT.projectsDir).map((p) => p.name);
}

export function contentList(kind: ContentKind): string[] {
  return listContent(LAYOUT, kind);
}

/** The saved project a typed name lands on (any case), or null. */
export function projectExists(name: string): string | null {
  const folder = safeName(name).toLowerCase();
  return userProjects().find((p) => p.toLowerCase() === folder) ?? null;
}

/**
 * Save Project: writes the project under `name` with copies of every sample
 * it uses from outside the shipped content, and makes it the current project.
 * Returns the folder written.
 */
export function saveAs(state: State, name: string): string {
  const typed = safeName(name);
  if (!typed) throw new Error("that name has no letters or digits");
  const folder = projectExists(name) ?? freeName(LAYOUT.projectsDir, name);
  if (folder !== current) {
    const h = projectHeld(folder);
    if (h) throw new Error(`${folder} is open in ${describe(h)}`);
  }
  const dir = projectDir(LAYOUT, folder);
  const named = { ...state.project, name: name.trim().slice(0, 64) || folder };
  state.project = writeTo(dir, named, LAYOUT, { copySamples: true });
  remember(folder);
  saver?.markSaved();
  return dir;
}

export function loadUser(state: State, name: string): boolean {
  if (projectHeld(name)) return false;
  const loaded = readFrom(projectDir(LAYOUT, name));
  if (!loaded.loaded) return false;
  flush(state);
  apply(state, loaded.project);
  remember(name);
  return true;
}

/** A demo, or a kit with its sequences, as a new unsaved working project. */
export function loadContent(state: State, kind: ContentKind, name: string): boolean {
  const loaded = readFrom(join(LAYOUT.contentDir, kind, name));
  if (!loaded.loaded) return false;
  flush(state);
  apply(state, kitInto(state.project, loaded.project, true));
  remember(WORKING);
  return true;
}

/** Load Kit: only the kit's pads and samples, into the current project. Returns the new project or null. */
export function kitSamples(state: State, name: string): Project | null {
  const loaded = readFrom(join(LAYOUT.contentDir, "kits", name));
  if (!loaded.loaded) return null;
  return kitInto(state.project, loaded.project, false);
}

export function startNew(state: State): void {
  flush(state);
  apply(state, newProject(UNTITLED));
  remember(WORKING);
}

const TEMP = [tmpdir(), "/tmp", "/private/tmp"].map((d) => resolve(d));

/** What RESET DATA may delete: the paths this session writes to. A headless run only ever gets temp paths. */
export function resetPaths(): ResetPaths {
  const scratch = (p: string | null) => (!SMOKE || (p !== null && TEMP.some((t) => isInside(p, t))) ? p : null);
  return {
    state: scratch(LAYOUT.override ?? LAYOUT.legacyState),
    records: scratch(RECORD_DIR),
    projects: scratch(LAYOUT.projectsDir),
    roots: [homedir(), PROJECT_ROOT],
    sealed: [...LAYOUT.shipped, ...samples],
  };
}

/** After RESET DATA: `project` becomes the unsaved working project, without writing the old one back. */
export function restartWith(state: State, project: Project): void {
  apply(state, project);
  setCurrent(WORKING);
}

// ---- many projects ----

/** Saved projects, most recently changed first. */
export function recentProjects(): string[] {
  return recentFirst(LAYOUT.projectsDir);
}

/** Save As: a copy under a new name (a taken name is refused), which becomes the current project. */
export function saveCopyAs(state: State, name: string): string {
  freeName(LAYOUT.projectsDir, name);
  flush(state);
  return saveAs(state, name);
}

/** Renames a saved project. The open one keeps playing: its samples are repointed into the new folder. */
export function renameSaved(state: State, from: string, to: string): string {
  const open = from === current;
  if (open) flush(state);
  const folder = renameProject(LAYOUT.projectsDir, from, to);
  if (open) {
    const moved = relocate(state.project, projectDir(LAYOUT, from), projectDir(LAYOUT, folder));
    state.project = { ...moved, name: to.trim().slice(0, 64) || folder };
    // Undo steps hold the old folder's paths.
    state.history = new History();
    remember(folder);
    flush(state);
  }
  return folder;
}

export function duplicateSaved(state: State, from: string, to: string): string {
  if (from === current) flush(state);
  return duplicateProject(LAYOUT.projectsDir, from, to);
}

/**
 * Moves a saved project into the trash folder. The open project is left
 * first (for the most recent other project, else the unsaved work, else a new
 * one) so nothing writes it back. Returns where it went.
 */
export function trashSaved(state: State, name: string): string {
  const h = projectHeld(name);
  if (h) throw new Error(`${name} is open in ${describe(h)}`);
  if (name === current) {
    // What was changed since the last save goes into the trash with it.
    flush(state);
    const other = recentProjects().find((n) => n !== name);
    const next = other ? readFrom(projectDir(LAYOUT, other)) : readFrom(projectDir(LAYOUT, WORKING));
    apply(state, next.loaded ? next.project : newProject(UNTITLED));
    remember(next.loaded && other ? other : WORKING);
  }
  return trashProject(LAYOUT.projectsDir, name);
}

/** A typed folder: ~ is the home folder, a relative path is taken from it. */
export function typedFolder(text: string): string {
  const v = text.trim();
  if (v === "~") return homedir();
  if (v.startsWith("~/")) return join(homedir(), v.slice(2));
  return resolve(homedir(), v);
}

/**
 * A new projects folder: every project (with the unsaved work, the trash and
 * settings.json) is copied there and checked, then the config file names it
 * and this run switches to it. The old folder is left as it was. Returns the
 * status line.
 */
export function setProjectsFolder(state: State, dir: string): string {
  if (CONFIG.projectsDir.source === "env") return "TERM_MPC_PROJECTS_DIR sets the projects folder: change or unset it instead";
  const from = LAYOUT.projectsDir;
  flush(state);
  const r = copyProjectsFolder(from, dir);
  if (r.clashes.length) return `not moved: ${r.clashes.join(", ")} already in ${shownPath(dir)}; nothing was copied`;
  writeSetting(CONFIG.file, "projectsDir", dir);
  release(projectDir(LAYOUT, current));
  LAYOUT.projectsDir = dir;
  CONFIG.projectsDir = { value: dir, source: "file" };
  setCurrent(current);
  return `projects copied to ${shownPath(dir)} and in use; the originals stay in ${shownPath(from)}`;
}

/** Writes the sample folders to the config file; the browser uses them at once unless TERM_MPC_SAMPLES_DIR is set. */
export function setSampleFolders(dirs: string[]): string {
  writeSetting(CONFIG.file, "sampleDirs", dirs);
  if (CONFIG.sampleDirs.source === "env") return "saved to the config file, but TERM_MPC_SAMPLES_DIR still wins";
  samples = dirs.slice();
  CONFIG.sampleDirs = { value: samples, source: "file" };
  return "sample folders saved";
}
