// Lesson 7: projects: Save Project, Save As, opening another one from the
// list, New Project, and the recent list.
import { WORKING } from "../../projects.ts";
import { currentName, kitSamples, projectExists } from "../session.ts";
import type { Ctx, Lesson } from "./types.ts";
import { key, shiftKey } from "./types.ts";
import { startingBeat } from "./song.ts";

/** The folder a marked step's project was saved in. */
const folderAt = (ctx: Ctx, id: string) => {
  const p = ctx.at(id);
  return p ? projectExists(p.name) : null;
};

export const projects: Lesson = {
  id: "projects",
  title: "Projects",
  learn: "Save, Save As, open, New Project, the recent list",
  intro: [
    "A project is one song: its pads, sequences, song list and settings, in its own folder. Save one, save a copy, open the first again, start a new one, and come back through the recent list.",
    "The lesson opens a new project with the Basic Kit and a beat in SEQ 1, so there is something to save. From a shell, `term-mpc list` lists your projects and `term-mpc \"Name\"` opens one.",
  ],
  finish: ["You saved, copied, opened and found your projects again."],
  setup(state) {
    state.project = kitSamples(state, "Basic Kit") ?? state.project;
    state.project.sequences[0].events = startingBeat();
  },
  steps: () => {
    const proj = shiftKey("pad16");
    const push = key("encoder");
    return [
      {
        id: "save",
        mode: "PROJECT",
        title: "Save the project",
        say: "Save Project gives the project a name and its own folder. After that it also saves itself as you work.",
        keys: [`${proj} PROJECT (⇧PAD 16)`, `→ Save Project ${push}`, `type a name, ${push}`],
        line: `${proj} PROJECT · → Save Project ${push} · type a name · ${push} saves`,
        done: (s, ctx) => currentName() !== WORKING && currentName() !== ctx.home,
      },
      {
        id: "saveas",
        mode: "PROJECT",
        title: "Save As a copy",
        say: "Save As keeps the saved project as it is and carries on in a copy with a new name: handy before big changes.",
        keys: [`${proj}, →/← to Save As ${push}`, `type a new name, ${push}`],
        line: `${proj} PROJECT · →/← to Save As ${push} · type a new name · ${push}`,
        done: (s, ctx) => {
          const first = folderAt(ctx, "save");
          return ctx.marked("save") && currentName() !== WORKING && !!first && currentName() !== first;
        },
      },
      {
        id: "open",
        mode: "PROJECT",
        title: "Open the first one",
        say: "Projects lists your saved projects, most recent first. Move to the first one you saved and push to open it.",
        keys: [`${proj}, →/← to Projects ${push}`, `↓ to the first, ${push}`],
        line: `${proj} PROJECT · →/← to Projects ${push} · ↓ to the first one · ${push} opens`,
        done: (s, ctx) => ctx.marked("saveas") && !!folderAt(ctx, "save") && currentName() === folderAt(ctx, "save"),
      },
      {
        id: "new",
        mode: "PROJECT",
        title: "Start a new project",
        say: "New Project clears only the open project, after asking. Your saved projects stay in the list. B3 confirms.",
        keys: [`${proj}, →/← to New Project`, `${push}, then ${key("b3")} confirms`],
        line: `${proj} PROJECT · →/← to New Project ${push} · ${key("b3")} confirms`,
        done: (s, ctx) => ctx.marked("open") && currentName() === WORKING,
      },
      {
        id: "recent",
        mode: "PROJECT",
        title: "Back via the list",
        say: "The list puts the projects you used last at the top. Open the copy you made with Save As again.",
        keys: [`${proj}, →/← to Projects ${push}`, `the copy, ${push}`],
        line: `${proj} PROJECT · →/← to Projects ${push} · pick the copy · ${push} opens`,
        done: (s, ctx) => ctx.marked("new") && !!folderAt(ctx, "saveas") && currentName() === folderAt(ctx, "saveas"),
      },
    ];
  },
};
