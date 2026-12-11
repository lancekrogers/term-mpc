// The written lessons (docs/lessons/), made from the same steps the app
// shows. `npm run docs:lessons` writes them; a test fails when they differ.
import { newProject } from "../../model.ts";
import { makeState } from "../state.ts";
import { LESSONS } from "./index.ts";
import type { Lesson } from "./types.ts";

export const fileOf = (lesson: Lesson) => `${String(LESSONS.indexOf(lesson) + 1).padStart(2, "0")}-${lesson.id}.md`;

/** The steps as a new lesson project shows them. */
function stepsOf(lesson: Lesson) {
  const state = makeState(() => 0);
  state.project = newProject("Untitled");
  lesson.setup?.(state);
  return lesson.steps(state);
}

export function lessonDoc(lesson: Lesson): string {
  const n = LESSONS.indexOf(lesson) + 1;
  const prev = LESSONS[n - 2];
  const next = LESSONS[n];
  const out = [`# Lesson ${n}: ${lesson.title}`, "", `**You will learn:** ${lesson.learn}.`, "", ...lesson.intro.flatMap((p) => [p, ""])];
  out.push(`In the app: \`ctrl+g\`, pick **${n} ${lesson.title}** and press \`enter\`. The panel shows one step at a time and moves on when the app shows you did it. \`ctrl+n\` skips a step, \`ctrl+b\` goes back one.`, "");
  out.push("## Steps", "");
  stepsOf(lesson).forEach((s, i) => {
    out.push(`### ${i + 1}. ${s.title} (${s.mode})`, "", s.say, "", `Keys: \`${s.line}\``, "");
  });
  out.push("## When it is done", "", ...lesson.finish, "");
  const nav = [prev ? `Previous: [${prev.title}](${fileOf(prev)})` : "", "[All lessons](README.md)", next ? `Next: [${next.title}](${fileOf(next)})` : ""].filter(Boolean);
  out.push(nav.join(" · "), "");
  return out.join("\n");
}

export function indexDoc(): string {
  const out = [
    "# Lessons",
    "",
    "Short lessons for learning the MPC Sample way of working in term-mpc, from never having played one. Each takes a few minutes.",
    "",
    "Press `ctrl+g` in the app to open the lesson menu. Each lesson shows one step at a time beside the pads (above the screen in a small terminal): what to do, why, and the exact keys. A step is ticked when the app shows you did it, in whatever order you do things. `ctrl+n` skips a step and `ctrl+b` goes back one; the menu offers both too, and `esc` closes it. A finished lesson keeps its tick in the menu.",
    "",
    "A lesson starts in a new, empty project. The project you had open is kept: a saved project stays saved, and unsaved work is first saved under a new name (`Unsaved work`), so nothing is lost. The first song also opens by itself in an empty project.",
    "",
    "| # | Lesson | You will learn | Steps |",
    "| --- | --- | --- | --- |",
  ];
  LESSONS.forEach((l, i) => out.push(`| ${i + 1} | [${l.title}](${fileOf(l)}) | ${l.learn} | ${stepsOf(l).length} |`));
  out.push("");
  return out.join("\n");
}

/** Every file of docs/lessons/, by name. */
export function lessonDocs(): Map<string, string> {
  const files = new Map<string, string>([["README.md", indexDoc()]]);
  for (const l of LESSONS) files.set(fileOf(l), lessonDoc(l));
  return files;
}
