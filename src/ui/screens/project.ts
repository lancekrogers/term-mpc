// SHIFT+PAD 16: the Project menu. The hardware's items first: Load Project
// (Demos, Kits, User), Save Project under a typed name, New Project behind a
// B3 confirm. Then, because a terminal has room for many projects: the
// project list (most recent first), Save As, Rename, Duplicate, Delete (into
// the projects folder's .trash, behind a B3 confirm) and Storage.
import { statSync } from "node:fs";
import { join } from "node:path";
import { text, type Frame, type Rect } from "tui";
import { ago } from "../../cli.ts";
import { describe } from "../../lock.ts";
import { PROJECT_FILE, WORKING, safeName } from "../../projects.ts";
import { shownPath } from "../ctx.ts";
import { pushUndo } from "../edit.ts";
import { openNameEntry } from "../nameentry.ts";
import {
  CONFIG,
  LAYOUT,
  contentList,
  currentName,
  kitSamples,
  loadContent,
  loadUser,
  duplicateSaved,
  overrideFile,
  projectExists,
  projectHeld,
  recentProjects,
  renameSaved,
  saveAs,
  saveCopyAs,
  startNew,
  trashSaved,
  userProjects,
} from "../session.ts";
import { drawStorage, storagePush, storageRemove, storageRows } from "./storage.ts";
import { C, type State } from "../state.ts";
import { setScreen } from "./index.ts";
import { offerGuide } from "../guide.ts";
import { boxFor } from "./sample.ts";
import type { ButtonDef, Screen } from "./types.ts";

type Page = "menu" | "categories" | "items" | "confirmNew" | "confirmReplace" | "pick" | "confirmDelete" | "storage";
type Category = "demos" | "kits" | "user";
/** What a push on the project list does. */
type Pick = "open" | "rename" | "duplicate" | "delete";

const MENU = ["Load Project", "Save Project", "New Project", "Projects", "Save As", "Rename", "Duplicate", "Delete", "Storage"];
const PICKS: Record<number, Pick> = { 3: "open", 5: "rename", 6: "duplicate", 7: "delete" };
const PICK_TITLE: Record<Pick, string> = { open: "PROJECTS", rename: "RENAME", duplicate: "DUPLICATE", delete: "DELETE" };
const CATEGORIES: [Category, string][] = [
  ["demos", "Demos"],
  ["kits", "Kits"],
  ["user", "User"],
];

interface Menu {
  page: Page;
  menu: number;
  cat: number;
  items: string[];
  item: number;
  /** The name waiting on a replace or delete confirm. */
  pending: string;
  pick: Pick;
  store: number;
}

const menus = new WeakMap<State, Menu>();

function menuOf(state: State): Menu {
  let m = menus.get(state);
  if (!m) {
    m = { page: "menu", menu: 0, cat: 0, items: [], item: 0, pending: "", pick: "open", store: 0 };
    menus.set(state, m);
  }
  return m;
}

/** The Project menu as shown now (for tests). */
export function projectView(state: State): { page: Page; items: string[]; cursor: number; pick: Pick } {
  const m = menuOf(state);
  const items = m.page === "menu" ? MENU : m.page === "categories" ? CATEGORIES.map((c) => c[1]) : m.page === "items" || m.page === "pick" ? m.items : m.page === "storage" ? storageRows().map((r) => r.kind) : [];
  const cursor = m.page === "menu" ? m.menu : m.page === "categories" ? m.cat : m.page === "storage" ? m.store : m.item;
  return { page: m.page, items, cursor, pick: m.pick };
}

const category = (m: Menu): Category => CATEGORIES[m.cat][0];

function listItems(m: Menu): string[] {
  const cat = category(m);
  return cat === "user" ? userProjects() : contentList(cat);
}

function move(state: State, dir: number): void {
  const m = menuOf(state);
  const step = (at: number, n: number) => Math.min(Math.max(0, n - 1), Math.max(0, at + dir));
  if (m.page === "menu") m.menu = step(m.menu, MENU.length);
  else if (m.page === "categories") m.cat = step(m.cat, CATEGORIES.length);
  else if (m.page === "items" || m.page === "pick") m.item = step(m.item, m.items.length);
  else if (m.page === "storage") m.store = step(m.store, storageRows().length);
}

/** The project list, most recent first, the cursor on the current project. */
function openPick(state: State, pick: Pick): void {
  const m = menuOf(state);
  m.pick = pick;
  m.items = recentProjects();
  m.item = Math.max(0, m.items.indexOf(currentName()));
  m.page = "pick";
  const how = { open: "push loads it", rename: "push renames it", duplicate: "push copies it", delete: "push picks it, then B3 confirms" }[pick];
  state.status = m.items.length ? `${PICK_TITLE[pick]}: ${how} · B1 back` : "no saved projects yet: Save Project names this one";
}

function refreshPick(m: Menu, select?: string): void {
  m.items = recentProjects();
  const at = select ? m.items.indexOf(select) : -1;
  m.item = at >= 0 ? at : Math.min(m.item, Math.max(0, m.items.length - 1));
}

function pickPush(state: State): void {
  const m = menuOf(state);
  const name = m.items[m.item];
  if (!name) return;
  const held = projectHeld(name);
  if (held && m.pick !== "duplicate") {
    state.status = `${name} is open in ${describe(held)}`;
    return;
  }
  if (m.pick === "open") {
    if (!loadUser(state, name)) {
      state.status = `could not read ${name}`;
      return;
    }
    m.page = "menu";
    setScreen(state, "sample");
    state.status = `loaded project ${name}`;
  } else if (m.pick === "delete") {
    m.pending = name;
    m.page = "confirmDelete";
    state.status = `DELETE ${name}: B3 moves it to the trash · B1 cancels`;
  } else {
    const rename = m.pick === "rename";
    openNameEntry(state, {
      title: `${rename ? "RENAME" : "DUPLICATE"} ${name}`,
      initial: rename ? name : `${name} copy`,
      hint: `in ${shownPath(LAYOUT.projectsDir)}/`,
      onDone: (s, typed) => {
        try {
          const folder = rename ? renameSaved(s, name, typed) : duplicateSaved(s, name, typed);
          refreshPick(m, folder);
          s.status = rename ? `renamed ${name} → ${folder}` : `copied ${name} → ${folder}`;
        } catch (err) {
          s.status = `${rename ? "not renamed" : "not copied"}: ${(err as Error).message}`;
        }
      },
    });
  }
}

function askSaveAs(state: State): void {
  openNameEntry(state, {
    title: "SAVE AS",
    initial: state.project.name,
    hint: `a copy in ${shownPath(LAYOUT.projectsDir)}/, which becomes the current project`,
    onDone: (s, name) => {
      try {
        const dir = saveCopyAs(s, name);
        s.status = `saved as ${currentName()} → ${shownPath(dir)}/ (now the current project)`;
      } catch (err) {
        s.status = `not saved: ${(err as Error).message}`;
      }
    },
  });
}

function push(state: State): void {
  const m = menuOf(state);
  if (m.page === "menu") {
    if (m.menu === 0) m.page = "categories";
    else if (m.menu === 1) askName(state);
    else if (m.menu === 2) {
      m.page = "confirmNew";
      state.status = "NEW PROJECT: B3 clears the current project · B1 cancels";
    } else if (PICKS[m.menu]) openPick(state, PICKS[m.menu]);
    else if (m.menu === 4) askSaveAs(state);
    else {
      m.page = "storage";
      m.store = 0;
      state.status = "STORAGE: push changes a folder (projects are copied over) · B2 removes a sample folder · B1 back";
    }
    return;
  }
  if (m.page === "pick") return pickPush(state);
  if (m.page === "storage") return storagePush(state, storageRows()[m.store]);
  // Only B3 moves a project to the trash.
  if (m.page === "confirmDelete") {
    state.status = `DELETE ${m.pending}: B3 moves it to the trash · B1 cancels`;
    return;
  }
  if (m.page === "categories") {
    m.items = listItems(m);
    m.item = Math.max(0, m.items.indexOf(currentName()));
    if (category(m) !== "user") m.item = 0;
    m.page = "items";
    state.status = m.items.length ? `${CATEGORIES[m.cat][1]}: push loads${category(m) === "kits" ? " with sequences · B3 kit only" : ""}` : `no ${CATEGORIES[m.cat][1].toLowerCase()} projects yet`;
    return;
  }
  if (m.page === "items") openItem(state);
  // As on the hardware, only B3 clears the project: a second push must not.
  else if (m.page === "confirmNew") state.status = "NEW PROJECT: B3 clears the current project · B1 cancels";
  else if (m.page === "confirmReplace") doIt(state);
}

function openItem(state: State): void {
  const m = menuOf(state);
  const name = m.items[m.item];
  if (!name) return;
  const cat = category(m);
  const held = cat === "user" ? projectHeld(name) : null;
  if (held) {
    state.status = `${name} is open in ${describe(held)}`;
    return;
  }
  const ok = cat === "user" ? loadUser(state, name) : loadContent(state, cat, name);
  if (!ok) {
    state.status = `could not read ${name}`;
    return;
  }
  m.page = "menu";
  setScreen(state, "sample");
  state.status = cat === "user" ? `loaded project ${name}` : `loaded ${cat === "kits" ? "kit" : "demo"} ${name} as a new project`;
}

function loadKitOnly(state: State): void {
  const m = menuOf(state);
  const name = m.items[m.item];
  if (!name || category(m) !== "kits") return;
  const next = kitSamples(state, name);
  if (!next) {
    state.status = `could not read ${name}`;
    return;
  }
  pushUndo(state);
  state.project = next;
  m.page = "menu";
  setScreen(state, "sample");
  state.status = `kit ${name} loaded (samples only, sequences kept)`;
}

function askName(state: State): void {
  const m = menuOf(state);
  openNameEntry(state, {
    title: "SAVE PROJECT",
    initial: state.project.name,
    hint: `into ${shownPath(LAYOUT.projectsDir)}/`,
    onDone: (s, name) => {
      if (!safeName(name)) {
        s.status = "that name has no letters or digits";
        return;
      }
      const existing = projectExists(name);
      if (existing && existing !== currentName()) {
        m.pending = name;
        m.page = "confirmReplace";
        s.status = `${existing} exists: B3 replaces it · B1 cancels`;
        return;
      }
      save(s, name);
    },
  });
}

function save(state: State, name: string): void {
  const m = menuOf(state);
  m.page = "menu";
  try {
    const dir = saveAs(state, name);
    state.status = `saved project ${currentName()} → ${shownPath(dir)}/`;
  } catch (err) {
    state.status = `could not save: ${(err as Error).message}`;
  }
}

function doIt(state: State): void {
  const m = menuOf(state);
  if (m.page === "confirmNew") {
    startNew(state);
    m.page = "menu";
    setScreen(state, "sample");
    state.status = `new project · ${offerGuide(state)}`;
  } else if (m.page === "confirmReplace") save(state, m.pending);
  else if (m.page === "confirmDelete") {
    const name = m.pending;
    const was = currentName();
    try {
      const dest = trashSaved(state, name);
      refreshPick(m);
      m.page = "pick";
      state.status = `${name} moved to ${shownPath(dest)}${was === name ? ` · now on ${currentName() === WORKING ? "unsaved work" : currentName()}` : ""}`;
    } catch (err) {
      m.page = "pick";
      state.status = `not deleted: ${(err as Error).message}`;
    }
  }
}

function back(state: State): void {
  const m = menuOf(state);
  if (m.page === "items") m.page = "categories";
  else if (m.page === "confirmReplace") {
    m.page = "menu";
    state.status = "save cancelled";
  } else if (m.page === "confirmDelete") {
    m.page = "pick";
    state.status = "delete cancelled";
  } else if (m.page !== "menu") m.page = "menu";
  else setScreen(state, "sample");
}



function draw(state: State, frame: Frame, rect: Rect): void {
  const m = menuOf(state);
  const inside = boxFor(state, frame, rect, `PROJECT · ${state.project.name}`);
  const x = inside.x + 1;
  const width = Math.max(1, inside.columns - 2);
  let y = inside.y;
  const bottom = inside.y + inside.rows;
  const line = (s: string, style: Parameters<typeof text>[4]) => {
    if (y < bottom) text(frame, x, y++, s.slice(0, width), style, inside);
  };
  if (m.page === "confirmNew" || m.page === "confirmReplace" || m.page === "confirmDelete") {
    const [head, body] =
      m.page === "confirmNew"
        ? ["NEW PROJECT", "Clears the current project and starts an empty one."]
        : m.page === "confirmReplace"
          ? [`REPLACE ${projectExists(m.pending) ?? safeName(m.pending)}?`, "A saved project has this name; saving replaces it."]
          : [`DELETE ${m.pending}?`, `Moves it to ${shownPath(LAYOUT.projectsDir)}/.trash/ (nothing is erased).`];
    line(head, { fg: C.accent, bold: true });
    line(body, { fg: C.text });
    line("B3 DO IT · B1 CANCEL", { fg: C.muted });
    return;
  }
  if (m.page === "storage") return drawStorage(frame, inside, m.store);
  const { items, cursor } = projectView(state);
  const heading = m.page === "menu" ? "" : m.page === "pick" ? `${PICK_TITLE[m.pick]} · most recent first` : m.page === "categories" ? "LOAD PROJECT" : `LOAD PROJECT › ${CATEGORIES[m.cat][1].toUpperCase()}`;
  if (heading) line(heading, { fg: C.accent, bold: true });
  const footer = 1;
  const rows = Math.max(1, bottom - y - footer);
  if (items.length === 0) line("(nothing here yet)", { fg: C.muted });
  const start = Math.max(0, Math.min(cursor - Math.floor(rows / 2), items.length - rows));
  for (let i = 0; i < rows && start + i < items.length; i++) {
    const at = start + i;
    const mark = (m.page === "pick" || (m.page === "items" && category(m) === "user")) && items[at] === currentName() ? " •" : "";
    const selected = at === cursor;
    let row = `${selected ? "▸" : " "} ${items[at]}${mark}`;
    if (m.page === "pick") {
      const when = modified(items[at]);
      if (when && row.length + when.length + 2 <= width) row = row.padEnd(width - when.length) + when;
    }
    line(row, selected ? { fg: "#000000", bg: C.accent, bold: true } : { fg: C.text });
  }
  const file = overrideFile();
  y = bottom - 1;
  const saves = CONFIG.autoSave.value ? "auto-saves" : "saves on ctrl+s and quit";
  line(file ? `${saves} to ${shownPath(file)}` : currentName() === WORKING ? `unsaved: ${saves} until Save Project names it` : `${saves} to ${shownPath(LAYOUT.projectsDir)}/${currentName()}/`, { fg: C.faint });
}

function modified(name: string): string {
  try {
    return ago(statSync(join(LAYOUT.projectsDir, name, PROJECT_FILE)).mtimeMs, Date.now());
  } catch {
    return "";
  }
}

function buttons(state: State): (ButtonDef | null)[] {
  const m = menuOf(state);
  const backBtn: ButtonDef = { label: m.page.startsWith("confirm") ? "CANCEL" : "BACK", press: () => back(state) };
  if (m.page === "confirmNew" || m.page === "confirmReplace" || m.page === "confirmDelete") return [backBtn, null, { label: "DO IT", press: () => doIt(state) }];
  if (m.page === "storage" && storageRows()[m.store]?.kind === "samples") return [backBtn, { label: "REMOVE", press: () => storageRemove(state, storageRows()[m.store]) }, null];
  if (m.page === "items" && category(m) === "kits") return [backBtn, null, { label: "LOAD KIT", press: () => loadKitOnly(state) }];
  return [backBtn, null, null];
}

/** A function (hoisted) rather than a const: the screen registry and this file import each other. */
export function projectScreen(): Screen {
  return {
    id: "project",
    title: "PROJECT",
    draw,
    buttons,
    encoder: { label: "browse", turn: (state, dir) => move(state, dir) },
    push: { label: "select", press: push },
    minusPlus: { label: "browse", press: (state, dir) => move(state, -dir) },
    list: (state) => {
      const m = menuOf(state);
      if (!["menu", "categories", "items", "pick", "storage"].includes(m.page)) return null;
      const index = m.page === "menu" ? m.menu : m.page === "categories" ? m.cat : m.page === "storage" ? m.store : m.item;
      return { index, move: (dir) => move(state, dir) };
    },
    enter: (state) => {
      const m = menuOf(state);
      m.page = "menu";
      m.menu = 0;
      state.status = "PROJECT: turn the encoder, push to choose";
    },
  };
}
