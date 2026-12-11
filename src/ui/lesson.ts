// Runs the lessons: which one is followed, which steps the app shows were
// done (marked once, in any order), Skip and Back, the ctrl+g menu, and
// starting a lesson in a new project without losing the one that was open.
import { type Frame, type Key, center, drawBox, paint, text } from "tui";
import type { History, Project } from "../model.ts";
import { WORKING } from "../projects.ts";
import { LESSONS } from "./lessons/index.ts";
import { BACK_KEY, SKIP_KEY, type Ctx, type Lesson, type Step } from "./lessons/types.ts";
import { keyLabel, BY_ID } from "./bindings.ts";
import { currentName, projectExists, saveAppSettings, saveAs, startNew } from "./session.ts";
import { C, type State } from "./state.ts";

export { BACK_KEY, SKIP_KEY };
export const navHint = () => `${keyLabel(BY_ID.get("guide")?.keys[0] ?? "")} menu ${keyLabel(SKIP_KEY)} skip ${keyLabel(BACK_KEY)} back`;

export function lessonById(id: string): Lesson {
  return LESSONS.find((l) => l.id === id) ?? LESSONS[0];
}

export function activeLesson(state: State): Lesson {
  return lessonById(state.guide.lesson ?? LESSONS[0].id);
}

/** The history object of the project the lesson's baseline belongs to: a new one means another project was opened. */
const histories = new WeakMap<State, History>();

function ctxOf(state: State): Ctx {
  const g = state.guide;
  return {
    base: g.base ?? state.project,
    at: (id) => g.snaps[id] ?? null,
    marked: (id) => g.marks[id] !== undefined,
    home: g.home,
  };
}

function print(state: State): string {
  return JSON.stringify([state.project, state.mode, state.curSeq, state.cursor, state.bank, currentName(), state.guide.exported]);
}

export interface LessonView {
  lesson: Lesson;
  steps: Step[];
  /** The step to do now, or -1 when all are marked. */
  at: number;
}

/** Marks every step the app shows was done, in any order; re-baselines when another project was opened. */
export function syncLesson(state: State): LessonView {
  const g = state.guide;
  const lesson = activeLesson(state);
  if (!g.base || histories.get(state) !== state.history) {
    g.base = structuredClone(state.project);
    histories.set(state, state.history);
  }
  const ctx = ctxOf(state);
  let steps = lesson.steps(state);
  for (let changed = true; changed; ) {
    changed = false;
    for (const s of steps) {
      if (g.marks[s.id]) continue;
      if (g.hold?.id === s.id) {
        if (print(state) === g.hold.print) continue;
        g.hold = null;
      }
      if (s.done(state, ctx)) {
        g.marks[s.id] = "done";
        g.snaps[s.id] = structuredClone(state.project);
        changed = true;
      }
    }
    if (changed) steps = lesson.steps(state);
  }
  const at = steps.findIndex((s) => !g.marks[s.id]);
  if (at < 0 && g.lesson && !g.done.includes(lesson.id)) {
    g.done.push(lesson.id);
    try {
      saveAppSettings(state);
    } catch {
      /* the mark is kept for this session */
    }
  }
  return { lesson, steps, at };
}

/** ctrl+n: the current step is skipped. */
export function skipStep(state: State): void {
  const { steps, at } = syncLesson(state);
  if (at < 0) {
    state.status = "every step is done · ^G picks another lesson";
    return;
  }
  state.guide.marks[steps[at].id] = "skip";
  state.guide.snaps[steps[at].id] = structuredClone(state.project);
  state.guide.hold = null;
  const next = syncLesson(state);
  state.status = `skipped: ${steps[at].title}${next.at >= 0 ? ` · now: ${next.steps[next.at].title}` : ""}`;
}

/** ctrl+b: the last marked step before the current one opens again, and stays open until something changes. */
export function backStep(state: State): void {
  const { steps, at } = syncLesson(state);
  let p = (at < 0 ? steps.length : at) - 1;
  while (p >= 0 && !state.guide.marks[steps[p].id]) p--;
  if (p < 0) {
    state.status = "this is the first step";
    return;
  }
  const id = steps[p].id;
  delete state.guide.marks[id];
  delete state.guide.snaps[id];
  state.guide.hold = { id, print: print(state) };
  state.status = `back to step ${p + 1}: ${steps[p].title}`;
}

/** Starts lesson `id` in the project open now. */
export function beginLesson(state: State, id: string): void {
  const g = state.guide;
  const lesson = lessonById(id);
  lesson.setup?.(state);
  g.lesson = lesson.id;
  g.marks = {};
  g.snaps = {};
  g.hold = null;
  g.exported = null;
  g.base = structuredClone(state.project);
  histories.set(state, state.history);
  g.home = currentName();
  g.open = true;
  g.off = false;
  g.menu = { open: false, cursor: 0, confirm: null };
}

/** A free project name for unsaved work that a lesson moves away from. */
function keepName(): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? "Unsaved work" : `Unsaved work ${n}`;
    if (!projectExists(name)) return name;
  }
}

/** The open project, kept: saved where it lives, or (unsaved work) under a new name. Then a new empty project. Returns where it was kept. */
export function freshProject(state: State): string {
  let kept = currentName();
  if (kept === WORKING) {
    kept = keepName();
    saveAs(state, kept);
  }
  startNew(state);
  return kept;
}

/** Nothing on the pads, in the sequences or the song: a project to start a lesson in. */
export function blank(p: Project): boolean {
  return p.pads.every((pad) => pad.sample === null) && p.sequences.every((s) => s.events.length === 0) && p.song.length === 0;
}

// ---- the menu ----

type Item = { kind: "panel" | "skip" | "back" } | { kind: "lesson"; id: string };

function items(state: State): Item[] {
  const lessons: Item[] = LESSONS.map((l) => ({ kind: "lesson", id: l.id }));
  return state.guide.lesson ? [{ kind: "panel" }, { kind: "skip" }, { kind: "back" }, ...lessons] : lessons;
}

function finished(state: State): boolean {
  return state.guide.lesson !== null && syncLesson(state).at < 0;
}

export function openMenu(state: State): void {
  const list = items(state);
  const next = LESSONS.findIndex((l) => !state.guide.done.includes(l.id));
  const lessonAt = list.findIndex((i) => i.kind === "lesson");
  state.guide.menu = { open: true, cursor: state.guide.lesson && !finished(state) ? 0 : lessonAt + Math.max(0, next), confirm: null };
  state.status = "lessons: ↑↓ choose · ⏎ opens · esc closes";
}

export function closeMenu(state: State): void {
  state.guide.menu = { open: false, cursor: 0, confirm: null };
  if (state.status.startsWith("lessons: ")) state.status = "";
}

function choose(state: State): void {
  const g = state.guide;
  const item = items(state)[g.menu.cursor];
  if (!item) return;
  if (item.kind === "panel") {
    g.open = !g.open;
    g.off = !g.open;
    closeMenu(state);
    state.status = g.open ? `lesson shown · ${navHint()}` : "lesson hidden · ^G brings it back";
    return;
  }
  if (item.kind === "skip" || item.kind === "back") {
    closeMenu(state);
    g.open = true;
    g.off = false;
    if (item.kind === "skip") skipStep(state);
    else backStep(state);
    return;
  }
  const lesson = lessonById(item.id);
  if (item.id === g.lesson && !finished(state)) {
    closeMenu(state);
    g.open = true;
    g.off = false;
    state.status = `${lesson.title}: carrying on · ${navHint()}`;
    return;
  }
  if (!blank(state.project) && g.menu.confirm !== item.id) {
    g.menu.confirm = item.id;
    return;
  }
  let kept = "";
  if (!blank(state.project)) {
    try {
      kept = freshProject(state);
    } catch (err) {
      g.menu.confirm = null;
      state.status = `the lesson did not start: ${(err as Error).message}`;
      return;
    }
  }
  beginLesson(state, item.id);
  state.status = `${lesson.title}: ${kept ? `a new project; yours is kept as ${kept === WORKING ? "the unsaved work" : kept} · ` : ""}${navHint()}`;
}

const MOVE: Record<string, number> = { up: -1, down: 1, left: -1, right: 1, "-": -1, "=": 1 };

/** Keys while the menu is open. Returns false for a key it does not use: the menu closes and the key does its usual job. */
export function handleMenuKey(state: State, key: Key, id: string): boolean {
  const m = state.guide.menu;
  if (id === "escape" || id === "ctrl+g") {
    if (m.confirm && id === "escape") m.confirm = null;
    else closeMenu(state);
    return true;
  }
  const dir = MOVE[id] ?? (key.name === "char" ? MOVE[key.text] : undefined);
  if (dir !== undefined) {
    m.confirm = null;
    m.cursor = Math.max(0, Math.min(items(state).length - 1, m.cursor + dir));
    return true;
  }
  if (id === "enter") {
    choose(state);
    return true;
  }
  closeMenu(state);
  return false;
}

/** Breaks text into lines of at most `width` characters. */
export function wrap(s: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of s.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out;
}

export function menuLines(state: State, width: number): { text: string; style: Parameters<typeof text>[4] }[] {
  const g = state.guide;
  const out: { text: string; style: Parameters<typeof text>[4] }[] = [];
  const add = (s: string, style: Parameters<typeof text>[4] = { fg: C.text }) => out.push({ text: s.slice(0, width), style });
  if (g.lesson) {
    const { lesson, steps, at } = syncLesson(state);
    if (at < 0) add(`${lesson.title}: every step done`, { fg: C.play, bold: true });
    else {
      add(`Now: ${lesson.title} ${at + 1}/${steps.length} · ${steps[at].mode}: ${steps[at].title}`, { fg: C.accent, bold: true });
      for (const l of wrap(steps[at].say, width).slice(0, 3)) add(l);
      add(steps[at].line, { fg: C.selected });
    }
    add("");
  }
  if (g.menu.confirm) {
    const lesson = lessonById(g.menu.confirm);
    const unsaved = currentName() === WORKING;
    for (const l of wrap(
      `${lesson.title} starts in a new, empty project. ${unsaved ? `Your unsaved work is first saved as "${keepName()}"` : `Your project ${currentName()} is saved first and stays`} in PROJECT → Projects.`,
      width,
    ))
      add(l, { fg: C.text });
    add("");
    add("⏎ start the lesson · esc back", { fg: C.selected, bold: true });
    return out;
  }
  items(state).forEach((item, i) => {
    const sel = i === g.menu.cursor;
    const pre = sel ? "▸ " : "  ";
    const style = sel ? { fg: "#000000", bg: C.accent, bold: true } : { fg: C.text };
    if (item.kind === "panel") add(`${pre}${g.open ? "Hide" : "Show"} the lesson panel`, style);
    else if (item.kind === "skip") add(`${pre}Skip this step (${keyLabel(SKIP_KEY)})`, style);
    else if (item.kind === "back") {
      add(`${pre}Back one step (${keyLabel(BACK_KEY)})`, style);
      add("");
    } else {
      const n = LESSONS.findIndex((l) => l.id === item.id);
      const l = LESSONS[n];
      const mark = g.done.includes(l.id) ? "✓" : l.id === g.lesson ? "▸" : "·";
      add(`${pre}${mark} ${n + 1} ${l.title.padEnd(18)} ${l.learn}`, sel ? style : g.done.includes(l.id) ? { fg: C.play } : { fg: C.text });
    }
  });
  return out;
}

export function drawLessonMenu(state: State, frame: Frame): void {
  const width = Math.min(78, frame.rect.columns - 2);
  const lines = menuLines(state, width - 2);
  const box = center(frame.rect, width, Math.min(frame.rect.rows, lines.length + 3));
  paint(frame, box, { bg: C.bg });
  const inner = drawBox(frame.cells, box, {
    border: "double",
    style: frame.styles.style({ fg: C.accent }),
    title: " LESSONS ",
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
  lines.slice(0, inner.rows - 1).forEach((l, i) => text(frame, inner.x, inner.y + i, l.text, l.style, inner));
  text(frame, inner.x, inner.y + inner.rows - 1, "↑↓ choose · ⏎ open · esc closes", { fg: C.faint }, inner);
}
