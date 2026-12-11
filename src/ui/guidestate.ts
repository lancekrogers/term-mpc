// State of the lessons (lesson.ts runs them, guide.ts draws the first song).
import type { Project } from "../model.ts";

export type Mark = "done" | "skip";

export interface GuideUi {
  /** The lesson panel is shown beside the pads (chassis) or above the screen (compact). */
  open: boolean;
  /** The user closed it: an empty project mentions it instead of opening it. */
  off: boolean;
  /** Where this session last exported the song as audio. */
  exported: string | null;
  /** The lesson being followed (null: none started yet, the first song is the default). */
  lesson: string | null;
  /** Step id -> done or skipped, for the lesson being followed. */
  marks: Record<string, Mark>;
  /** The project as it was when the lesson started, and when each step was marked. */
  base: Project | null;
  snaps: Record<string, Project>;
  /** A step reopened with Back: not marked again until something changes. */
  hold: { id: string; print: string } | null;
  /** The project folder the lesson started in. */
  home: string;
  /** Lessons finished, kept in the app settings. */
  done: string[];
  /** The lesson menu (ctrl+g). */
  menu: { open: boolean; cursor: number; confirm: string | null };
}

export function newGuideUi(): GuideUi {
  return {
    open: false,
    off: false,
    exported: null,
    lesson: null,
    marks: {},
    base: null,
    snaps: {},
    hold: null,
    home: "",
    done: [],
    menu: { open: false, cursor: 0, confirm: null },
  };
}
