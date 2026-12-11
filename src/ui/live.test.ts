// The live-controls table against what the controls really do: a control it
// calls dead changes nothing, a live one never answers "does nothing", the
// legend lists only live controls, explain mode runs nothing, the arrows
// follow lists, and the panel keeps its natural size, centred.
import "./testenv.ts";
import assert from "node:assert";
import { test } from "node:test";
import { createKeyReader, createTestApp } from "tui";

const { BINDINGS } = await import("./bindings.ts");
const { pressControl, turnControl } = await import("./controls.ts");
const { does, liveNow } = await import("./live.ts");
const { legendParts } = await import("./legend.ts");
const { screens, setScreen } = await import("./screens/index.ts");
const { makeState } = await import("./state.ts");
const { view } = await import("./view.ts");
const { onKey } = await import("./keys.ts");
const { handleMouse } = await import("./mouse.ts");
const { MAX_H, MAX_W, chassisGeometry } = await import("./chassis.ts");

type S = ReturnType<typeof makeState>;
type Id = S["mode"];

const on = (mode: Id): S => {
  const state = makeState();
  state.mode = mode;
  return state;
};

/** What a control could change: everything but the status line and the last-control note. */
function snapshot(state: S): string {
  const { status: _s, lastControl: _l, flash: _f, history: _h, hits: _hi, clock: _c, displayRect: _d, held, erasing, ...rest } = state;
  // Screen state kept outside State (the browser, the project menu, the menus' rows) shows through the list and the display.
  const status = state.status;
  state.status = "";
  const app = createTestApp({ view: (f) => view(state, f), columns: 100, rows: 40 });
  const shown = app.screen();
  state.status = status;
  return JSON.stringify({ ...rest, held: [...held], erasing: [...erasing], list: screens()[state.mode].list?.(state)?.index, shown });
}

const SKIP = new Set(["quit", "save", "load", "inputtest", "inputpick", "help", "guide", "back", "explain", "playstop"]);
const controls = BINDINGS.filter((b) => !SKIP.has(b.id));

test("a control the table calls dead changes nothing; a live one never says it does nothing", () => {
  const bad: string[] = [];
  /** Live presses or turns that changed nothing, by group: a group fails only when none of its tries did anything (a list stops at its ends). */
  const idle = new Map<string, boolean>();
  // Name entry only opens from a screen that asks for a name; its keys are typed.
  for (const id of (Object.keys(screens()) as Id[]).filter((x) => x !== "nameentry")) {
    for (const shift of [false, true]) {
      for (const b of controls) {
        const hows: ("press" | "turn")[] = [...(b.action ? ["press" as const] : []), ...(b.turn ? ["turn" as const] : [])];
        for (const how of hows) {
          for (const dir of how === "turn" ? [1, -1] : [0]) {
            const state = makeState(() => 1000);
            setScreen(state, id);
            const s = shift && (b.group === "pad" || !!b.shiftAction || !!b.turn?.shiftUp || b.group === "screen");
            const live = does(state, b.id, s, how) !== null;
            const before = snapshot(state);
            const status = state.status;
            if (how === "press") pressControl(state, b.id, { shift });
            else turnControl(state, b.id, dir, { shift });
            const where = `${id} ${shift ? "SHIFT+" : ""}${b.id} ${how}${dir ? dir : ""}`;
            if (!live && snapshot(state) !== before) bad.push(`${where}: dead, but it changed something`);
            if (live && /does nothing|do nothing/.test(state.status)) bad.push(`${where}: live, but "${state.status}"`);
            if (live) {
              const group = `${id} ${shift} ${b.id === "minus" || b.id === "plus" ? "-/+" : b.id} ${how}`;
              const nothing = snapshot(state) === before && state.status === status;
              idle.set(group, (idle.get(group) ?? true) && nothing);
            }
          }
        }
      }
    }
  }
  for (const [group, nothing] of idle) if (nothing) bad.push(`${group}: live, but nothing happened`);
  assert.deepStrictEqual(bad, []);
});

test("CHOP, LOOP and 16 LEVELS are dark in Sequence Mode and lit in Sample Mode", () => {
  const seq = on("seq");
  for (const id of ["chop", "loop", "16levels"]) assert.ok(!liveNow(seq, id), id);
  const sample = on("sample");
  for (const id of ["chop", "loop", "16levels"]) assert.ok(liveNow(sample, id), id);
  pressControl(seq, "chop");
  assert.strictEqual(seq.mode, "seq");
  assert.match(seq.status, /CHOP does nothing on SEQ/);
});

test("the legend lists only live controls, and every live knob and B button is in it", () => {
  for (const id of Object.keys(screens()) as Id[]) {
    for (const shift of [false, true]) {
      const state = on(id);
      if (shift) pressControl(state, "shift");
      const parts = legendParts(state);
      for (const p of parts) assert.ok(liveNow(state, p.id) || p.id === "arrows", `${id}: ${p.text}`);
      for (const k of ["k1", "k2", "k3", "b1", "b2", "b3"]) {
        if (does(state, k, shift, k.startsWith("k") ? "turn" : "press")) assert.ok(parts.some((p) => p.id === k), `${id}${shift ? " SHIFT" : ""}: ${k} live but not in the legend`);
      }
    }
  }
});

test("explain mode describes a control instead of running it; esc or \\ leaves", () => {
  const state = on("sample");
  const reader = createKeyReader();
  const press = (bytes: string) => reader.read(bytes).forEach((k) => onKey(state, k));
  press("\\");
  assert.ok(state.explain.on);
  const before = JSON.stringify(state.project);
  press("z"); // pad 1
  assert.ok(JSON.stringify(state.project) === before && state.held.size === 0 && state.lastControl?.id === "explain", "a pad ran in explain mode");
  assert.ok(state.explain.lines.length >= 1 && state.explain.lines.length <= 3);
  assert.match(state.explain.lines.join(" "), /PAD 1 \(key z\): now play the sample/);
  assert.match(state.explain.lines.join(" "), /SHIFT \(Z\): FULL LEVEL/);
  press("5"); // CHOP
  assert.strictEqual(state.mode, "sample");
  assert.match(state.explain.lines.join(" "), /Chop = cutting one recording into slices/);
  press("y"); // K1, turned
  assert.match(state.explain.lines[0], /K1 \(key y\/h\): now START/);
  press("\x1b"); // esc
  assert.ok(!state.explain.on);
  assert.strictEqual(state.mode, "sample");
  press("\\");
  press("\\");
  assert.ok(!state.explain.on);
  const seq = on("seq");
  pressControl(seq, "explain");
  pressControl(seq, "chop");
  assert.match(seq.explain.lines[0], /does nothing on SEQ/);
});

test("the explain key arrives as \\ in every terminal and as ctrl+/ with the kitty protocol", () => {
  const reader = createKeyReader();
  for (const bytes of ["\\", "\x1b[92u", "\x1b[47;5u"]) {
    const state = on("sample");
    reader.read(bytes).forEach((k) => onKey(state, k));
    assert.ok(state.explain.on, JSON.stringify(bytes));
  }
});

/** Every screen (and project page) whose display is a vertical list, set up with rows to move through. */
function lists(): [string, S][] {
  const out: [string, S][] = [];
  for (const id of Object.keys(screens()) as Id[]) {
    const state = makeState();
    state.project.song = [0, 1, 2, 3];
    setScreen(state, id);
    if (screens()[id].list?.(state)) out.push([id, state]);
  }
  return out;
}

test("on every list ↓ moves the highlight down and ↑ up; the encoder's right is down too", () => {
  const found = lists();
  for (const want of ["browser", "project", "fxselect", "song", "fader", "midiconfig", "inputconfig"]) assert.ok(found.some(([id]) => id === want), `${want} has no list`);
  for (const [id, state] of found) {
    const list = () => screens()[state.mode].list!(state)!;
    list().move(1);
    const at = list().index;
    turnControl(state, "arrows", -1); // ↓
    assert.strictEqual(list().index, at + 1, `${id}: down`);
    turnControl(state, "arrows", 1); // ↑
    assert.strictEqual(list().index, at, `${id}: up`);
    if (does(state, "encoder", false, "turn")) {
      turnControl(state, "encoder", 1);
      assert.strictEqual(list().index, at + 1, `${id}: encoder right`);
    }
  }
});

test("the wheel over the display scrolls a list the natural way", () => {
  const state = makeState();
  setScreen(state, "fxselect");
  const app = createTestApp({ view: (f) => view(state, f), columns: 100, rows: 40 });
  app.screen();
  const r = state.displayRect!;
  const at = state.fx.listCursor;
  const wheel = (action: "scroll-down" | "scroll-up") =>
    handleMouse(state, { name: "mouse", text: "", base: "", ctrl: false, alt: false, shift: false, mouse: { x: r.x + 2, y: r.y + 3, action, button: "none" } } as never);
  wheel("scroll-down");
  assert.strictEqual(state.fx.listCursor, at + 1);
  wheel("scroll-up");
  assert.strictEqual(state.fx.listCursor, at);
});

test("on a value, ↑ raises it and ↓ lowers it", () => {
  const state = on("seq");
  turnControl(state, "arrows", 1);
  assert.strictEqual(state.curSeq, 1);
  turnControl(state, "arrows", -1);
  assert.strictEqual(state.curSeq, 0);
  const midi = makeState();
  setScreen(midi, "midiconfig");
  pressControl(midi, "encoder"); // push: edit the row's value
  assert.strictEqual(screens().midiconfig.list!(midi), null);
});

test("SHIFT+pad 13-16 work by sticky SHIFT and by ! @ # $ (and a kitty shifted digit)", () => {
  const want = ["trimSample", "timeCorrect", "warp", "project"];
  ["!", "@", "#", "$"].forEach((ch, i) => {
    const state = on("sample");
    createKeyReader().read(ch).forEach((k) => onKey(state, k));
    assert.strictEqual(state.lastControl?.action, want[i], ch);
    const sticky = on("sample");
    pressControl(sticky, "shift");
    pressControl(sticky, `pad${13 + i}`);
    assert.strictEqual(sticky.lastControl?.action, want[i], `tab then pad ${13 + i}`);
    const kitty = on("sample");
    onKey(kitty, { name: "char", text: ch, base: String(i + 1), ctrl: false, alt: false, shift: true } as never);
    assert.strictEqual(kitty.lastControl?.action, want[i], `kitty shift+${i + 1}`);
  });
});

test("the panel keeps its natural size, centred, with the display as wide as the pad grid", () => {
  for (const [cols, rows] of [[100, 40], [123, 36], [160, 50], [280, 75], [80, 24]]) {
    const geo = chassisGeometry({ x: 0, y: 0, columns: cols, rows });
    if (cols === 80) {
      assert.strictEqual(geo, null);
      continue;
    }
    assert.ok(geo);
    const d = geo.device;
    assert.ok(d.columns <= MAX_W && d.rows <= MAX_H, `${cols}x${rows}`);
    assert.ok(Math.abs(d.x - (cols - d.columns - d.x)) <= 1 && Math.abs(d.y - (rows - d.rows - d.y)) <= 1, `${cols}x${rows} not centred`);
    const ratio = geo.lcd.columns / (4 * geo.padW + 3 * geo.gap);
    assert.ok(ratio >= 0.95 && ratio <= 1.05, `${cols}x${rows}: display/grid ${ratio}`);
  }
});

test("at 280x75 a click on each pad hits that pad", () => {
  const state = makeState();
  const app = createTestApp({ view: (f) => view(state, f), keys: (k, f) => onKey(state, k, f), columns: 280, rows: 75, mouse: true } as never);
  app.screen();
  const geo = chassisGeometry({ x: 0, y: 0, columns: 280, rows: 75 })!;
  const padsY = geo.lcd.y + geo.lcd.rows + 1 + 4;
  for (let i = 0; i < 16; i++) {
    const row = 3 - Math.floor(i / 4);
    const x = geo.gridX + (i % 4) * (geo.padW + geo.gap) + Math.floor(geo.padW / 2);
    const y = padsY + row * (geo.padH + 1) + Math.floor(geo.padH / 2);
    app.click(x, y);
    assert.strictEqual(state.cursor, i, `pad ${i + 1} at ${x},${y}`);
  }
});

test("a screen that handles the pads or the fader says what they do", () => {
  for (const screen of Object.values(screens())) {
    if (screen.pad) assert.ok(screen.padRole, `${screen.id}: pad without padRole`);
    if (screen.fader) assert.ok(screen.faderRole, `${screen.id}: fader without faderRole`);
  }
});
