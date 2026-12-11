// SAMPLE SELECT: the sample browser. Two trees, as the hardware's internal
// drive and card: the built-in samples, and the user's own (this project's
// samples and recordings, each user sample folder, other projects). The
// ENCODER (or -/+) moves, pushing it opens a folder or loads the file into the
// selected pad, B1 goes back, B2 switches tree, B3 turns auto-preview on/off.
import { text, type Frame, type Rect } from "tui";
import { existsSync, readdirSync, type Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";
import { decodeFile, isAudioFile } from "../audiofile.ts";
import { saveSample } from "../sampleedit.ts";
import { loadWav, type Sample } from "../wav.ts";
import { PROJECT_ROOT, RECORD_DIR, SAMPLE_DIR, libraryPath, link, rt } from "./ctx.ts";
import { assignFile, pushUndo, syncEngine } from "./edit.ts";
import { boxFor } from "./screens/sample.ts";
import { setScreen } from "./screens/index.ts";
import type { Screen } from "./screens/types.ts";
import { CONFIG, LAYOUT, currentLabel, sampleDirs } from "./session.ts";
import { C, type ScreenId, type State, globalPad, padName } from "./state.ts";

type Tree = "internal" | "user";

export interface BrowseRow {
  name: string;
  path: string;
  dir: boolean;
}

interface Browser {
  tree: Tree;
  /** Open folders per tree; empty = the tree's top. */
  stacks: Record<Tree, string[]>;
  rows: BrowseRow[];
  cursor: number;
  /** Cursor per folder, so Back returns to the row that was opened. */
  cursors: Map<string, number>;
  loading: boolean;
  error: string | null;
  /** Bumped on every listing request; a listing that lands late is dropped. */
  gen: number;
  preview: boolean;
  previewGen: number;
  previewTimer: ReturnType<typeof setTimeout> | null;
  back: ScreenId;
}

const PREVIEW_ID = "__browser_preview";
const PREVIEW_DELAY_MS = 120;
const browsers = new WeakMap<State, Browser>();
/** Imported (converted) files by source path, so loading one twice reuses the WAV. */
const imported = new Map<string, string>();

function browserOf(state: State): Browser {
  let b = browsers.get(state);
  if (!b) {
    b = {
      tree: "internal",
      stacks: { internal: [], user: [] },
      rows: [],
      cursor: 0,
      cursors: new Map(),
      loading: false,
      error: null,
      gen: 0,
      preview: true,
      previewGen: 0,
      previewTimer: null,
      back: "sample",
    };
    browsers.set(state, b);
  }
  return b;
}

/** The browser's rows as drawn now (for tests). */
export function browserView(state: State): { tree: Tree; folder: string; rows: BrowseRow[]; cursor: number; loading: boolean; preview: boolean } {
  const b = browserOf(state);
  return { tree: b.tree, folder: folderLabel(b), rows: b.rows, cursor: b.cursor, loading: b.loading, preview: b.preview };
}

const byName = (a: BrowseRow, b: BrowseRow) =>
  a.dir !== b.dir ? (a.dir ? -1 : 1) : a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

function rowsOf(dir: string, entries: Dirent[], linkedDirs: Set<string>): BrowseRow[] {
  const rows: BrowseRow[] = [];
  for (const d of entries) {
    if (d.name.startsWith(".")) continue;
    const path = join(dir, d.name);
    const isDir = d.isDirectory() || linkedDirs.has(d.name);
    if (isDir) rows.push({ name: d.name, path, dir: true });
    else if (isAudioFile(d.name)) rows.push({ name: d.name, path, dir: false });
  }
  return rows.sort(byName);
}

/** The top of the user tree: the folders that exist. */
function userRoots(): BrowseRow[] {
  const roots: BrowseRow[] = [];
  const recordings = RECORD_DIR;
  const own = !LAYOUT.override && recordings.startsWith(LAYOUT.projectsDir);
  roots.push({ name: own ? `This project (${currentLabel()})` : "Recordings", path: recordings, dir: true });
  if (own) {
    const takes = [CONFIG.recordingsDir.value, join(PROJECT_ROOT, "recordings")].filter((d, i, all) => all.indexOf(d) === i && existsSync(d));
    for (const d of takes) roots.push({ name: takes.length > 1 ? `Recordings (${basename(dirname(d))})` : "Recordings", path: d, dir: true });
  }
  const dirs = sampleDirs();
  for (const d of dirs) if (existsSync(d)) roots.push({ name: dirs.length > 1 ? `User samples (${basename(d)})` : "User samples", path: d, dir: true });
  if (existsSync(LAYOUT.projectsDir)) roots.push({ name: "Projects", path: LAYOUT.projectsDir, dir: true });
  return roots;
}

function folderLabel(b: Browser): string {
  const stack = b.stacks[b.tree];
  const top = b.tree === "internal" ? "INTERNAL" : "USER";
  if (stack.length === 0) return top;
  const at = stack[stack.length - 1];
  const base = b.tree === "internal" ? SAMPLE_DIR : stack[0];
  const rel = relative(base, at);
  return b.tree === "internal" ? `${top}/${rel}` : `${top}/${basename(stack[0])}${rel ? `/${rel}` : ""}`;
}

/** Lists the open folder: the built-in tree (shipped, small) at once, user folders in the background. */
function list(state: State): void {
  const b = browserOf(state);
  const gen = ++b.gen;
  const stack = b.stacks[b.tree];
  const dir = stack[stack.length - 1] ?? (b.tree === "internal" ? SAMPLE_DIR : null);
  b.error = null;
  const done = (rows: BrowseRow[]) => {
    b.rows = rows;
    b.cursor = Math.min(b.cursors.get(dir ?? b.tree) ?? 0, Math.max(0, rows.length - 1));
    b.loading = false;
  };
  if (dir === null) {
    done(userRoots());
    return;
  }
  if (b.tree === "internal") {
    try {
      done(rowsOf(dir, readdirSync(dir, { withFileTypes: true }), new Set()));
    } catch (err) {
      done([]);
      b.error = (err as Error).message;
    }
    return;
  }
  b.rows = [];
  b.cursor = 0;
  b.loading = true;
  readdir(dir, { withFileTypes: true })
    .then(async (entries) => {
      const linked = new Set<string>();
      await Promise.all(
        entries
          .filter((d) => d.isSymbolicLink() && !isAudioFile(d.name))
          .map((d) =>
            stat(join(dir, d.name))
              .then((s) => s.isDirectory() && linked.add(d.name))
              .catch(() => {}),
          ),
      );
      if (gen !== b.gen) return;
      done(rowsOf(dir, entries, linked));
    })
    .catch((err: Error) => {
      if (gen !== b.gen) return;
      done([]);
      b.error = (err as NodeJS.ErrnoException).code === "ENOENT" ? "nothing here yet" : err.message;
    })
    .finally(() => rt.appRef?.redraw());
}

function remember(b: Browser): void {
  const stack = b.stacks[b.tree];
  const dir = stack[stack.length - 1] ?? (b.tree === "internal" ? SAMPLE_DIR : b.tree);
  b.cursors.set(dir, b.cursor);
}

/** SAMPLE SELECT: opens the browser, or closes it when it is open. */
export function openBrowser(state: State): void {
  if (state.mode === "browser") {
    setScreen(state, browserOf(state).back);
    return;
  }
  browserOf(state).back = state.mode === "nameentry" ? "sample" : state.mode;
  setScreen(state, "browser");
}

function move(state: State, dir: number): void {
  const b = browserOf(state);
  if (b.rows.length === 0) return;
  const next = Math.min(b.rows.length - 1, Math.max(0, b.cursor + dir));
  if (next === b.cursor) return;
  b.cursor = next;
  const row = b.rows[next];
  state.status = row.dir ? `${row.name}/ — push to open` : `${row.name} — push loads it into pad ${padName(state, state.cursor)}`;
  if (b.preview && !row.dir) schedulePreview(state, row.path);
}

function push(state: State): void {
  const b = browserOf(state);
  const row = b.rows[b.cursor];
  if (!row) {
    state.status = b.loading ? "still reading the folder…" : "this folder has no samples";
    return;
  }
  if (row.dir) {
    remember(b);
    b.stacks[b.tree].push(row.path);
    list(state);
    state.status = `${folderLabel(b)}`;
    return;
  }
  loadFile(state, row);
}

function back(state: State): void {
  const b = browserOf(state);
  const stack = b.stacks[b.tree];
  if (stack.length === 0) {
    state.status = `already at the top of ${b.tree === "internal" ? "INTERNAL" : "USER"} · SAMPLE SELECT closes`;
    return;
  }
  remember(b);
  stack.pop();
  list(state);
  state.status = folderLabel(b);
}

function switchTree(state: State): void {
  const b = browserOf(state);
  remember(b);
  b.tree = b.tree === "internal" ? "user" : "internal";
  list(state);
  state.status = b.tree === "internal" ? "INTERNAL: the built-in samples" : "USER: your recordings and sample folders";
}

function togglePreview(state: State): void {
  const b = browserOf(state);
  b.preview = !b.preview;
  if (!b.preview) stopPreview(b);
  state.status = `auto-preview ${b.preview ? "on" : "off"}`;
}

function schedulePreview(state: State, path: string): void {
  const b = browserOf(state);
  const gen = ++b.previewGen;
  if (b.previewTimer) clearTimeout(b.previewTimer);
  // Scrolling fast previews only the row it stops on.
  b.previewTimer = setTimeout(() => {
    b.previewTimer = null;
    if (gen !== b.previewGen || state.mode !== "browser") return;
    if (link.fallback) {
      link.preview(PREVIEW_ID, path);
      return;
    }
    decodeFile(path)
      .then((audio) => {
        if (gen !== b.previewGen || state.mode !== "browser") return;
        link.forget(PREVIEW_ID); // cuts the previous preview
        link.loadAudio(PREVIEW_ID, audio);
        link.preview(PREVIEW_ID, path);
      })
      .catch((err: Error) => {
        if (gen === b.previewGen) state.status = `can't preview ${basename(path)}: ${err.message.slice(0, 60)}`;
      })
      .finally(() => rt.appRef?.redraw());
  }, PREVIEW_DELAY_MS);
}

function stopPreview(b: Browser): void {
  b.previewGen++;
  if (b.previewTimer) clearTimeout(b.previewTimer);
  b.previewTimer = null;
  link.forget(PREVIEW_ID);
}

function assign(state: State, pad: number, local: number, path: string, label: string, display: Sample): void {
  pushUndo(state);
  assignFile(state, pad, libraryPath(path), display);
  syncEngine(state);
  state.status = `loaded ${label} → pad ${padName(state, local)}`;
}

/**
 * Loads a file into the selected pad. A WAV the display can read is used where
 * it is; anything else (mp3, aif/aiff, flac, ogg, an odd WAV) is decoded once
 * and written as a WAV into the project's samples, so the waveform, edits and
 * saving all see a WAV. A file that cannot be decoded changes nothing.
 */
function loadFile(state: State, row: BrowseRow): void {
  const local = state.cursor;
  const pad = globalPad(state, local);
  const display = extname(row.path).toLowerCase() === ".wav" ? loadWav(row.path) : null;
  if (display) {
    assign(state, pad, local, row.path, row.name, display);
    return;
  }
  const done = imported.get(row.path);
  const doneDisplay = done ? loadWav(done) : null;
  if (done && doneDisplay) {
    assign(state, pad, local, done, row.name, doneDisplay);
    return;
  }
  state.status = `importing ${row.name}…`;
  const project = state.project;
  decodeFile(row.path)
    .then((audio) => {
      if (audio.frames < 2) throw new Error("no audio in the file");
      const wav = saveSample(RECORD_DIR, basename(row.path, extname(row.path)), audio);
      const wavDisplay = loadWav(wav);
      if (!wavDisplay) throw new Error("the converted file could not be read");
      imported.set(row.path, wav);
      if (state.project !== project) {
        state.status = `imported ${row.name} (the project changed — load it again)`;
        return;
      }
      assign(state, pad, local, wav, row.name, wavDisplay);
      state.status = `imported ${row.name} → pad ${padName(state, local)}`;
    })
    .catch((err: Error) => {
      state.status = `could not import ${row.name}: ${err.message.slice(0, 80)}`;
    })
    .finally(() => rt.appRef?.redraw());
}

function draw(state: State, frame: Frame, rect: Rect): void {
  const b = browserOf(state);
  const inside = boxFor(state, frame, rect, `SAMPLE SELECT → pad ${padName(state, state.cursor)}`);
  const x = inside.x + 1;
  const width = Math.max(1, inside.columns - 2);
  text(frame, x, inside.y, `${folderLabel(b)}`.slice(-width), { fg: C.accent, bold: true }, inside);
  const flags = `PREVIEW ${b.preview ? "ON" : "OFF"}`;
  if (inside.columns > flags.length + 20) text(frame, inside.x + inside.columns - flags.length - 1, inside.y, flags, { fg: b.preview ? C.play : C.muted }, inside);
  const top = inside.y + 1;
  const rows = Math.max(1, inside.rows - 1);
  if (b.loading) {
    text(frame, x, top, "reading…", { fg: C.muted }, inside);
    return;
  }
  if (b.rows.length === 0) {
    text(frame, x, top, b.error ?? "no samples or folders here", { fg: C.muted }, inside);
    return;
  }
  const start = Math.max(0, Math.min(b.cursor - Math.floor(rows / 2), b.rows.length - rows));
  for (let i = 0; i < rows; i++) {
    const at = start + i;
    const row = b.rows[at];
    if (!row) break;
    const selected = at === b.cursor;
    const label = `${selected ? "▸" : " "} ${row.dir ? "▪ " : "  "}${row.name}${row.dir ? "/" : ""}`;
    text(frame, x, top + i, label.slice(0, width), selected ? { fg: "#000000", bg: C.accent, bold: true } : { fg: row.dir ? C.accent : C.text }, inside);
  }
  if (b.rows.length > rows) {
    const pos = `${b.cursor + 1}/${b.rows.length}`;
    text(frame, inside.x + inside.columns - pos.length - 1, top + rows - 1, pos, { fg: C.faint }, inside);
  }
}

/** A function (hoisted) rather than a const: the screen registry and this file import each other. */
export function browserScreen(): Screen {
  return {
    id: "browser",
    title: "SAMPLE SELECT",
    draw,
    buttons: (state) => [
      { label: "BACK", press: () => back(state) },
      { label: browserOf(state).tree === "internal" ? "USER" : "INTERNAL", press: () => switchTree(state) },
      { label: "PREVIEW", press: () => togglePreview(state), active: browserOf(state).preview },
    ],
    encoder: { label: "browse", turn: (state, dir) => move(state, dir) },
    push: { label: "open/load", press: push },
    minusPlus: { label: "browse", press: (state, dir) => move(state, -dir) },
    list: (state) => ({ index: browserOf(state).cursor, move: (dir) => move(state, dir) }),
    enter: (state) => {
      state.browsing = true;
      list(state);
      state.status = `SAMPLE SELECT: push loads into pad ${padName(state, state.cursor)} · B2 ${browserOf(state).tree === "internal" ? "USER" : "INTERNAL"}`;
    },
    leave: (state) => {
      state.browsing = false;
      stopPreview(browserOf(state));
    },
  };
}
