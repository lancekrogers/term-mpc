// For the lesson tests: the real app headless (keys through onKey, the inline
// engine rendering on demand, a null sink) and what a lesson shows now.
// Import "../testenv.ts" before this file.
import { createTestApp } from "tui";
import { rmSync } from "node:fs";
import { link } from "../ctx.ts";
import { syncEngine } from "../edit.ts";
import { onKey } from "../keys.ts";
import { LESSONS } from "./index.ts";
import { syncLesson } from "../lesson.ts";
import { makeState, type State } from "../state.ts";
import { mirrorTransport } from "../transport.ts";
import { view } from "../view.ts";
import { TEST_ROOT } from "../testenv.ts";
import { startNew } from "../session.ts";

/** 44100 frames a second; a beat at 120 BPM. */
export const BEAT = 22050;

export type Harness = Awaited<ReturnType<typeof harness>>;

let started = false;

export async function harness(cols = 100, rows = 40) {
  if (!started) {
    await link.start({ mode: "inline", sink: "null", manual: true });
    started = true;
  }
  const state: State = makeState();
  startNew(state);
  syncEngine(state);
  // The engine outlives each harness: it starts stopped, on SEQ 1, like a fresh app.
  link.selectSequence(0);
  const app = createTestApp({ view: (f) => view(state, f), keys: (k, f) => onKey(state, k, f), mouse: true, heldKeys: true, columns: cols, rows });
  state.clock = () => app.frame.time;
  const host = link.host!;
  const h = {
    state,
    app,
    /** Runs the engine for `frames` and brings its news (recorded notes, the playhead) back. */
    render(frames: number) {
      for (let done = 0; done < frames; done += 2048) host.render(Math.min(2048, frames - done));
      mirrorTransport(state);
      app.settle();
    },
    /** Keys one after another, with the held-key window let go between them. */
    keys(...list: string[]) {
      for (const k of list) {
        app.press(k);
        app.advance(600);
      }
    },
    type(s: string) {
      app.type(s);
    },
    screen: () => app.screen().join("\n"),
    /** The id of the step the lesson is on, or "done". */
    at(): string {
      const v = syncLesson(state);
      return v.at < 0 ? "done" : v.steps[v.at].id;
    },
    marks: () => ({ ...state.guide.marks }),
    /** Picks lesson `id` in the ctrl+g menu with real keys (and confirms a new project when asked). */
    open(id: string) {
      app.press("ctrl+g");
      const want = LESSONS.findIndex((l) => l.id === id);
      for (let i = 0; i < 20; i++) app.press("up");
      const skip = state.guide.lesson ? 3 : 0;
      for (let i = 0; i < skip + want; i++) app.press("down");
      app.press("enter");
      if (state.guide.menu.open && state.guide.menu.confirm) app.press("enter");
    },
    /** Plays, lets `beats` go by while `during` taps at given beat offsets, then stops. */
    take(taps: [number, string][], beats: number) {
      let t = 0;
      for (const [at, k] of [...taps].sort((a, b) => a[0] - b[0])) {
        const frames = Math.round(at * BEAT) - t;
        if (frames > 0) h.render(frames);
        t += Math.max(0, frames);
        app.press(k);
      }
      const rest = Math.round(beats * BEAT) - t;
      if (rest > 0) h.render(rest);
    },
    async wait(until: () => boolean, ms = 8000) {
      for (let i = 0; i < ms / 25 && !until(); i++) await new Promise((r) => setTimeout(r, 25));
      app.settle();
    },
  };
  return h;
}

export async function closeHarness(): Promise<void> {
  if (started) await link.close();
  started = false;
  rmSync(TEST_ROOT, { recursive: true, force: true });
}
