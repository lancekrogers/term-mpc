// Settings: an environment variable wins over the config file, which wins
// over the default. The file is JSON that may hold // and /* */ comments
// (`term-mpc config init` writes a commented template). A missing file is
// normal; unknown keys and bad values are reported one line each and ignored.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { cacheDir, configFile, dataDir, osOf, type Os } from "./platform.ts";

type Env = Record<string, string | undefined>;
export type Source = "env" | "file" | "default" | "app folder";

export interface Setting<T> {
  value: T;
  source: Source;
}

export interface Config {
  file: string;
  fileFound: boolean;
  /** One line per unknown key or bad value. */
  problems: string[];
  dataDir: string;
  /** Where projects go when nothing sets the folder. */
  defaultProjectsDir: string;
  /** The app folder's own projects/, when it is in use because it holds projects and nothing else was chosen. */
  legacy: string | null;
  /** The app folder's own projects/, when it holds projects but another folder is in use (an older checkout's). */
  appFolderProjects: string | null;
  projectsDir: Setting<string>;
  sampleDirs: Setting<string[]>;
  /** null: exports go where the takes go. */
  exportDir: Setting<string | null>;
  recordingsDir: Setting<string>;
  cacheDir: Setting<string>;
  sink: Setting<string>;
  latencyMs: Setting<number>;
  leadFrames: Setting<number>;
  /** An input device index (":2" or "2") or name; null: none chosen here. */
  input: Setting<string | null>;
  autoSave: Setting<boolean>;
  autoSaveSeconds: Setting<number>;
}

export type Key = Exclude<keyof Config, "file" | "fileFound" | "problems" | "dataDir" | "defaultProjectsDir" | "legacy" | "appFolderProjects">;

/** Every setting: its name in the file, its environment variable and how a value is read. */
export const SETTINGS: { key: Key; name: string; env: string; kind: "path" | "paths" | "sink" | "int" | "number" | "input" | "bool"; min?: number; max?: number }[] = [
  { key: "projectsDir", name: "projectsDir", env: "TERM_MPC_PROJECTS_DIR", kind: "path" },
  { key: "sampleDirs", name: "sampleDirs", env: "TERM_MPC_SAMPLES_DIR", kind: "paths" },
  { key: "exportDir", name: "exportDir", env: "TERM_MPC_EXPORT_DIR", kind: "path" },
  { key: "recordingsDir", name: "recordingsDir", env: "TERM_MPC_RECORD_DIR", kind: "path" },
  { key: "cacheDir", name: "cacheDir", env: "TERM_MPC_CACHE_DIR", kind: "path" },
  { key: "sink", name: "audio.sink", env: "TERM_MPC_SINK", kind: "sink" },
  { key: "latencyMs", name: "audio.latencyMs", env: "TERM_MPC_SINK_LATENCY_MS", kind: "int", min: 5, max: 1000 },
  { key: "leadFrames", name: "audio.leadFrames", env: "TERM_MPC_LEAD_FRAMES", kind: "int", min: 64, max: 16384 },
  { key: "input", name: "audio.input", env: "TERM_MPC_INPUT", kind: "input" },
  { key: "autoSave", name: "autoSave", env: "TERM_MPC_AUTOSAVE", kind: "bool" },
  { key: "autoSaveSeconds", name: "autoSaveSeconds", env: "TERM_MPC_AUTOSAVE_SEC", kind: "number", min: 0.2, max: 3600 },
];

const SINKS = ["auto", "native", "ffmpeg", "pw-cat", "pacat", "paplay", "ffmpeg-pulse", "ffmpeg-alsa", "aplay", "null"];
const AUDIO_KEYS = new Set(["sink", "latencyMs", "leadFrames", "input"]);
const TOP_KEYS = new Set(["projectsDir", "sampleDirs", "exportDir", "recordingsDir", "cacheDir", "audio", "autoSave", "autoSaveSeconds"]);

// ---- reading JSON with comments ----

/** The text with comments blanked to spaces (strings kept, length unchanged). */
function blankComments(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      out += " ".repeat(stop - i);
      i = stop - 1;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop - 1;
    } else out += c;
  }
  return out;
}

/** The text with comments blanked and trailing commas dropped: plain JSON. */
export function stripJsonc(text: string): string {
  return blankComments(text).replace(/,(\s*[}\]])/g, "$1");
}

export function parseJsonc(text: string): unknown {
  return JSON.parse(stripJsonc(text));
}

// ---- values ----

/** `~` and `~/…` are the home folder; a relative path is taken from `base`. */
export function expandPath(value: string, home: string, base: string): string {
  const v = value.trim();
  if (v === "~") return home;
  if (v.startsWith("~/")) return join(home, v.slice(2));
  return isAbsolute(v) ? resolve(v) : resolve(base, v);
}

type Read<T> = { ok: true; value: T } | { ok: false; why: string };

function readValue(kind: (typeof SETTINGS)[number], raw: unknown, home: string, base: string, fromEnv: boolean): Read<unknown> {
  const bad = (why: string): Read<unknown> => ({ ok: false, why });
  switch (kind.kind) {
    case "path":
      if (typeof raw !== "string" || !raw.trim()) return bad("needs a folder path");
      return { ok: true, value: expandPath(raw, home, base) };
    case "paths": {
      const list = fromEnv && typeof raw === "string" ? raw.split(delimiter) : typeof raw === "string" ? [raw] : raw;
      if (!Array.isArray(list) || list.length === 0 || list.some((p) => typeof p !== "string" || !p.trim())) return bad("needs a folder path or a list of them");
      return { ok: true, value: [...new Set(list.map((p: string) => expandPath(p, home, base)))] };
    }
    case "sink": {
      if (typeof raw !== "string") return bad(`needs one of ${SINKS.join(", ")} or file:<path>`);
      const v = raw.trim();
      if (SINKS.includes(v) || (v.startsWith("file:") && v.length > 5)) return { ok: true, value: v };
      return bad(`"${v}" is not a sink (${SINKS.join(", ")} or file:<path>)`);
    }
    case "int":
    case "number": {
      const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
      const whole = kind.kind === "int";
      if (!Number.isFinite(n) || (whole && !Number.isInteger(n)) || n < kind.min! || n > kind.max!) return bad(`needs ${whole ? "a whole number" : "a number"} from ${kind.min} to ${kind.max}`);
      return { ok: true, value: n };
    }
    case "input": {
      if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return { ok: true, value: String(raw) };
      if (typeof raw === "string" && raw.trim()) return { ok: true, value: raw.trim() };
      return bad("needs a device index or name");
    }
    case "bool": {
      if (typeof raw === "boolean") return { ok: true, value: raw };
      const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      if (["1", "on", "true", "yes"].includes(v)) return { ok: true, value: true };
      if (["0", "off", "false", "no"].includes(v)) return { ok: true, value: false };
      return bad("needs true or false");
    }
  }
}

/** The file's values by setting key, and a line per problem. */
function fileValues(text: string | null, home: string): { values: Map<Key, unknown>; problems: string[]; found: boolean } {
  const values = new Map<Key, unknown>();
  const problems: string[] = [];
  if (text === null) return { values, problems, found: false };
  let raw: unknown;
  try {
    raw = parseJsonc(text);
  } catch (err) {
    problems.push(`config file is not valid JSON (${(err as Error).message}); using defaults`);
    return { values, problems, found: true };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    problems.push("config file must hold one { … } object; using defaults");
    return { values, problems, found: true };
  }
  const flat: [string, unknown][] = [];
  for (const [k, v] of Object.entries(raw)) {
    if (!TOP_KEYS.has(k)) {
      problems.push(`config: unknown key "${k}" (ignored)`);
      continue;
    }
    if (k !== "audio") {
      flat.push([k, v]);
      continue;
    }
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      problems.push(`config: "audio" needs { … } with ${[...AUDIO_KEYS].join(", ")} (ignored)`);
      continue;
    }
    for (const [ak, av] of Object.entries(v)) {
      if (AUDIO_KEYS.has(ak)) flat.push([`audio.${ak}`, av]);
      else problems.push(`config: unknown key "audio.${ak}" (ignored)`);
    }
  }
  for (const [name, v] of flat) {
    const def = SETTINGS.find((s) => s.name === name)!;
    if (v === null) continue;
    const r = readValue(def, v, home, home, false);
    if (r.ok) values.set(def.key, r.value);
    else problems.push(`config: "${name}": ${r.why} (ignored)`);
  }
  return { values, problems, found: true };
}

export interface ConfigInput {
  env: Env;
  home: string;
  os: Os;
  /** The app folder: its projects/ is used when it already holds projects and nothing else was chosen. */
  appRoot: string;
  /** Relative paths in environment variables resolve here. */
  cwd: string;
  /** The config file's text; null when there is none. */
  text: string | null;
  file: string;
}

/** True when `dir` holds a saved project or unsaved work. */
export function holdsProjects(dir: string): boolean {
  try {
    if (existsSync(join(dir, ".working", "project.json"))) return true;
    for (const name of readdirSync(dir)) if (!name.startsWith(".") && existsSync(join(dir, name, "project.json"))) return true;
  } catch {
    /* unreadable: nothing there */
  }
  return false;
}

export function resolveConfig(input: ConfigInput): Config {
  const { env, home, os } = input;
  const data = dataDir(os, env, home);
  const file = fileValues(input.text, home);
  const problems = [...file.problems];
  const defaults: Record<Key, unknown> = {
    projectsDir: join(data, "projects"),
    sampleDirs: [join(home, "Music", "term-mpc")],
    exportDir: null,
    recordingsDir: join(data, "recordings"),
    cacheDir: cacheDir(os, { ...env, TERM_MPC_CACHE_DIR: undefined }, home),
    sink: "auto",
    latencyMs: 30,
    leadFrames: 1024,
    input: null,
    autoSave: true,
    autoSaveSeconds: 1,
  };
  const out: Partial<Record<Key, Setting<unknown>>> = {};
  for (const def of SETTINGS) {
    const raw = env[def.env];
    if (raw !== undefined && raw.trim() !== "") {
      const r = readValue(def, raw, home, input.cwd, true);
      if (r.ok) {
        out[def.key] = { value: r.value, source: "env" };
        continue;
      }
      problems.push(`${def.env}: ${r.why} (ignored)`);
    }
    if (file.values.has(def.key)) out[def.key] = { value: file.values.get(def.key), source: "file" };
    else out[def.key] = { value: defaults[def.key], source: "default" };
  }
  let legacy: string | null = null;
  const appProjects = join(input.appRoot, "projects");
  const appHolds = holdsProjects(appProjects);
  if (out.projectsDir!.source === "default" && appHolds && !holdsProjects(defaults.projectsDir as string)) {
    legacy = appProjects;
    out.projectsDir = { value: appProjects, source: "app folder" };
  }
  const missing = () => {
    const inUse = out.projectsDir!.value as string;
    return readdirSync(appProjects).some((n) => !n.startsWith(".") && existsSync(join(appProjects, n, "project.json")) && !existsSync(join(inUse, n, "project.json")));
  };
  const appFolderProjects = appHolds && !legacy && resolve(out.projectsDir!.value as string) !== resolve(appProjects) && missing() ? appProjects : null;
  return {
    file: input.file,
    fileFound: file.found,
    problems,
    dataDir: data,
    defaultProjectsDir: defaults.projectsDir as string,
    legacy,
    appFolderProjects,
    ...(out as Pick<Config, Key>),
  };
}

/** Reads the config file (if any) and resolves every setting. */
export function loadConfig(env: Env = process.env, opts: { home?: string; os?: Os; appRoot: string; cwd?: string; file?: string }): Config {
  const home = opts.home ?? homedir();
  const file = opts.file ?? configFile(env, home);
  let text: string | null = null;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") text = "\u0000unreadable";
  }
  if (text === "\u0000unreadable") {
    const r = resolveConfig({ env, home, os: opts.os ?? osOf(), appRoot: opts.appRoot, cwd: opts.cwd ?? process.cwd(), text: null, file });
    return { ...r, fileFound: true, problems: [`config file cannot be read: ${file}`, ...r.problems] };
  }
  return resolveConfig({ env, home, os: opts.os ?? osOf(), appRoot: opts.appRoot, cwd: opts.cwd ?? process.cwd(), text, file });
}

/**
 * The audio settings the engine and the sampler read from the environment
 * (the engine's worker thread and child processes inherit it). Returns the
 * variables to set; an unset input stays unset.
 */
export function audioEnv(c: Config): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["sink", "latencyMs", "leadFrames", "input"] as const) {
    const s = c[key];
    if (s.value === null || s.source === "default") continue;
    out[SETTINGS.find((d) => d.key === key)!.env] = String(s.value);
  }
  return out;
}

// ---- writing ----

interface Member {
  key: string;
  valueStart: number;
  valueEnd: number;
}

/** The top-level members of a JSON-with-comments object: where each value starts and ends. */
function topMembers(text: string): { open: number; members: Member[] } {
  const b = blankComments(text);
  const members: Member[] = [];
  let depth = 0;
  let open = -1;
  let key: string | null = null;
  let valueStart = -1;
  const end = (i: number) => {
    while (i > 0 && /\s/.test(b[i - 1])) i--;
    return i;
  };
  const close = (i: number) => {
    if (key !== null && valueStart >= 0) members.push({ key, valueStart, valueEnd: end(i) });
    key = null;
    valueStart = -1;
  };
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === '"') {
      let j = i + 1;
      while (j < b.length && b[j] !== '"') j += b[j] === "\\" ? 2 : 1;
      if (depth === 1 && key === null) key = JSON.parse(b.slice(i, j + 1)) as string;
      else if (depth === 1 && valueStart < 0) valueStart = i;
      i = j;
    } else if (c === "{" || c === "[") {
      if (depth === 0) open = i;
      else if (depth === 1 && valueStart < 0) valueStart = i;
      depth++;
    } else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) close(i);
    } else if (depth === 1 && c === ",") close(i);
    else if (depth === 1 && c !== ":" && !/\s/.test(c) && key !== null && valueStart < 0) valueStart = i;
  }
  return { open, members };
}

/**
 * Sets one setting in the config file (`audio.sink` style names reach into
 * "audio"), keeping everything else in it: comments, other keys, unknown keys.
 * `null` puts the default back. Refuses a file that does not parse, and
 * writes through a temporary file so the file is never left half-written.
 */
export function writeSetting(file: string, name: string, value: unknown): void {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    text = "";
  }
  if (!text.trim()) text = "{\n}\n";
  let parsed: Record<string, unknown>;
  try {
    const raw = parseJsonc(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("not a { … } object");
    parsed = raw as Record<string, unknown>;
  } catch (err) {
    throw new Error(`the config file has an error, fix it first (${(err as Error).message}): ${file}`);
  }
  let key = name;
  let json = JSON.stringify(value);
  if (name.startsWith("audio.")) {
    key = "audio";
    const audio = typeof parsed.audio === "object" && parsed.audio !== null && !Array.isArray(parsed.audio) ? { ...(parsed.audio as Record<string, unknown>) } : {};
    if (value === null) delete audio[name.slice(6)];
    else audio[name.slice(6)] = value;
    json = JSON.stringify(audio, null, 2).replace(/\n/g, "\n  ");
  }
  const { open, members } = topMembers(text);
  const at = members.find((m) => m.key === key);
  let next: string;
  if (at) next = text.slice(0, at.valueStart) + json + text.slice(at.valueEnd);
  else next = `${text.slice(0, open + 1)}\n  "${key}": ${json}${members.length ? "," : ""}${text.slice(open + 1)}`;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, next);
  renameSync(tmp, file);
}

/** A value typed on the command line for setting `name`, as it goes into the file; an error says why it cannot. */
export function typedValue(name: string, words: string[], cwd: string, home: string): unknown {
  const def = SETTINGS.find((s) => s.name === name);
  if (!def) throw new Error(`no setting named ${name} (${SETTINGS.map((s) => s.name).join(", ")})`);
  if (words.length === 0) throw new Error(`${name} needs a value`);
  if (def.kind !== "paths" && words.length > 1) throw new Error(`${name} takes one value (quote a path with spaces)`);
  const abs = (p: string) => (p === "~" || p.startsWith("~/") || isAbsolute(p) ? p : resolve(cwd, p));
  const raw = def.kind === "paths" ? words.map(abs) : def.kind === "path" ? abs(words[0]) : words[0];
  const r = readValue(def, raw, home, cwd, false);
  if (!r.ok) throw new Error(`${name}: ${r.why}`);
  if (def.kind === "int" || def.kind === "number" || def.kind === "bool") return r.value;
  return raw;
}

/** The commented template `config init` writes. */
export function template(os: Os): string {
  const where = os === "mac" ? "~/Library/Application Support/term-mpc" : "$XDG_DATA_HOME/term-mpc-data (~/.local/share/term-mpc-data)";
  return `// term-mpc settings. Every setting is optional: remove the // in front of
// one to set it. An environment variable (named on each) wins over this file.
// \`term-mpc config\` prints what is in effect and where each value came from.
// Paths may start with ~; relative paths are taken from your home folder.
// A setting set to null is the default. Edit by hand or with
// \`term-mpc config set <setting> <value>\`; \`term-mpc config move <folder>\`
// moves the projects.
{
  // Projects, one folder each. Default: ${where}/projects
  // TERM_MPC_PROJECTS_DIR
  // "projectsDir": "~/Music/term-mpc/projects",

  // Your own sample folders; SAMPLE SELECT's USER tree shows each one.
  // Default: ~/Music/term-mpc. TERM_MPC_SAMPLES_DIR (several: separate with ${delimiter})
  // "sampleDirs": ["~/Music/term-mpc", "~/Samples"],

  // Song and sequence exports (mixdowns). Default: where the takes go.
  // TERM_MPC_EXPORT_DIR
  // "exportDir": "~/Music/term-mpc/exports",

  // Takes when no project folder is in use (TERM_MPC_STATE). A project's
  // takes go into its own samples/. Default: ${where}/recordings
  // TERM_MPC_RECORD_DIR (which also redirects a project's takes)
  // "recordingsDir": "~/Music/term-mpc/recordings",

  // The compiled audio helper. Default: ${os === "mac" ? "~/Library/Caches/term-mpc" : "$XDG_CACHE_HOME/term-mpc (~/.cache/term-mpc)"}
  // TERM_MPC_CACHE_DIR
  // "cacheDir": "~/.cache/term-mpc",

  // "audio": {
  //   // auto, native, ffmpeg, null, file:<path>; on Linux also pw-cat, pacat,
  //   // paplay, ffmpeg-pulse, ffmpeg-alsa, aplay. TERM_MPC_SINK
  //   "sink": "auto",
  //   // The buffer the Linux players are asked for. TERM_MPC_SINK_LATENCY_MS
  //   "latencyMs": 30,
  //   // How far ahead the engine renders. TERM_MPC_LEAD_FRAMES
  //   "leadFrames": 1024,
  //   // Input device index or name (see SAMPLE RECORD ctrl+d). TERM_MPC_INPUT
  //   "input": 0
  // },

  // Background saving of the current project. TERM_MPC_AUTOSAVE (on/off)
  // "autoSave": true,
  // How often it checks for changes. TERM_MPC_AUTOSAVE_SEC
  // "autoSaveSeconds": 1
}
`;
}

// ---- the running app's settings ----

const APP_ROOT = join(import.meta.dirname, "..");
const TEMP = [tmpdir(), "/tmp", "/private/tmp"].map((d) => resolve(d));
let active: Config | null = null;

const inTemp = (p: string | undefined) => !!p && TEMP.some((t) => resolve(p).startsWith(t + "/"));

/**
 * A headless smoke run (and the tests) must never reach your own folders:
 * every folder setting outside a temp folder is replaced by a fresh temp
 * folder, no config file outside one is read, and the null sink is used
 * unless one is named.
 */
function pinSmoke(): string {
  for (const name of ["TERM_MPC_PROJECTS_DIR", "TERM_MPC_SAMPLES_DIR", "TERM_MPC_RECORD_DIR", "TERM_MPC_EXPORT_DIR", "TERM_MPC_CACHE_DIR"]) {
    const v = process.env[name];
    // Unset, exports follow the takes.
    if (!v && name === "TERM_MPC_EXPORT_DIR") continue;
    const ok = v && v.split(delimiter).every((p) => inTemp(p));
    if (!ok) process.env[name] = mkdtempSync(join(tmpdir(), `term-mpc-smoke-${name.slice(9).toLowerCase()}-`));
  }
  if (process.env.TERM_MPC_STATE && !inTemp(process.env.TERM_MPC_STATE)) process.env.TERM_MPC_STATE = join(mkdtempSync(join(tmpdir(), "term-mpc-smoke-state-")), "state.json");
  process.env.TERM_MPC_SINK ||= "null";
  const file = configFile(process.env, homedir());
  return inTemp(file) ? file : join(mkdtempSync(join(tmpdir(), "term-mpc-config-")), "config.json");
}

/** The settings this run uses, read once. */
export function appConfig(): Config {
  if (active) return active;
  const file = process.env.TERM_MPC_SMOKE === "1" ? pinSmoke() : configFile(process.env, homedir());
  active = loadConfig(process.env, { appRoot: APP_ROOT, file });
  return active;
}
