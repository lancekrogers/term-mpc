// The first-song guide, lesson 1: the hardware's own workflow (sounds on pads
// in SAMPLE, a pattern in SEQ, a sample of your own, another pattern, chain
// them in Song, export, save) as seven steps, each tagged with the mode it
// happens in and marked done from the project itself, so it moves on by
// itself. This file also draws every lesson: on the panel under the transport
// buttons, in the compact console on the button row and one row of the
// screen. No key goes to a lesson but ^G (the menu), ^N (skip) and ^B (back).
import { text, type Frame, type Rect } from "tui";
import { basename } from "node:path";
import { BY_ID, keyLabel } from "./bindings.ts";
import { WORKING } from "../projects.ts";
import { currentName } from "./session.ts";
import { C, type State } from "./state.ts";
import { LESSONS } from "./lessons/index.ts";
import { activeLesson, beginLesson, closeMenu, navHint, openMenu, syncLesson, wrap, type LessonView } from "./lesson.ts";

export interface GuideStep {
  id: "sounds" | "beat" | "take" | "second" | "song" | "export" | "save";
  /** The mode the step happens in. */
  mode: "SAMPLE" | "SEQ" | "SAMPLE REC" | "SONG" | "PROJECT";
  /** Short enough for the panel: at most 23 characters. */
  title: string;
  /** The keys, a line each, for the panel: at most 25 characters each, four lines at most. */
  how: string[];
  /** The same keys on one line for the compact console: at most 62 characters. */
  line: string;
  done: boolean;
}

const PAD_KEYS = "zxcvasdfqwer1234";
const key = (id: string, i = 0) => keyLabel(BY_ID.get(id)?.keys[i] ?? "");
const shiftKey = (id: string) => keyLabel(BY_ID.get(id)?.shiftKeys?.[0] ?? "");

/** The key that picks sequence `seq` on the pads (SEQ and SONG), with the bank jump first when it is in another bank. */
function seqKey(state: State, seq: number): string {
  const bank = Math.floor(seq / 16);
  const pad = PAD_KEYS[seq % 16];
  return bank === state.bank ? pad : `${key("padbank")} ${PAD_KEYS[bank]}, ${pad}`;
}

/** A pad sample recorded here (a take, a recall or a resample) rather than loaded. */
const TAKE = /^(rec|recall|resample)-/;

const withEvents = (state: State) => state.project.sequences.flatMap((s, i) => (s.events.length > 0 ? [i] : []));

export function guideSteps(state: State): GuideStep[] {
  const p = state.project;
  const used = withEvents(state);
  const seqK = key("seq", 1);
  const recK = key("seqrecord", 1);
  const projK = shiftKey("pad16");
  const songK = shiftKey("pad12");
  const push = key("encoder");
  const [b1, b2, b3] = [key("b1"), key("b2"), key("b3")];
  const beatSeq = used[0] ?? state.curSeq;
  const next = p.sequences.findIndex((s, i) => s.events.length === 0 && i !== beatSeq);
  const [a, b] = [used[0] ?? 0, used[1] ?? Math.max(0, next)];
  const bankPads = p.pads.slice(state.bank * 16, state.bank * 16 + 16);
  const free = bankPads.findIndex((pad) => pad.sample === null);
  const target = free >= 0 ? free : 15;
  const taken = p.pads.some((pad) => {
    const path = p.library.find((e) => e.id === pad.sample)?.path;
    return !!path && TAKE.test(basename(path));
  });
  return [
    {
      id: "sounds",
      mode: "SAMPLE",
      title: "Sounds on the pads",
      how: [`${projK} PROJECT (⇧PAD 16)`, `${push} Load Project`, `→ Kits ${push}, ${b3} LOAD KIT`, `(or ${key("sampleselect")} loads one sample)`],
      line: `${projK} PROJECT · ${push} Load Project · → Kits ${push} · ${b3} LOAD KIT`,
      done: p.pads.some((pad) => pad.sample !== null),
    },
    {
      id: "beat",
      mode: "SEQ",
      title: `A beat in SEQ ${beatSeq + 1}`,
      how: [`${seqK} SEQ, ${recK} arms REC`, "space plays + records", "tap pads: z x c v …", ". stops"],
      line: `${seqK} SEQ · ${recK} arm · space · tap pads z x c v · . stop`,
      done: used.length >= 1,
    },
    {
      id: "take",
      mode: "SAMPLE REC",
      title: "Record a sample",
      how: [`${key("samplerecord", 1)} SAMPLE REC, y/h source`, "tap a pad; tap it to stop", `no mic? ${shiftKey("pad11")} then ${PAD_KEYS[target]}:`, `SEQ ${state.curSeq + 1} resampled to pad ${target + 1}`],
      line: `${key("samplerecord", 1)} SAMPLE REC: tap a pad, tap to stop · or ${shiftKey("pad11")} ${PAD_KEYS[target]} resamples`,
      done: taken,
    },
    {
      id: "second",
      mode: "SEQ",
      title: "A second sequence",
      how: [`${seqK} SEQ`, `${seqKey(state, b)} picks SEQ ${b + 1}`, `${recK} · space · tap pads`, ". stops"],
      line: `${seqK} SEQ · ${seqKey(state, b)} picks SEQ ${b + 1} · ${recK} · space · pads · . stop`,
      done: used.length >= 2,
    },
    {
      id: "song",
      mode: "SONG",
      title: "Chain them in SONG",
      how: [`${songK} SONG (⇧PAD 12)`, `${seqKey(state, a)} then ${b3}: SEQ ${a + 1}`, `${seqKey(state, b)} then ${b3}: SEQ ${b + 1}`, `${key("play")} plays the song`],
      line: `${songK} SONG · ${seqKey(state, a)} ${b3} adds SEQ ${a + 1} · ${seqKey(state, b)} ${b3} adds SEQ ${b + 1} · ${key("play")} plays`,
      done: p.song.length >= 2,
    },
    {
      id: "export",
      mode: "SONG",
      title: "Export a mixdown",
      how: [`in SONG: ${b1} EXPORT`, `${b2} AUDIO, type a name`, `${push} writes the WAV`],
      line: `in SONG: ${b1} EXPORT · ${b2} AUDIO · type a name · ${push}`,
      done: state.guide.exported !== null,
    },
    {
      id: "save",
      mode: "PROJECT",
      title: "Save the project",
      how: [`${projK} PROJECT,`, `→ Save Project ${push}`, `type a name, ${push} saves`],
      line: `${projK} PROJECT · → Save Project ${push} · type a name · ${push}`,
      done: currentName() !== WORKING,
    },
  ];
}

/** The step to do now (index), or -1 when all are done. */
export function guideCurrent(steps: GuideStep[]): number {
  return steps.findIndex((s) => !s.done);
}

/** Nothing on the pads, in the sequences or the song: a project to start a song in. */
export function projectEmpty(state: State): boolean {
  const p = state.project;
  return p.pads.every((pad) => pad.sample === null) && p.sequences.every((s) => s.events.length === 0) && p.song.length === 0;
}

const GUIDE_KEY = () => key("guide");

/** An empty project opens the first-song guide, unless it was closed or another lesson is under way; then the status line mentions it. Returns the status hint. */
export function offerGuide(state: State): string {
  if (!projectEmpty(state)) return "";
  if (state.guide.off) return `${GUIDE_KEY()} opens the lessons`;
  const g = state.guide;
  if (g.lesson && g.lesson !== "first-song" && syncLesson(state).at >= 0) {
    g.open = true;
    return `the ${activeLesson(state).title} lesson is open · ${GUIDE_KEY()} lessons`;
  }
  beginLesson(state, "first-song");
  return `the first-song guide is open · ${GUIDE_KEY()} lessons`;
}

/** ^G: the lesson menu opens, or closes. */
export function toggleGuide(state: State): void {
  if (state.guide.menu.open) closeMenu(state);
  else openMenu(state);
}

function finished(state: State): string[] {
  const name = currentName() === WORKING ? "" : state.project.name;
  return ["Your first song is done.", name ? `saved as ${name}` : "", state.guide.exported ? `WAV ${basename(state.guide.exported)}` : ""].filter(Boolean);
}

const MARK = { done: "✓", skip: "-", now: "▸", todo: "·" };

function markOf(state: State, id: string, now: boolean): string {
  const m = state.guide.marks[id];
  return m === "done" ? MARK.done : m === "skip" ? MARK.skip : now ? MARK.now : MARK.todo;
}

/** The first-song steps with the lesson's marks. */
function firstSong(state: State): { steps: GuideStep[]; at: number } {
  const { at } = syncLesson(state);
  return { steps: guideSteps(state), at };
}

/** The panel version, in the free space under the transport buttons. */
export function drawGuidePanel(state: State, frame: Frame, r: Rect): void {
  if (r.rows < 8 || r.columns < 20) return;
  const view = syncLesson(state);
  if (view.lesson.id !== "first-song") return drawLessonPanel(state, view, frame, r);
  const { steps, at } = firstSong(state);
  const bottom = r.y + r.rows;
  let y = r.y;
  const line = (s: string, style: Parameters<typeof text>[4]) => {
    if (y < bottom) text(frame, r.x, y++, s.slice(0, r.columns), style, { ...r, y: y - 1, rows: 1 });
  };
  line(at < 0 ? "FIRST SONG  done" : `FIRST SONG ${at + 1}/${steps.length} · ${steps[at].mode}`, { fg: C.accent, bold: true });
  steps.forEach((s, i) => {
    const m = state.guide.marks[s.id];
    line(`${markOf(state, s.id, i === at)} ${s.title}`, m ? { fg: C.play } : i === at ? { fg: C.selected, bold: true } : { fg: C.muted });
  });
  const how = at < 0 ? finished(state) : steps[at].how;
  const room = bottom - y - 1;
  if (room > how.length) y++;
  for (const h of how.slice(0, Math.max(0, bottom - y - 1))) line(h, { fg: C.text });
  y = bottom - 1;
  line(navHint(), { fg: C.faint });
}

/** The compact version: two rows, the step and its keys. */
export function drawGuideStrip(state: State, frame: Frame, r: Rect): void {
  const view = syncLesson(state);
  if (view.lesson.id !== "first-song") return drawLessonStrip(state, view, frame, r);
  const { steps, at } = firstSong(state);
  const marks = steps.map((s, i) => markOf(state, s.id, i === at)).join("");
  const head = `FIRST SONG ${at < 0 ? "done" : `${at + 1}/${steps.length}`} ${marks} ${at < 0 ? "" : `${steps[at].mode}: `}`;
  const row = (y: number): Rect => ({ x: r.x, y, columns: r.columns, rows: 1 });
  text(frame, r.x + 1, r.y, head, { fg: C.accent, bold: true }, row(r.y));
  text(frame, r.x + 1 + head.length, r.y, at < 0 ? "done" : steps[at].title, { fg: C.selected, bold: true }, row(r.y));
  const more = `${GUIDE_KEY()} more`;
  if (head.length + 26 + more.length < r.columns) text(frame, r.x + r.columns - more.length - 1, r.y, more, { fg: C.faint }, row(r.y));
  if (r.rows < 2) return;
  const second = at < 0 ? finished(state).join(" · ") : steps[at].line;
  text(frame, r.x + 1, r.y + 1, second, { fg: C.text }, row(r.y + 1));
  const hint = navHint().replace(/^\S+ menu /, "");
  if (second.length + hint.length + 3 < r.columns) text(frame, r.x + r.columns - hint.length - 1, r.y + 1, hint, { fg: C.faint }, row(r.y + 1));
}

/** The header word of a lesson: its title in capitals. */
const tag = (view: LessonView) => view.lesson.title.toUpperCase();

/** Any other lesson on the panel: where you are, the step, why, and the keys. */
function drawLessonPanel(state: State, view: LessonView, frame: Frame, r: Rect): void {
  const { steps, at } = view;
  const bottom = r.y + r.rows;
  let y = r.y;
  const line = (s: string, style: Parameters<typeof text>[4]) => {
    if (y < bottom - 1) text(frame, r.x, y++, s.slice(0, r.columns), style, { ...r, y: y - 1, rows: 1 });
  };
  const n = LESSON_NUMBER(view);
  line(at < 0 ? `${n} ${tag(view)}  done` : `${n} ${tag(view)} ${at + 1}/${steps.length}`, { fg: C.accent, bold: true });
  line(`${steps.map((s, i) => markOf(state, s.id, i === at)).join("")}${at < 0 ? "" : ` ${steps[at].mode}`}`, { fg: C.muted });
  if (at < 0) {
    y++;
    for (const l of view.lesson.finish.flatMap((f) => wrap(f, r.columns))) line(l, { fg: C.play });
    y++;
    line(`${GUIDE_KEY()} picks the next lesson`, { fg: C.text });
  } else {
    const step = steps[at];
    line(`▸ ${step.title}`, { fg: C.selected, bold: true });
    for (const l of wrap(step.say, r.columns).slice(0, 5)) line(l, { fg: C.text });
    if (bottom - 1 - y > step.keys.length) y++;
    for (const k of step.keys) line(k, { fg: C.accent });
  }
  y = bottom - 1;
  text(frame, r.x, y, navHint().slice(0, r.columns), { fg: C.faint }, { ...r, y, rows: 1 });
}

/** Any other lesson in the compact console: the step on one row, its keys on the next. */
function drawLessonStrip(state: State, view: LessonView, frame: Frame, r: Rect): void {
  const { steps, at } = view;
  const row = (y: number): Rect => ({ x: r.x, y, columns: r.columns, rows: 1 });
  const marks = steps.map((s, i) => markOf(state, s.id, i === at)).join("");
  const head = `${LESSON_NUMBER(view)} ${tag(view)} ${at < 0 ? "done" : `${at + 1}/${steps.length}`} ${marks} ${at < 0 ? "" : `${steps[at].mode}: `}`;
  text(frame, r.x + 1, r.y, head, { fg: C.accent, bold: true }, row(r.y));
  text(frame, r.x + 1 + head.length, r.y, at < 0 ? "done" : steps[at].title, { fg: C.selected, bold: true }, row(r.y));
  const menu = `${GUIDE_KEY()} more`;
  text(frame, r.x + r.columns - menu.length - 1, r.y, menu, { fg: C.faint }, row(r.y));
  if (r.rows < 2) return;
  const hint = navHint().replace(/^\S+ menu /, "");
  text(frame, r.x + 1, r.y + 1, at < 0 ? `${view.lesson.finish.join(" ")} ${GUIDE_KEY()} picks the next lesson` : steps[at].line, { fg: C.text }, row(r.y + 1));
  if (at >= 0 && steps[at].line.length + hint.length + 3 < r.columns) text(frame, r.x + r.columns - hint.length - 1, r.y + 1, hint, { fg: C.faint }, row(r.y + 1));
}

const LESSON_NUMBER = (view: LessonView) => `L${LESSONS.findIndex((l) => l.id === view.lesson.id) + 1}`;
