// Projects on disk: `<projects dir>/<name>/project.json` with the project's
// own samples in `<name>/samples/`. Library paths inside a project folder are
// written relative to it ("./samples/kick.wav") and read back as absolute
// paths; paths into the shipped `samples/` and `content/` trees stay relative
// to the app root, where every other relative path resolves too.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { libraryId, newProject, readProject, saveProject, type LoadedProject, type Project } from "./model.ts";

export const UNTITLED = "Untitled";
/**
 * The folder of the unsaved working project (New Project, a demo, a kit). A
 * typed name can never be it (names lose leading dots), so loading a demo
 * never replaces a saved or imported project.
 */
export const WORKING = ".working";
/** The folder an unnamed state.json is imported into. */
export const IMPORTED = "Imported";
export const PROJECT_FILE = "project.json";
const SETTINGS_FILE = "settings.json";
const LOCAL = "./";

type Raw = Record<string, unknown>;

export interface Layout {
  /** The app root: relative library paths resolve here. */
  root: string;
  projectsDir: string;
  /** Read-only demos and kits: `<contentDir>/demos/<name>`, `<contentDir>/kits/<name>`. */
  contentDir: string;
  /** The old single-file project, imported once when there are no projects. */
  legacyState: string;
  /** TERM_MPC_STATE: one file holds the current project (no import, no last-opened pointer). */
  override: string | null;
  /** Shipped trees: files there are referenced in place and never copied. */
  shipped: string[];
}

/** `projectsDir` is the folder the settings chose (src/config.ts); without it, TERM_MPC_PROJECTS_DIR or the app folder's projects/. */
export function layoutFor(root: string, env: Record<string, string | undefined> = process.env, projectsDir?: string): Layout {
  return {
    root,
    projectsDir: projectsDir || env.TERM_MPC_PROJECTS_DIR || join(root, "projects"),
    contentDir: join(root, "content"),
    legacyState: join(root, "state.json"),
    override: env.TERM_MPC_STATE || null,
    shipped: [join(root, "samples"), join(root, "content")],
  };
}

/** The user's own sample folder without the settings: TERM_MPC_SAMPLES_DIR, else ~/Music/term-mpc. */
export function userSamplesDir(env: Record<string, string | undefined>, home: string): string {
  return env.TERM_MPC_SAMPLES_DIR || join(home, "Music", "term-mpc");
}

/** A project name usable as a folder name (letters of any script kept), or "" when it holds no letter or digit. */
export function safeName(name: string): string {
  const s = name
    .normalize("NFC")
    .trim()
    .replace(/[^\p{L}\p{N} _.-]+/gu, "-")
    .replace(/^[.\s]+/, "");
  const out = Array.from(s).slice(0, 48).join("").trim();
  return /[\p{L}\p{N}]/u.test(out) ? out : "";
}

export function isInside(path: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

export interface ProjectEntry {
  name: string;
  mtimeMs: number;
}

/** Folders in `dir` that hold a project.json, by name. */
export function listProjects(dir: string): ProjectEntry[] {
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name);
  } catch {
    return [];
  }
  const out: ProjectEntry[] = [];
  for (const name of names) {
    try {
      out.push({ name, mtimeMs: statSync(join(dir, name, PROJECT_FILE)).mtimeMs });
    } catch {
      /* not a project */
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
}

export function listContent(layout: Layout, kind: "demos" | "kits"): string[] {
  return listProjects(join(layout.contentDir, kind)).map((p) => p.name);
}

export function projectDir(layout: Layout, name: string): string {
  return join(layout.projectsDir, name);
}

/** Reads `<dir>/project.json`; library paths local to the folder come back absolute. */
export function readFrom(dir: string): LoadedProject {
  const loaded = readProject(join(dir, PROJECT_FILE));
  if (!loaded.loaded) return loaded;
  const library = loaded.project.library.map((e) => (e.path.startsWith(LOCAL) ? { ...e, path: join(dir, e.path.slice(LOCAL.length)) } : e));
  return { ...loaded, project: { ...loaded.project, library } };
}

/** The library as written into `dir`: files inside it relative to it, everything else unchanged. */
function diskLibrary(project: Project, dir: string, root: string): Project["library"] {
  return project.library.map((e) => {
    const abs = resolve(root, e.path);
    return isInside(abs, dir) ? { ...e, path: LOCAL + relative(dir, abs) } : e;
  });
}

function freePath(dir: string, file: string, taken: Set<string>): string {
  const ext = extname(file);
  const base = basename(file, ext) || "sample";
  let path = join(dir, `${base}${ext}`);
  for (let n = 2; existsSync(path) || taken.has(path); n++) path = join(dir, `${base}-${n}${ext}`);
  taken.add(path);
  return path;
}

export interface WriteOptions {
  /** Copy every referenced file from outside the folder and the shipped trees into `<dir>/samples/`. */
  copySamples?: boolean;
}

/**
 * Writes `project` into `dir` (atomically). Returns the project as it now is
 * in memory: with `copySamples`, copied files are pointed at their new place.
 */
export function writeTo(dir: string, project: Project, layout: Layout, opts: WriteOptions = {}): Project {
  mkdirSync(dir, { recursive: true });
  let library = project.library;
  if (opts.copySamples) {
    const samples = join(dir, "samples");
    const taken = new Set<string>();
    const copied = new Map<string, string>();
    library = library.map((e) => {
      const abs = resolve(layout.root, e.path);
      if (isInside(abs, dir) || layout.shipped.some((s) => isInside(abs, s)) || !existsSync(abs)) return e;
      let dest = copied.get(abs);
      if (!dest) {
        mkdirSync(samples, { recursive: true });
        dest = freePath(samples, basename(abs), taken);
        copyFileSync(abs, dest);
        copied.set(abs, dest);
      }
      return { ...e, path: dest };
    });
  }
  const saved = { ...project, library };
  saveProject(join(dir, PROJECT_FILE), { ...saved, library: diskLibrary(saved, dir, layout.root) });
  return saved;
}

// ---- settings: the last-opened project and app settings that are not project data ----

export interface Settings {
  last?: string;
  app: Raw;
}

export function readSettings(projectsDir: string): Settings {
  try {
    const raw = JSON.parse(readFileSync(join(projectsDir, SETTINGS_FILE), "utf8")) as Raw;
    const app = typeof raw.app === "object" && raw.app !== null && !Array.isArray(raw.app) ? (raw.app as Raw) : {};
    return { last: typeof raw.last === "string" ? raw.last : undefined, app };
  } catch {
    return { app: {} };
  }
}

export function writeSettings(projectsDir: string, settings: Settings): void {
  mkdirSync(projectsDir, { recursive: true });
  const path = join(projectsDir, SETTINGS_FILE);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2));
  renameSync(tmp, path);
}

// ---- startup ----

export interface Startup extends LoadedProject {
  /** The project folder the current project saves into (WORKING when unsaved); null with an override file. */
  name: string | null;
  source: "override" | "named" | "last" | "recent" | "import" | "demo" | "none";
}

/**
 * Which project opens: the override file; else `want` (named on the command
 * line) when it exists; else the last-opened project; else
 * the most recently saved one; else the unsaved working project; else the old
 * state.json, imported once (and left in place); else a working copy of the
 * first demo.
 */
export function openStartup(layout: Layout, want?: string): Startup {
  if (layout.override) return { ...readProject(layout.override), name: null, source: "override" };
  const settings = readSettings(layout.projectsDir);
  const withApp = (loaded: LoadedProject, name: string, source: Startup["source"]): Startup => ({ ...loaded, extra: settings.app, name, source });
  if (want && safeName(want) === want) {
    const loaded = readFrom(projectDir(layout, want));
    if (loaded.loaded) return withApp(loaded, want, "named");
  }
  if (settings.last && (settings.last === WORKING || safeName(settings.last) === settings.last)) {
    const loaded = readFrom(projectDir(layout, settings.last));
    if (loaded.loaded) return withApp(loaded, settings.last, "last");
  }
  const projects = listProjects(layout.projectsDir).sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const p of projects) {
    const loaded = readFrom(projectDir(layout, p.name));
    if (loaded.loaded) return withApp(loaded, p.name, "recent");
  }
  const working = readFrom(projectDir(layout, WORKING));
  if (working.loaded) return withApp(working, WORKING, "recent");
  if (projects.length === 0 && existsSync(layout.legacyState)) {
    const loaded = readProject(layout.legacyState);
    if (loaded.loaded) {
      const own = safeName(loaded.project.name);
      const name = own && own !== UNTITLED ? own : IMPORTED;
      writeTo(projectDir(layout, name), loaded.project, layout);
      writeSettings(layout.projectsDir, { last: name, app: loaded.extra });
      return { ...loaded, name, source: "import" };
    }
  }
  const demo = listContent(layout, "demos")[0];
  if (demo) {
    const loaded = readFrom(join(layout.contentDir, "demos", demo));
    if (loaded.loaded) return withApp(loaded, WORKING, "demo");
  }
  return { project: newProject(UNTITLED), extra: settings.app, loaded: false, migrated: false, name: WORKING, source: "none" };
}

/**
 * A kit into a project. With its sequences the kit becomes the project;
 * without, its pads replace the current pads and its samples join the
 * current library (ids remapped so nothing collides).
 */
export function kitInto(project: Project, kit: Project, withSequences: boolean): Project {
  if (withSequences) return structuredClone(kit);
  const library = project.library.slice();
  const taken = new Set(library.map((e) => e.id));
  const ids = new Map<string, string>();
  for (const e of kit.library) {
    const same = library.find((x) => x.path === e.path);
    if (same) {
      ids.set(e.id, same.id);
      continue;
    }
    const id = libraryId(e.path, taken);
    library.push({ id, path: e.path });
    ids.set(e.id, id);
  }
  const pads = kit.pads.map((p) => ({ ...structuredClone(p), sample: p.sample ? (ids.get(p.sample) ?? null) : null }));
  return { ...project, pads, library };
}

// ---- RESET DATA ----

/** What RESET DATA deletes, and what it must never reach. */
export interface ResetPaths {
  /** The project file the app writes (the TERM_MPC_STATE file, or the old state.json). */
  state: string | null;
  /** Where takes and exports are written: its top-level *.wav go. */
  records: string | null;
  /** Every project folder in it (hidden ones too) loses its project files and samples; settings.json goes. */
  projects: string | null;
  /** A target may not be one of these or hold one ("/", home, the app root). */
  roots: string[];
  /** A target may not be, hold, or sit inside one of these (shipped samples, content, the user's sample folder). */
  sealed: string[];
}

function guarded(path: string | null, p: ResetPaths): string | null {
  if (!path || !path.trim()) return null;
  const d = resolve(path);
  if (d === "/") return null;
  for (const r of p.roots) if (d === resolve(r) || isInside(r, d)) return null;
  for (const s of p.sealed) if (d === resolve(s) || isInside(s, d) || isInside(d, s)) return null;
  return d;
}

const isFile = (path: string) => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};
const isDir = (path: string) => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Deletes the files in `dir` (not below it, never through a link) whose names match. */
function removeMatching(dir: string, match: RegExp): number {
  let n = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (!match.test(name) || !isFile(path)) continue;
    unlinkSync(path);
    n++;
  }
  return n;
}

function removeIfEmpty(dir: string): void {
  if (isDir(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
}

/**
 * Deletes what the app wrote and nothing else: the project file, *.wav in the
 * record folder, and in each project folder its *.json and *.wav and the
 * *.wav in its `samples/` (emptied folders go), plus the projects folder's
 * settings.json. A path that fails `guarded` is skipped. Returns files removed.
 */
export function resetData(p: ResetPaths): number {
  let removed = 0;
  const state = guarded(p.state, p);
  if (state && state.endsWith(".json") && isFile(state)) {
    unlinkSync(state);
    removed++;
  }
  const records = guarded(p.records, p);
  if (records && isDir(records)) removed += removeMatching(records, /\.wav$/i);
  const projects = guarded(p.projects, p);
  if (projects && isDir(projects)) {
    for (const name of readdirSync(projects)) {
      const dir = join(projects, name);
      if (!isDir(dir) || !isFile(join(dir, PROJECT_FILE))) continue;
      const samples = join(dir, "samples");
      if (isDir(samples)) {
        removed += removeMatching(samples, /\.wav$/i);
        removeIfEmpty(samples);
      }
      removed += removeMatching(dir, /\.(wav|json)$/i);
      removeIfEmpty(dir);
    }
    if (isFile(join(projects, SETTINGS_FILE))) {
      unlinkSync(join(projects, SETTINGS_FILE));
      removed++;
    }
  }
  return removed;
}

// ---- auto-save ----

export interface AutoSaveOptions {
  /** How often the project is compared with what was last written. */
  intervalMs?: number;
  /** Write even while edits keep coming, at most this long after the first unsaved change. */
  maxDelayMs?: number;
  now?: () => number;
  /** A background write failed (the next change tries again). */
  onError?: (err: unknown) => void;
}

/**
 * Background saving: each tick compares a snapshot with the last one written;
 * a change is written once it has held still for a tick (debounce), or after
 * `maxDelayMs` of continuous change.
 */
export class AutoSaver {
  private saved = "";
  private pending = "";
  private dirtySince = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly intervalMs: number;
  private readonly maxDelayMs: number;
  private readonly now: () => number;
  private readonly onError: (err: unknown) => void;

  private readonly snapshot: () => string;
  private readonly write: () => void;

  constructor(snapshot: () => string, write: () => void, opts: AutoSaveOptions = {}) {
    this.snapshot = snapshot;
    this.write = write;
    this.intervalMs = opts.intervalMs ?? 1000;
    this.maxDelayMs = opts.maxDelayMs ?? 10000;
    this.now = opts.now ?? Date.now;
    this.onError = opts.onError ?? (() => {});
  }

  start(): void {
    this.markSaved();
    this.timer ??= setInterval(() => {
      try {
        this.tick();
      } catch (err) {
        this.onError(err);
      }
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** What is on disk now matches the project (it was just loaded or saved). */
  markSaved(): void {
    this.saved = this.snapshot();
    this.pending = "";
  }

  tick(): boolean {
    const snap = this.snapshot();
    if (snap === this.saved) {
      this.pending = "";
      return false;
    }
    if (!this.pending) this.dirtySince = this.now();
    if (snap !== this.pending && this.now() - this.dirtySince < this.maxDelayMs) {
      this.pending = snap;
      return false;
    }
    this.commit(snap);
    return true;
  }

  /** Writes now if anything changed. */
  flush(): boolean {
    const snap = this.snapshot();
    if (snap === this.saved) return false;
    this.commit(snap);
    return true;
  }

  private commit(snap: string): void {
    this.write();
    this.saved = snap;
    this.pending = "";
  }
}
