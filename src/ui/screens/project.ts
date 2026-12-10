// SHIFT+PAD 16: the Project menu. Load Project (Demos, Kits, User), Save
// Project under a typed name, New Project behind a B3 confirm.
import { text, type Frame, type Rect } from "tui";
import { WORKING, safeName } from "../../projects.ts";
import { shownPath } from "../ctx.ts";
import { pushUndo } from "../edit.ts";
import { openNameEntry } from "../nameentry.ts";
import {
  LAYOUT,
  contentList,
  currentName,
  kitSamples,
  loadContent,
  loadUser,
  overrideFile,
  projectExists,
  saveAs,
  startNew,
  userProjects,
} from "../session.ts";
import { C, type State } from "../state.ts";
import { setScreen } from "./index.ts";
import { offerGuide } from "../guide.ts";
import { boxFor } from "./sample.ts";
import type { ButtonDef, Screen } from "./types.ts";

type Page = "menu" | "categories" | "items" | "confirmNew" | "confirmReplace";
type Category = "demos" | "kits" | "user";

const MENU = ["Load Project", "Save Project", "New Project"];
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
  /** The name waiting on a replace confirm. */
  pending: string;
}

const menus = new WeakMap<State, Menu>();

function menuOf(state: State): Menu {
  let m = menus.get(state);
  if (!m) {
    m = { page: "menu", menu: 0, cat: 0, items: [], item: 0, pending: "" };
    menus.set(state, m);
  }
  return m;
}

/** The Project menu as shown now (for tests). */
export function projectView(state: State): { page: Page; items: string[]; cursor: number } {
  const m = menuOf(state);
  const items = m.page === "menu" ? MENU : m.page === "categories" ? CATEGORIES.map((c) => c[1]) : m.page === "items" ? m.items : [];
  const cursor = m.page === "menu" ? m.menu : m.page === "categories" ? m.cat : m.item;
  return { page: m.page, items, cursor };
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
  else if (m.page === "items") m.item = step(m.item, m.items.length);
}

function push(state: State): void {
  const m = menuOf(state);
  if (m.page === "menu") {
    if (m.menu === 0) m.page = "categories";
    else if (m.menu === 1) askName(state);
    else {
      m.page = "confirmNew";
      state.status = "NEW PROJECT: B3 clears the current project · B1 cancels";
    }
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
      if (projectExists(name) && safeName(name) !== currentName()) {
        m.pending = name;
        m.page = "confirmReplace";
        s.status = `${safeName(name)} exists: B3 replaces it · B1 cancels`;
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
    state.status = `saved project ${safeName(name)} → ${shownPath(dir)}/`;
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
}

function back(state: State): void {
  const m = menuOf(state);
  if (m.page === "items") m.page = "categories";
  else if (m.page === "confirmReplace") {
    m.page = "menu";
    state.status = "save cancelled";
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
  if (m.page === "confirmNew" || m.page === "confirmReplace") {
    line(m.page === "confirmNew" ? "NEW PROJECT" : `REPLACE ${safeName(m.pending)}?`, { fg: C.accent, bold: true });
    line(m.page === "confirmNew" ? "Clears the current project and starts an empty one." : "A saved project has this name; saving replaces it.", { fg: C.text });
    line("B3 DO IT · B1 CANCEL", { fg: C.muted });
    return;
  }
  const { items, cursor } = projectView(state);
  const heading = m.page === "menu" ? "" : m.page === "categories" ? "LOAD PROJECT" : `LOAD PROJECT › ${CATEGORIES[m.cat][1].toUpperCase()}`;
  if (heading) line(heading, { fg: C.accent, bold: true });
  const footer = 1;
  const rows = Math.max(1, bottom - y - footer);
  if (items.length === 0) line("(nothing here yet)", { fg: C.muted });
  const start = Math.max(0, Math.min(cursor - Math.floor(rows / 2), items.length - rows));
  for (let i = 0; i < rows && start + i < items.length; i++) {
    const at = start + i;
    const mark = m.page === "items" && category(m) === "user" && items[at] === currentName() ? " •" : "";
    const selected = at === cursor;
    line(`${selected ? "▸" : " "} ${items[at]}${mark}`, selected ? { fg: "#000000", bg: C.accent, bold: true } : { fg: C.text });
  }
  const file = overrideFile();
  y = bottom - 1;
  line(file ? `auto-saves to ${shownPath(file)}` : currentName() === WORKING ? "unsaved: auto-saved until Save Project names it" : `auto-saves to ${shownPath(LAYOUT.projectsDir)}/${currentName()}/`, { fg: C.faint });
}

function buttons(state: State): (ButtonDef | null)[] {
  const m = menuOf(state);
  const backBtn: ButtonDef = { label: m.page.startsWith("confirm") ? "CANCEL" : "BACK", press: () => back(state) };
  if (m.page === "confirmNew" || m.page === "confirmReplace") return [backBtn, null, { label: "DO IT", press: () => doIt(state) }];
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
    enter: (state) => {
      const m = menuOf(state);
      m.page = "menu";
      m.menu = 0;
      state.status = "PROJECT: turn the encoder, push to choose";
    },
  };
}
