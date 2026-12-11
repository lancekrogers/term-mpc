// The first-song path: the guide follows the project, never takes a key, and
// fits both layouts; and the fixes a newcomer's first song ran into.
import "./testenv.ts";
import assert from "node:assert";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTestApp, type Frame, type Key } from "tui";

const { handleKey } = await import("./keys.ts");
const { pressControl } = await import("./controls.ts");
const { makeState } = await import("./state.ts");
const { view } = await import("./view.ts");
const { guideSteps, guideCurrent, offerGuide, projectEmpty } = await import("./guide.ts");
const { PROJECT_ROOT, libraryPath, shownPath } = await import("./ctx.ts");
const { stopTransport, syncTransport, toggleSeqRecord, play } = await import("./transport.ts");
const { newProject } = await import("../model.ts");
const { projectView } = await import("./screens/project.ts");
const setScreenRegistry = await import("./screens/index.ts");
const { setScreen } = setScreenRegistry;

type S = ReturnType<typeof makeState>;
const char = (c: string, ctrl = false): Key => ({ name: "char", text: c, base: c.toLowerCase(), ctrl, alt: false, shift: c !== c.toLowerCase() }) as Key;
const named = (name: string): Key => ({ name, text: "", base: "", ctrl: false, alt: false, shift: false }) as Key;
const keys = (state: S, list: Key[]) => list.forEach((k) => handleKey(state, k));
const note = (tick: number, pad: number) => ({ tick, pad, vel: 100, dur: 240 });
const screen = (state: S, columns: number, rows: number) => createTestApp({ view: (frame) => view(state, frame), columns, rows }).screen();
const noFrame = { animate() {} } as unknown as Frame;

function empty(): S {
  const state = makeState();
  state.project = newProject("Untitled");
  return state;
}

test("the intro closes on the first key and the key still plays its pad; esc only closes it", () => {
  const state = makeState();
  state.intro = true;
  handleKey(state, char("x"));
  assert.strictEqual(state.intro, false);
  assert.strictEqual(state.cursor, 1);
  assert.match(state.status, /pad A2/);
  const other = makeState();
  other.intro = true;
  const before = other.status;
  handleKey(other, named("escape"));
  assert.strictEqual(other.intro, false);
  assert.strictEqual(other.mode, "sample");
  assert.strictEqual(other.status, before);
});

test("a click that closes the intro also reaches the control under it when it lands outside the box", () => {
  const click = (x: number, y: number) => ({ name: "mouse", text: "", base: "", ctrl: false, alt: false, shift: false, mouse: { x, y, action: "press", button: "left" } }) as Key;
  const setup = () => {
    const state = makeState();
    state.intro = true;
    state.introRect = { x: 10, y: 5, columns: 40, rows: 12 };
    state.hits = [
      { id: "seqrecord", rect: { x: 60, y: 2, columns: 6, rows: 2 } },
      { id: "play", rect: { x: 20, y: 8, columns: 6, rows: 2 } },
    ] as typeof state.hits;
    return state;
  };
  const outside = setup();
  handleKey(outside, click(61, 2));
  assert.strictEqual(outside.intro, false);
  assert.strictEqual(outside.seqRecord, true);
  const inside = setup();
  handleKey(inside, click(21, 8));
  assert.strictEqual(inside.intro, false);
  assert.strictEqual(inside.playing, false, "a click on the box only closes it");
});

test("armed and not playing, a pad hit still says the take is not recording yet", () => {
  const state = makeState();
  toggleSeqRecord(state);
  assert.strictEqual(state.status, "● armed, not recording yet — space starts");
  handleKey(state, char("x"));
  assert.strictEqual(state.status, "● armed, not recording yet — space starts");
  state.playing = true;
  handleKey(state, char("x"));
  assert.match(state.status, /^▸ pad A2/, "once recording, hits show their pad again");
});

test("during the count-in the status says hits are not recorded, and a pad hit keeps it", () => {
  const state = makeState();
  state.project.countIn = true;
  toggleSeqRecord(state);
  play(state, false);
  assert.strictEqual(state.status, "count-in — recording starts on the next bar");
  handleKey(state, char("x"));
  assert.strictEqual(state.status, "count-in — recording starts on the next bar");
  state.counting = false;
  handleKey(state, char("x"));
  assert.match(state.status, /^▸ pad A2/);
});

test("a take ended by STOP reminds that SEQ REC must be pressed again", () => {
  const state = empty();
  toggleSeqRecord(state);
  state.playing = true;
  state.project.sequences[0].events.push(note(240, 1));
  stopTransport(state);
  assert.strictEqual(state.status, "■ stop · 1 note recorded into SEQ 1 (1 in it) · re-arm SEQ REC");
  assert.ok(state.status.length <= 67);
});

test("ctrl+g opens the lesson menu from the intro and from help; hiding the lesson is remembered", () => {
  const state = makeState();
  state.intro = true;
  handleKey(state, char("g", true));
  assert.strictEqual(state.guide.menu.open, true);
  handleKey(state, char("g", true));
  assert.strictEqual(state.guide.menu.open, false);
  state.help = true;
  handleKey(state, char("g", true));
  assert.strictEqual(state.help, false);
  assert.strictEqual(state.guide.menu.open, true);
  handleKey(state, named("escape"));
  state.project = newProject("Untitled");
  offerGuide(state);
  assert.strictEqual(state.guide.open, true);
  handleKey(state, char("g", true));
  handleKey(state, named("enter"));
  assert.strictEqual(state.guide.open, false, "the first item hides the lesson");
  assert.strictEqual(state.guide.off, true, "closing it is remembered");
});

test("New Project: a second push does not clear the project, only B3 does; the menu reopens at Load Project", () => {
  const state = makeState();
  const name = state.project.name;
  state.project.sequences[0].events = [note(0, 0)];
  pressControl(state, "pad16", { shift: true });
  assert.strictEqual(state.mode, "project");
  pressControl(state, "encoder");
  assert.strictEqual(projectView(state).page, "categories");
  pressControl(state, "b1");
  for (let i = 0; i < 2; i++) handleKey(state, named("right"));
  pressControl(state, "encoder");
  assert.strictEqual(projectView(state).page, "confirmNew");
  pressControl(state, "encoder");
  assert.strictEqual(projectView(state).page, "confirmNew", "push stays on the confirm page");
  assert.strictEqual(state.project.sequences[0].events.length, 1);
  assert.match(state.status, /B3 clears/);
  pressControl(state, "b1");
  setScreen(state, "sample");
  pressControl(state, "pad16", { shift: true });
  assert.strictEqual(projectView(state).cursor, 0, "Load Project again, not New Project");
  assert.strictEqual(state.project.name, name);
});

test("a New Project offers the guide; once closed it is only mentioned", () => {
  const state = makeState();
  pressControl(state, "pad16", { shift: true });
  for (let i = 0; i < 2; i++) handleKey(state, named("right"));
  pressControl(state, "encoder");
  pressControl(state, "b3");
  assert.ok(projectEmpty(state));
  assert.strictEqual(state.guide.open, true);
  assert.match(state.status, /^new project · the first-song guide is open/);
  state.guide.open = false;
  state.guide.off = true;
  assert.match(offerGuide(state), /\^G opens/);
  assert.strictEqual(state.guide.open, false);
});

test("the guide ticks steps off from the project and moves on by itself", () => {
  const state = empty();
  const at = () => guideSteps(state)[guideCurrent(guideSteps(state))]?.id ?? "done";
  assert.strictEqual(at(), "sounds");
  state.project.pads[0].sample = state.project.library[0]?.id ?? "kick";
  assert.strictEqual(at(), "beat");
  state.project.sequences[0].events = [note(0, 0)];
  assert.strictEqual(at(), "take");
  assert.match(guideSteps(state)[2].how.join(" "), /\^E SAMPLE REC.*tap a pad; tap it to stop.*no mic\? E then x/);
  state.project.library.push({ id: "loaded", path: "/tmp/x/loop.wav" });
  state.project.pads[1].sample = "loaded";
  assert.strictEqual(at(), "take", "a loaded file is not a recorded sample");
  state.project.library.push({ id: "take", path: "/tmp/x/resample-seq1.wav" });
  state.project.pads[1].sample = "take";
  assert.strictEqual(at(), "second");
  assert.match(guideSteps(state)[3].line, /x picks SEQ 2/);
  state.project.sequences[1].events = [note(0, 1)];
  assert.strictEqual(at(), "song");
  state.project.song = [0, 1];
  assert.strictEqual(at(), "export");
  state.guide.exported = "/tmp/song.wav";
  assert.strictEqual(at(), "save");
});

test("the song step names the sequences that hold notes", () => {
  const state = empty();
  state.project.pads[0].sample = "kick";
  state.project.sequences[3].events = [note(0, 0)];
  state.project.sequences[7].events = [note(0, 0)];
  state.project.library.push({ id: "take", path: "/tmp/x/rec-A2.wav" });
  state.project.pads[1].sample = "take";
  const steps = guideSteps(state);
  assert.strictEqual(steps[guideCurrent(steps)].id, "song");
  assert.match(steps[4].line, /v 9 adds SEQ 4 · f 9 adds SEQ 8/);
});

test("every guide text fits its place: titles 23, panel lines 25, the compact line 62", () => {
  const state = empty();
  const states: S[] = [state];
  const later = empty();
  later.bank = 2;
  later.project.sequences[20].events = [note(0, 0)];
  states.push(later);
  for (const s of states) {
    for (const step of guideSteps(s)) {
      assert.ok(step.title.length <= 23, step.title);
      assert.ok(step.how.length <= 4 && step.how.every((h) => h.length <= 25), step.how.join(" | "));
      assert.ok(step.line.length <= 62, `${step.line} (${step.line.length})`);
    }
  }
});

test("the guide draws beside the pads at 100x40 and 88x36, and above the screen at 80x24, without covering the screen", () => {
  const state = empty();
  state.guide.open = true;
  for (const [cols, rows] of [[100, 40], [88, 36]]) {
    const text = screen(state, cols, rows).join("\n");
    assert.ok(text.includes("FIRST SONG 1/7 · SAMPLE"), `${cols}x${rows}`);
    assert.ok(text.includes("▸ Sounds on the pads"));
    assert.ok(text.includes("^G menu ^N skip ^B back"), `${cols}x${rows}: the footer fits`);
    assert.ok(text.includes("SAMPLE"), "the screen is still there");
  }
  const compact = screen(state, 80, 24);
  assert.match(compact[1], /FIRST SONG 1\/7 ▸······ SAMPLE: Sounds on the pads/);
  assert.ok(compact[2].trim().startsWith(guideSteps(state)[0].line), compact[2]);
  state.guide.open = false;
  assert.ok(!screen(state, 80, 24).join("\n").includes("FIRST SONG"));
  assert.ok(!screen(state, 100, 40).join("\n").includes("FIRST SONG"));
});

test("the guide never takes a key: the same keys do the same with it shown or hidden", () => {
  const script = [char("z"), char("x"), named("right"), char("7"), char("8"), char("y"), char("w", true), char("x"), char("R"), char("z"), char("9"), char("x"), char("9"), char("p"), char("."), char("$"), named("escape")];
  const run = (open: boolean) => {
    const state = makeState(() => 0);
    state.guide.open = open;
    keys(state, script);
    return JSON.stringify({ project: state.project, mode: state.mode, cursor: state.cursor, bank: state.bank, seq: state.curSeq, status: state.status });
  };
  assert.strictEqual(run(true), run(false));
});

test("after a take the status says how many notes went into which sequence, and catches notes that land late", () => {
  const state = empty();
  state.project.sequences[0].events = [note(0, 0)];
  toggleSeqRecord(state);
  state.playing = true;
  state.project.sequences[0].events.push(note(240, 1), note(480, 2));
  stopTransport(state);
  assert.strictEqual(state.status, "■ stop · 2 notes recorded into SEQ 1 (3 in it) · re-arm SEQ REC");
  state.project.sequences[0].events.push(note(720, 3));
  syncTransport(state, noFrame);
  assert.strictEqual(state.status, "■ stop · 3 notes recorded into SEQ 1 (4 in it) · re-arm SEQ REC");
  toggleSeqRecord(state);
  state.playing = true;
  toggleSeqRecord(state);
  assert.match(state.status, /^record off — still playing · nothing recorded/);
});

test("a song insert says how long the song is now", () => {
  const state = empty();
  state.mode = "song";
  pressControl(state, "pad2");
  pressControl(state, "b3");
  pressControl(state, "b3");
  assert.strictEqual(state.status, "SEQ 2 inserted as entry 2 · song: 2 parts, 4 bars");
});

test("tapping an empty pad says it is empty and how to load it", () => {
  const state = empty();
  handleKey(state, char("c"));
  assert.match(state.status, /^pad A3 is empty — SAMPLE SELECT \(;\) loads/);
});

test("Resample selects the pad it renders onto", () => {
  const state = makeState();
  state.cursor = 11;
  pressControl(state, "pad11", { shift: true });
  assert.strictEqual(state.mode, "resample");
  pressControl(state, "pad6");
  assert.strictEqual(state.cursor, 5);
});

test("files outside the app are stored absolute and shown without ../ climbs", () => {
  assert.strictEqual(libraryPath(join(PROJECT_ROOT, "samples", "kick.wav")), join("samples", "kick.wav"));
  assert.strictEqual(libraryPath("/tmp/x/take.wav"), "/tmp/x/take.wav");
  assert.strictEqual(shownPath("/tmp/x/take.wav"), "/tmp/x/take.wav");
  assert.strictEqual(shownPath(join(homedir(), "Music", "a.wav")), "~/Music/a.wav");
  assert.strictEqual(shownPath(join(PROJECT_ROOT, "recordings", "a.wav")), join("recordings", "a.wav"));
});

test("with the guide open every screen still draws, at 100x40 and 80x24", () => {
  const { screens } = setScreenRegistry;
  for (const [cols, rows] of [[100, 40], [80, 24]]) {
    for (const id of Object.keys(screens())) {
      const state = empty();
      state.guide.open = true;
      state.mode = id as S["mode"];
      const shown = screen(state, cols, rows).join("\n");
      assert.ok(shown.includes("FIRST SONG"), `${id} at ${cols}x${rows}`);
    }
  }
});

test("at 80x24 with the guide open, the export popup, the name entry and the PROJECT menu fit", () => {
  const state = empty();
  state.guide.open = true;
  state.project.pads[0].sample = "kick";
  state.project.sequences[0].events = [note(0, 0)];
  state.project.sequences[1].events = [note(0, 0)];
  state.project.song = [0, 1];
  setScreen(state, "song");
  const at = () => screen(state, 80, 24).join("\n");
  pressControl(state, "b1");
  assert.ok(at().includes("B2 audio mixdown (WAV)") && at().includes("B3 new sequence · B1 cancel"), at());
  pressControl(state, "b2");
  keys(state, [..."mix"].map((c) => char(c)));
  assert.ok(at().includes("EXPORT SONG") && at().includes("mix"), at());
  handleKey(state, named("escape"));
  pressControl(state, "pad16", { shift: true });
  for (const item of ["▸ Load Project", "Save Project", "New Project"]) assert.ok(at().includes(item), `${item}\n${at()}`);
  handleKey(state, named("right"));
  assert.ok(at().includes("▸ Save Project"));
  pressControl(state, "encoder");
  keys(state, [..."Tune"].map((c) => char(c)));
  assert.ok(at().includes("SAVE PROJECT") && at().includes("Tune"), at());
});

test("an empty pad's SAMPLE screen says how to load it, unclipped", () => {
  const state = empty();
  for (const [cols, rows] of [[100, 40], [80, 24]]) {
    const shown = screen(state, cols, rows).join("\n");
    assert.ok(shown.includes("SAMPLE SELECT (;)") && shown.includes("SAMPLE REC (F9)"), `${cols}x${rows}\n${shown}`);
  }
});
