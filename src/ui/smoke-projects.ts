// Headless checks for the sample browser, the name entry and the Project
// menu. Everything written goes to the scratch (or temp) folders the session
// resolved: TERM_MPC_PROJECTS_DIR, TERM_MPC_SAMPLES_DIR, TERM_MPC_RECORD_DIR.
import { createTestApp } from "tui";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { browserView } from "./browser.ts";
import { pressControl } from "./controls.ts";
import { PROJECT_ROOT, RECORD_DIR, SAMPLE_DIR, link } from "./ctx.ts";
import { syncEngine } from "./edit.ts";
import { onKey } from "./keys.ts";
import { nameEntryText } from "./nameentry.ts";
import { projectView } from "./screens/project.ts";
import { CONFIG, LAYOUT, USER_SAMPLES_DIR, currentName, sampleDirs } from "./session.ts";
import { type State, makeState } from "./state.ts";
import { view } from "./view.ts";
import { tempDir } from "../tempdir.ts";

const BIG = 600;

async function until(cond: () => boolean, ms = 4000): Promise<boolean> {
  for (let t = 0; t < ms && !cond(); t += 20) await new Promise((r) => setTimeout(r, 20));
  return cond();
}

/** The user tree's test content: a drums folder (a WAV and an AIFF) and a folder of BIG files. */
function prepareUserSamples(): boolean {
  const drums = join(USER_SAMPLES_DIR, "drums");
  mkdirSync(drums, { recursive: true });
  copyFileSync(join(SAMPLE_DIR, "clap.wav"), join(drums, "my clap.wav"));
  const big = join(USER_SAMPLES_DIR, "big");
  mkdirSync(big, { recursive: true });
  for (let i = 1; i <= BIG; i++) {
    const f = join(big, `s${String(i).padStart(4, "0")}.wav`);
    if (!existsSync(f)) writeFileSync(f, "");
  }
  const aiff = join(drums, "tone.aiff");
  if (existsSync(aiff)) return true;
  const r = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", join(SAMPLE_DIR, "kick.wav"), "-ar", "48000", aiff]);
  return r.status === 0;
}

/** Each pad's file and settings, independent of library ids. */
function assignments(state: State): string[] {
  const lib = new Map(state.project.library.map((e) => [e.id, resolve(PROJECT_ROOT, e.path)]));
  return state.project.pads.map((p) => JSON.stringify({ ...p, sample: p.sample ? lib.get(p.sample) : null }));
}

export async function projectChecks(cols: number, rows: number): Promise<Record<string, boolean>> {
  const state = makeState();
  syncEngine(state);
  const app = createTestApp({
    view: (frame) => view(state, frame),
    keys: (key, frame) => onKey(state, key, frame),
    mouse: true,
    heldKeys: true,
    columns: cols,
    rows,
  });
  state.clock = () => app.frame.time;
  app.settle();
  const host = link.host!;
  const log: Record<string, unknown> = {};
  const screen = () => (app.settle(), app.screen().join("\n"));
  const press = (...keys: string[]) => keys.forEach((k) => app.press(k));
  const moveTo = (index: number, cursor: () => number) => {
    for (let guard = 0; cursor() !== index && guard < 200; guard++) app.press(cursor() < index ? "right" : "left");
  };
  const haveAiff = prepareUserSamples();

  // ---- SAMPLE SELECT: built-in tree, auto-preview through the engine, load to the pad ----
  link.stopAll();
  host.render(4096);
  press(";");
  const opened = state.mode === "browser" && state.browsing && browserView(state).rows.some((r) => r.name === "kick.wav");
  const shown = screen().includes("SAMPLE SELECT");
  press("right");
  await new Promise((r) => setTimeout(r, 250));
  host.render(512);
  const preview = host.status.voices > 0 && browserView(state).preview;
  const picked = browserView(state).rows[browserView(state).cursor]?.name;
  press("enter");
  const padFile = () => {
    const id = state.project.pads[state.cursor].sample;
    return state.project.library.find((e) => e.id === id)?.path ?? "";
  };
  const browserLoad = state.mode === "browser" && picked === "hihat.wav" && basename(padFile()) === "hihat.wav";
  log.browser = { opened, shown, preview, picked, file: padFile() };

  // ---- the user tree: folders, a large folder read in the background, back, import ----
  press("9"); // B3: preview off
  const previewOff = !browserView(state).preview;
  press("8"); // B2: USER
  const roots = browserView(state).rows.map((r) => r.name);
  const userTree = browserView(state).tree === "user" && roots.includes("User samples") && screen().includes("USER");
  moveTo(roots.indexOf("User samples"), () => browserView(state).cursor);
  press("enter");
  await until(() => !browserView(state).loading);
  const folders = browserView(state).rows.map((r) => r.name);
  moveTo(folders.indexOf("big"), () => browserView(state).cursor);
  press("enter");
  const background = browserView(state).loading;
  await until(() => !browserView(state).loading);
  for (let i = 0; i < 30; i++) app.press("right");
  const bigScreen = screen();
  const libBefore = state.project.library.length;
  const padBefore = state.project.pads[state.cursor].sample;
  press("enter"); // s0031.wav is empty: nothing to load
  await until(() => /could not/.test(state.status));
  const refused = /could not import s0031/.test(state.status) && state.project.library.length === libBefore && state.project.pads[state.cursor].sample === padBefore;
  const bigFolder = background && refused && browserView(state).rows.length === BIG && bigScreen.includes("s0031.wav") && bigScreen.includes(`31/${BIG}`);
  log.big = { background, refused, status: state.status, count: browserView(state).rows.length, cursor: browserView(state).cursor };
  press("7"); // B1: back to the user samples folder, on the folder that was opened
  await until(() => !browserView(state).loading);
  const backTo = browserView(state).rows[browserView(state).cursor]?.name;
  press("7", "7"); // to the top, then nothing above it
  const folderNav = backTo === "big" && browserView(state).folder === "USER";
  press("8", "8"); // INTERNAL and back to USER: the tree keeps its place
  moveTo(browserView(state).rows.findIndex((r) => r.name === "User samples"), () => browserView(state).cursor);
  press("enter");
  await until(() => !browserView(state).loading);
  moveTo(browserView(state).rows.findIndex((r) => r.name === "drums"), () => browserView(state).cursor);
  press("enter");
  await until(() => !browserView(state).loading);
  const drumRows = browserView(state).rows.map((r) => r.name);
  let importAif = !haveAiff;
  if (haveAiff) {
    moveTo(drumRows.indexOf("tone.aiff"), () => browserView(state).cursor);
    press("enter");
    await until(() => /imported|could not/.test(state.status), 8000);
    const file = resolve(PROJECT_ROOT, padFile());
    importAif = /^tone(-\d+)?\.wav$/.test(basename(file)) && file.startsWith(resolve(RECORD_DIR)) && existsSync(file) && state.project.pads[0].sample !== null;
    log.import = { status: state.status, file };
  }
  press("x"); // pad 2 becomes the target
  moveTo(drumRows.indexOf("my clap.wav"), () => browserView(state).cursor);
  press("enter");
  const userLoad = state.cursor === 1 && padFile() === join(USER_SAMPLES_DIR, "drums", "my clap.wav");
  press(";"); // SAMPLE SELECT again closes it
  const closed = state.mode === "sample" && !state.browsing;
  log.user = { previewOff, userTree, roots, folders, folderNav, drumRows, userLoad, closed };

  // ---- Project menu: Save Project through the name entry ----
  press("$"); // SHIFT+PAD 16
  const menu = state.mode === "project" && screen().includes("Load Project");
  press("right", "enter"); // Save Project
  const initial = nameEntryText(state);
  app.type("Q"); // typing over the untouched initial name replaces it, a capital too
  const replaced = nameEntryText(state) === "Q";
  press("ctrl+u");
  const cleared = nameEntryText(state) === "";
  app.type("abc");
  press("tab");
  pressControl(state, "b2"); // SHIFT+B2 clears
  const shiftClear = nameEntryText(state) === "";
  app.type("smoke beat 7=x");
  const typed = nameEntryText(state) === "smoke beat 7=x" && state.mode === "nameentry";
  pressControl(state, "b2"); // B2 erases the character at the cursor (the last)
  press("backspace");
  press("tab", "up"); // SHIFT + encoder: a capital
  const capital = nameEntryText(state) === "smoke beat 7A";
  press("delete"); // the character under the cursor (the encoder's new one)
  const nameScreen = screen();
  const nameEntry = initial === "Untitled" && replaced && cleared && shiftClear && typed && capital && nameEntryText(state) === "smoke beat 7" && nameScreen.includes("SAVE PROJECT");
  log.name = { initial, replaced, cleared, shiftClear, typed, capital, text: nameEntryText(state) };
  const before = assignments(state);
  press("enter"); // Do It
  if (projectView(state).page === "confirmReplace") press("9"); // a rerun replaces the last run's save
  const dir = join(LAYOUT.projectsDir, "smoke beat 7");
  const saved = state.mode === "project" && existsSync(join(dir, "project.json")) && existsSync(join(dir, "samples", "my clap.wav")) && state.project.name === "smoke beat 7";
  const afterSave = assignments(state);
  log.save = { status: state.status, dir };

  // ---- New Project behind a confirm: B1 cancels, B3 clears ----
  moveTo(2, () => projectView(state).cursor);
  press("enter");
  const confirm = projectView(state).page === "confirmNew";
  press("7");
  const cancelled = projectView(state).page === "menu" && state.project.name === "smoke beat 7";
  press("enter", "9");
  const newProject = confirm && cancelled && state.mode === "sample" && state.project.pads.every((p) => !p.sample) && state.project.name === "Untitled";

  // ---- Load Project > User: the saved project comes back with the same pads ----
  press("$");
  moveTo(0, () => projectView(state).cursor);
  press("enter"); // Load Project
  moveTo(2, () => projectView(state).cursor);
  press("enter"); // User
  const userItems = projectView(state).items;
  moveTo(userItems.indexOf("smoke beat 7"), () => projectView(state).cursor);
  press("enter");
  const after = assignments(state);
  const samePads = after.every((p, i) => p === afterSave[i]);
  const sameFiles = before.every((p, i) => {
    const a = JSON.parse(p).sample;
    const b = JSON.parse(after[i]).sample;
    return a === b || (!!a && !!b && readFileSync(a).equals(readFileSync(b)));
  });
  const roundTrip = state.mode === "sample" && state.project.name === "smoke beat 7" && samePads && sameFiles && state.project.pads[1].sample !== null;
  log.load = { userItems, samePads, sameFiles, status: state.status };

  // ---- Demos, Kits (push: kit with sequences; B3: samples only) ----
  press("$");
  moveTo(0, () => projectView(state).cursor);
  press("enter");
  moveTo(0, () => projectView(state).cursor);
  press("enter"); // Demos
  const demos = projectView(state).items;
  press("enter");
  const demo = demos.includes("Starter Beat") && state.project.name === "Starter Beat" && state.project.sequences.filter((s) => s.events.length > 0).length >= 4;
  const seqs = JSON.stringify(state.project.sequences);
  press("$", "enter");
  moveTo(1, () => projectView(state).cursor);
  press("enter"); // Kits
  const kits = projectView(state).items;
  moveTo(kits.indexOf("Dusty Kit"), () => projectView(state).cursor);
  const kitScreen = screen();
  press("9"); // LOAD KIT
  const kitOnly =
    kitScreen.includes("LOAD KIT") && state.project.name === "Starter Beat" && JSON.stringify(state.project.sequences) === seqs && state.project.pads[0].filterType === "lpf2";
  press("ctrl+z");
  const kitUndo = state.project.pads[0].filterType === "off";
  press("$", "enter");
  moveTo(1, () => projectView(state).cursor);
  press("enter");
  moveTo(kits.indexOf("Basic Kit"), () => projectView(state).cursor);
  press("enter");
  const kitFull = state.project.name === "Basic Kit" && state.project.bpm === 120 && state.project.sequences.filter((s) => s.events.length > 0).length === 4;
  log.content = { demos, kits, demo, kitOnly, kitUndo, kitFull };
  link.stopAll();

  // ---- Many projects: Save As, the list, Rename (the open one), Duplicate, Delete to the trash ----
  const run = String(Date.now() % 1_000_000);
  const menuItem = (i: number) => {
    press("$");
    if (state.mode !== "project") press("$");
    while (projectView(state).page !== "menu") press("7");
    moveTo(i, () => projectView(state).cursor);
    press("enter");
  };
  const retype = (name: string) => {
    press("ctrl+u");
    app.type(name);
    press("enter");
  };
  press("$");
  const menuScreen = screen();
  const menuOrder = ["Load Project", "Save Project", "New Project", "Projects", "Save As", "Rename", "Duplicate", "Delete", "Storage"];
  const menuTail = projectView(state).items.join() === menuOrder.join() && menuScreen.includes("Load Project");
  press("7");
  const asName = `smoke as ${run}`;
  menuItem(4); // Save As
  const saveAsEntry = nameEntryText(state) !== null && screen().includes("SAVE AS");
  retype(asName);
  const asDir = join(LAYOUT.projectsDir, asName);
  const savedAs = saveAsEntry && existsSync(join(asDir, "project.json")) && currentName() === asName && state.project.name === asName;
  menuItem(4); // Save As refuses a taken name
  retype("smoke beat 7");
  const refusesClash = /not saved: .*already exists/.test(state.status) && currentName() === asName;
  log.saveAs = { savedAs, refusesClash, status: state.status };

  menuItem(3); // Projects: most recent first, the current one marked
  const listScreen = screen();
  const list = projectView(state);
  const projectList = list.page === "pick" && list.items[0] === asName && list.cursor === 0 && listScreen.includes(`${asName} •`) && /just now/.test(listScreen) && list.items.includes("smoke beat 7");
  log.list = { items: list.items.slice(0, 4), cursor: list.cursor };

  const renamed = `smoke renamed ${run}`;
  menuItem(5); // Rename: the cursor starts on the open project
  press("enter");
  const renameEntry = nameEntryText(state) === asName;
  retype(renamed);
  const libraryOk = state.project.library.every((e) => existsSync(resolve(PROJECT_ROOT, e.path)));
  const renameOpen =
    renameEntry && !existsSync(asDir) && existsSync(join(LAYOUT.projectsDir, renamed, "project.json")) && currentName() === renamed && state.project.name === renamed && libraryOk && projectView(state).page === "pick";
  log.rename = { renameEntry, current: currentName(), libraryOk, status: state.status };

  const copy = `${renamed} copy`;
  menuItem(6); // Duplicate
  moveTo(projectView(state).items.indexOf(renamed), () => projectView(state).cursor);
  press("enter");
  const dupEntry = nameEntryText(state) === copy;
  press("enter");
  const duplicate = dupEntry && existsSync(join(LAYOUT.projectsDir, copy, "project.json")) && existsSync(join(LAYOUT.projectsDir, renamed, "project.json")) && currentName() === renamed;

  menuItem(7); // Delete: push asks, only B3 moves it to the trash
  moveTo(projectView(state).items.indexOf(copy), () => projectView(state).cursor);
  press("enter");
  const asks = projectView(state).page === "confirmDelete" && screen().includes(`DELETE ${copy}?`);
  press("enter");
  const pushKeeps = projectView(state).page === "confirmDelete" && existsSync(join(LAYOUT.projectsDir, copy));
  press("9");
  const trashed = join(LAYOUT.projectsDir, ".trash");
  const inTrash = [copy, `${copy} (2)`, `${copy} (3)`].some((n) => existsSync(join(trashed, n, "project.json")));
  const deleteTrash = asks && pushKeeps && inTrash && !existsSync(join(LAYOUT.projectsDir, copy)) && !projectView(state).items.includes(copy) && currentName() === renamed;
  log.manage = { dupEntry, duplicate, asks, pushKeeps, inTrash, status: state.status };

  // ---- Storage: the folders in use; a sample folder added applies at once, the projects folder at restart ----
  menuItem(8);
  const storeScreen = screen();
  const storageTmp = tempDir("term-mpc-smoke-storage-");
  const extra = join(storageTmp, `term-mpc-smoke-extra-${run}`);
  mkdirSync(extra, { recursive: true });
  copyFileSync(join(SAMPLE_DIR, "snare.wav"), join(extra, "extra snare.wav"));
  moveTo(projectView(state).items.indexOf("add"), () => projectView(state).cursor);
  press("enter");
  const pathEntry = nameEntryText(state) === "~/" && screen().includes("ADD SAMPLE FOLDER");
  retype(extra);
  const configText = () => (existsSync(CONFIG.file) ? readFileSync(CONFIG.file, "utf8") : "");
  // TERM_MPC_SAMPLES_DIR (set for every smoke run) wins: written to the file, not applied.
  const envWins = CONFIG.sampleDirs.source !== "env" || (/still wins/.test(state.status) && !sampleDirs().includes(extra) && configText().includes(JSON.stringify(extra)));
  // Without it, the folder applies at once.
  CONFIG.sampleDirs = { value: sampleDirs(), source: "file" };
  moveTo(projectView(state).items.indexOf("add"), () => projectView(state).cursor);
  press("enter");
  retype(extra);
  const added = envWins && sampleDirs().includes(extra) && configText().includes(JSON.stringify(extra));
  press(";"); // the browser's USER tree shows it as a root
  if (browserView(state).tree !== "user") press("8");
  for (let i = 0; i < 6 && browserView(state).folder !== "USER"; i++) press("7");
  const userRoots = browserView(state).rows.map((r) => r.name);
  const shownRoot = userRoots.includes(`User samples (term-mpc-smoke-extra-${run})`);
  press(";");
  menuItem(8);
  moveTo(projectView(state).items.lastIndexOf("samples"), () => projectView(state).cursor);
  const removeShown = screen().includes("REMOVE");
  press("8"); // B2 REMOVE
  const removed = !sampleDirs().includes(extra) && existsSync(join(extra, "extra snare.wav"));
  // The projects folder: refused while TERM_MPC_PROJECTS_DIR sets it; otherwise every project is copied, checked and used at once.
  const before2 = LAYOUT.projectsDir;
  const later = join(storageTmp, `term-mpc-smoke-later-${run}`);
  const moveTo2 = () => {
    moveTo(0, () => projectView(state).cursor);
    press("enter");
    retype(later);
  };
  moveTo2();
  const envRefused = CONFIG.projectsDir.source !== "env" || (/TERM_MPC_PROJECTS_DIR/.test(state.status) && LAYOUT.projectsDir === before2 && !existsSync(later));
  CONFIG.projectsDir = { value: before2, source: "default" };
  menuItem(8);
  moveTo2();
  const restart =
    envRefused &&
    configText().includes(JSON.stringify(later)) &&
    LAYOUT.projectsDir === later &&
    existsSync(join(later, renamed, "project.json")) &&
    existsSync(join(before2, renamed, "project.json")) &&
    existsSync(join(later, ".trash")) &&
    /in use; the originals stay/.test(state.status);
  menuItem(8);
  moveTo(0, () => projectView(state).cursor);
  press("enter");
  retype(join(later, "inside"));
  const nested = /not moved: .*inside/.test(state.status) && LAYOUT.projectsDir === later;
  log.move = { envRefused, restart, nested, status: state.status };
  // Later checks (RESET DATA) use the folder TERM_MPC_PROJECTS_DIR names.
  LAYOUT.projectsDir = before2;
  CONFIG.projectsDir = { value: before2, source: "env" };
  const storage =
    storeScreen.includes("STORAGE") && storeScreen.includes("Projects") && storeScreen.includes("Samples 1") && pathEntry && added && shownRoot && removeShown && removed && restart && nested;
  log.storage = { pathEntry, added, shownRoot, userRoots, removeShown, removed, restart, file: CONFIG.file, status: state.status };
  press("7", "7");

  // ---- The current project's name is on screen in every mode ----
  press("f1");
  const shownName = renamed.slice(0, 12);
  const nameOnSample = screen().includes(shownName);
  press("f2");
  const nameOnSeq = screen().includes(shownName);
  press("f1");
  const projectName = nameOnSample && nameOnSeq;
  log.name2 = { nameOnSample, nameOnSeq };

  const result = {
    browser: opened && shown && browserLoad && closed,
    preview: preview && previewOff,
    userTree: userTree && userLoad,
    bigFolder,
    folderNav,
    importAif,
    nameEntry,
    projectMenu: menu && saved && newProject,
    roundTrip,
    content: demo && kitOnly && kitUndo && kitFull,
    projectMenuOrder: menuTail,
    saveAs: savedAs && refusesClash,
    projectList,
    renameOpen,
    duplicate,
    deleteTrash,
    storage,
    projectName,
  };
  if (!Object.values(result).every(Boolean)) console.log("projects:", JSON.stringify(log));
  return result;
}
