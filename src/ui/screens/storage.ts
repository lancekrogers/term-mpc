// PROJECT › Storage: the folders in use and where each setting came from.
// The projects folder and the sample folders can be changed here (typed with
// the shared name entry, written to the config file), and apply at once. A
// new projects folder gets a checked copy of every project first; the old
// folder is left as it was.
import { text, type Frame, type Rect } from "tui";
import { shownPath, exportDir, RECORD_DIR } from "../ctx.ts";
import { openNameEntry } from "../nameentry.ts";
import { CONFIG, LAYOUT, sampleDirs, setProjectsFolder, setSampleFolders, typedFolder } from "../session.ts";
import { C, type State } from "../state.ts";

export type StorageRow = { kind: "projects" } | { kind: "samples"; index: number } | { kind: "add" };

export function storageRows(): StorageRow[] {
  return [{ kind: "projects" }, ...sampleDirs().map((_, index) => ({ kind: "samples" as const, index })), { kind: "add" }];
}

const from = (source: string) => (source === "env" ? "env" : source === "file" ? "config" : source === "app folder" ? "app folder" : "default");

/** A row's label and value as shown. */
export function storageLine(row: StorageRow): [string, string] {
  if (row.kind === "projects") {
    return ["Projects", `${shownPath(LAYOUT.projectsDir)} (${from(CONFIG.projectsDir.source)})`];
  }
  if (row.kind === "samples") return [`Samples ${row.index + 1}`, `${shownPath(sampleDirs()[row.index])} (${from(CONFIG.sampleDirs.source)})`];
  return ["+", "add a sample folder"];
}

function setSamples(state: State, dirs: string[]): void {
  try {
    state.status = setSampleFolders(dirs);
  } catch (err) {
    state.status = `could not save: ${(err as Error).message}`;
  }
}

/** Push: type a new folder for the row. */
export function storagePush(state: State, row: StorageRow | undefined): void {
  if (!row) return;
  const current = row.kind === "projects" ? shownPath(LAYOUT.projectsDir) : row.kind === "samples" ? shownPath(sampleDirs()[row.index]) : "~/";
  const title = row.kind === "projects" ? "PROJECTS FOLDER" : row.kind === "samples" ? `SAMPLE FOLDER ${row.index + 1}` : "ADD SAMPLE FOLDER";
  openNameEntry(state, {
    title,
    initial: current,
    maxLength: 240,
    chars: "path",
    hint: row.kind === "projects" ? "every project is copied there and checked; the old folder stays" : `saved in ${shownPath(CONFIG.file)}`,
    onDone: (s, typed) => {
      const dir = typedFolder(typed);
      if (row.kind === "projects") {
        try {
          s.status = setProjectsFolder(s, dir);
        } catch (err) {
          s.status = `not moved: ${(err as Error).message}; nothing changed`;
        }
        return;
      }
      const dirs = sampleDirs().slice();
      if (dirs.includes(dir) && (row.kind === "add" || dirs[row.index] !== dir)) {
        s.status = `${shownPath(dir)} is already a sample folder`;
        return;
      }
      if (row.kind === "add") dirs.push(dir);
      else dirs[row.index] = dir;
      setSamples(s, dirs);
    },
  });
}

/** B2 on a sample folder: it is no longer shown (the folder itself is untouched). One stays. */
export function storageRemove(state: State, row: StorageRow | undefined): void {
  if (row?.kind !== "samples") return;
  const dirs = sampleDirs().slice();
  if (dirs.length <= 1) {
    state.status = "one sample folder stays: push to change it";
    return;
  }
  dirs.splice(row.index, 1);
  setSamples(state, dirs);
}

export function drawStorage(frame: Frame, inside: Rect, cursor: number): void {
  const x = inside.x + 1;
  const width = Math.max(1, inside.columns - 2);
  let y = inside.y;
  const bottom = inside.y + inside.rows;
  const line = (s: string, style: Parameters<typeof text>[4]) => {
    if (y < bottom) text(frame, x, y++, s.slice(0, width), style, inside);
  };
  line("STORAGE", { fg: C.accent, bold: true });
  const rows = storageRows();
  const info: [string, string][] = [
    ["Takes", shownPath(RECORD_DIR)],
    ["Exports", shownPath(exportDir())],
    ["Config", shownPath(CONFIG.file)],
  ];
  if (CONFIG.appFolderProjects) info.push(["Also", `${shownPath(CONFIG.appFolderProjects)} holds projects (term-mpc config)`]);
  const room = Math.max(1, bottom - y - Math.min(info.length, Math.max(0, bottom - y - rows.length)));
  const start = Math.max(0, Math.min(cursor - Math.floor(room / 2), rows.length - room));
  for (let i = start; i < rows.length && i - start < room; i++) {
    const [label, value] = storageLine(rows[i]);
    const selected = i === cursor;
    line(`${selected ? "▸" : " "} ${label.padEnd(9)} ${value}`, selected ? { fg: "#000000", bg: C.accent, bold: true } : { fg: C.text });
  }
  for (const [label, value] of info) line(`  ${label.padEnd(9)} ${value}`, { fg: C.faint });
}
