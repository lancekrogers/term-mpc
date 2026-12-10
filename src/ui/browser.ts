import { type Key } from "tui";
import { loadWav } from "../wav.ts";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { PROJECT_ROOT, RECORD_DIR, SAMPLE_DIR } from "./ctx.ts";
import { assignFile, pushUndo } from "./edit.ts";
import { type BrowseEntry, type State, globalPad, padName } from "./state.ts";

export function scanSamples(): BrowseEntry[] {
  const entries: BrowseEntry[] = [];
  const dirs: [string, string][] = [
    [SAMPLE_DIR, "samples"],
    [RECORD_DIR, "recordings"],
  ];
  for (const [dir, label] of dirs) {
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".wav"));
    } catch {
      continue;
    }
    names.sort();
    for (const name of names) entries.push({ path: join(dir, name), label: name, where: label });
  }
  return entries;
}

export function openBrowser(state: State): void {
  state.browsing = true;
  state.browseFiles = scanSamples();
  state.browseCursor = 0;
  state.status = state.browseFiles.length
    ? `pick a .wav to load into pad ${padName(state, state.cursor)}`
    : "no .wav files in samples/ or recordings/";
}

export function handleBrowseKey(state: State, key: Key): boolean {
  const count = Math.max(1, state.browseFiles.length);
  if (key.name === "escape") state.browsing = false;
  else if (key.name === "up") state.browseCursor = (state.browseCursor + count - 1) % count;
  else if (key.name === "down") state.browseCursor = (state.browseCursor + 1) % count;
  else if (key.name === "enter") loadBrowseFile(state);
  return true;
}

export function loadBrowseFile(state: State): void {
  const entry = state.browseFiles[state.browseCursor];
  if (!entry) return;
  const sample = loadWav(entry.path);
  state.browsing = false;
  if (!sample) {
    state.status = `could not read ${entry.label}`;
    return;
  }
  pushUndo(state);
  assignFile(state, globalPad(state, state.cursor), relative(PROJECT_ROOT, entry.path), sample);
  state.status = `loaded ${entry.label} → pad ${padName(state, state.cursor)}`;
}
