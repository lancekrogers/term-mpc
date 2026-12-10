// The current project: where it is saved, auto-save, and switching to another
// project, a demo, a kit or a new one.
import { mkdtempSync } from "node:fs";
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
import { PROJECT_ROOT, RECORD_DIR, SMOKE, link, setRecordDir } from "./ctx.ts";
import { type State } from "./state.ts";
import { stopTransport } from "./transport.ts";

const env: Record<string, string | undefined> = { ...process.env };
// A headless run never writes into the real projects folder or reads the user's samples.
if (SMOKE && !env.TERM_MPC_PROJECTS_DIR) env.TERM_MPC_PROJECTS_DIR = mkdtempSync(join(tmpdir(), "term-mpc-projects-"));
if (SMOKE && !env.TERM_MPC_SAMPLES_DIR) env.TERM_MPC_SAMPLES_DIR = mkdtempSync(join(tmpdir(), "term-mpc-samples-"));

export const LAYOUT = layoutFor(PROJECT_ROOT, env);
export const USER_SAMPLES_DIR = userSamplesDir(env, homedir());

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

export function overrideFile(): string | null {
  return LAYOUT.override;
}

function setCurrent(name: string): void {
  current = name;
  if (!LAYOUT.override) setRecordDir(join(projectDir(LAYOUT, name), "samples"));
}

/** The current project from disk: at startup, the one `openStartup` picks; later, the current one again. */
export function readCurrent(): LoadedProject {
  if (!started) {
    started = true;
    const s = openStartup(LAYOUT);
    if (s.name) setCurrent(s.name);
    return s;
  }
  if (LAYOUT.override) return readProject(LAYOUT.override);
  return { ...readFrom(projectDir(LAYOUT, current)), extra: readSettings(LAYOUT.projectsDir).app };
}

function appSettings(state: State): Record<string, unknown> {
  return { introSeen: state.introSeen, inputIndex: state.inputIndex, inputName: state.inputName, guideOff: state.guide.off };
}

/** Writes the current project where it lives (auto-save, ctrl+s, quit). */
export function saveCurrent(state: State): void {
  if (LAYOUT.override) saveProject(LAYOUT.override, state.project, appSettings(state));
  else {
    writeTo(projectDir(LAYOUT, current), state.project, LAYOUT);
    writeSettings(LAYOUT.projectsDir, { last: current, app: appSettings(state) });
  }
  saver?.markSaved();
}

/** Background saving of the current project; never started in a headless run. */
export function startAutoSave(state: State, onError: (message: string) => void): void {
  if (SMOKE || saver) return;
  saver = new AutoSaver(
    () => JSON.stringify(state.project),
    () => saveCurrent(state),
    { onError: (err) => onError(`auto-save failed: ${(err as Error).message}`) },
  );
  saver.start();
}

function flush(state: State): void {
  if (SMOKE) return;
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

export function projectExists(name: string): boolean {
  return userProjects().includes(safeName(name));
}

/**
 * Save Project: writes the project under `name` with copies of every sample
 * it uses from outside the shipped content, and makes it the current project.
 * Returns the folder written.
 */
export function saveAs(state: State, name: string): string {
  const folder = safeName(name);
  if (!folder) throw new Error("the name has no usable characters");
  const dir = projectDir(LAYOUT, folder);
  const named = { ...state.project, name: name.trim().slice(0, 64) || folder };
  state.project = writeTo(dir, named, LAYOUT, { copySamples: true });
  remember(folder);
  saver?.markSaved();
  return dir;
}

export function loadUser(state: State, name: string): boolean {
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
    sealed: [...LAYOUT.shipped, USER_SAMPLES_DIR],
  };
}

/** After RESET DATA: `project` becomes the unsaved working project, without writing the old one back. */
export function restartWith(state: State, project: Project): void {
  apply(state, project);
  setCurrent(WORKING);
}
