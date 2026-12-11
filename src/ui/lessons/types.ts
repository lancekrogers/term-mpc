// What a lesson is made of, and the key labels its steps print.
import type { Project } from "../../model.ts";
import { BY_ID, keyLabel } from "../bindings.ts";
import type { State } from "../state.ts";

export interface Ctx {
  /** The project when the lesson started. */
  base: Project;
  /** The project when a step was marked, if it was. */
  at(id: string): Project | null;
  marked(id: string): boolean;
  /** The project folder the lesson started in. */
  home: string;
}

export interface Step {
  id: string;
  /** Where it happens: SAMPLE, SEQ, SONG… */
  mode: string;
  /** At most 23 characters. */
  title: string;
  /** What to do and why, in plain words: wraps to at most five panel lines. */
  say: string;
  /** The keys, a line each, at most 25 characters, three lines at most. */
  keys: string[];
  /** The same keys on one line for the compact console: at most 62 characters. */
  line: string;
  /** True once the app shows it was done. */
  done(state: State, ctx: Ctx): boolean;
}

export interface Lesson {
  id: string;
  /** For the menu and the panel header: at most 18 characters. */
  title: string;
  /** "You will learn": at most 52 characters. */
  learn: string;
  /** Opening paragraphs of the written companion. */
  intro: string[];
  /** Shown when every step is marked. */
  finish: string[];
  /** Sets up the new project the lesson opens in (the first song starts empty). */
  setup?(state: State): void;
  steps(state: State): Step[];
}

export const PAD_KEYS = "zxcvasdfqwer1234";
/** Not bound to any control: they reach the lesson only. */
export const SKIP_KEY = "ctrl+n";
export const BACK_KEY = "ctrl+b";
export const key = (id: string, i = 0) => keyLabel(BY_ID.get(id)?.keys[i] ?? "");
export const shiftKey = (id: string, i = 0) => keyLabel(BY_ID.get(id)?.shiftKeys?.[i] ?? "");
const turn = (id: string, up: boolean, shift = false) => {
  const t = BY_ID.get(id)?.turn;
  return keyLabel((shift ? (up ? t?.shiftUp : t?.shiftDown) : up ? t?.up : t?.down)?.[0] ?? "");
};
/** "y/h" for knob K1..K3 (1-based), or the fader "o/l". */
export const knob = (id: string, shift = false) => `${turn(id, true, shift)}/${turn(id, false, shift)}`;

/** The sequence the user is on, and helpers the steps share. */
export const seqOf = (state: State, p: Project = state.project) => p.sequences[state.curSeq];
export const notes = (p: Project | null, seq: number) => p?.sequences[seq]?.events.length ?? 0;
