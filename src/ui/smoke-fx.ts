// Smoke checks for the effects screens and MIDI Config. Every effect check
// reads what the inline engine reported back (its events, or the level of a
// rendered hit), not only the UI's own state.
import { createTestApp, type Rect } from "tui";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { KNOB_FX_NAMES } from "../engine/fx/index.ts";
import { validProject } from "../model.ts";
import { link } from "./ctx.ts";
import { turnControl } from "./controls.ts";
import { syncEngine } from "./edit.ts";
import { onKey } from "./keys.ts";
import { type State, makeState, padAt } from "./state.ts";
import { view } from "./view.ts";

type TestApp = ReturnType<typeof createTestApp>;

const at = (r: Rect, dy = 0) => `${r.x + 2};${r.y + 1 + dy}`;

export async function fxSmoke(cols: number, rows: number): Promise<Record<string, boolean>> {
  const state = makeState();
  syncEngine(state);
  const app = createTestApp({ view: (frame) => view(state, frame), keys: (key, frame) => onKey(state, key, frame), mouse: true, heldKeys: true, columns: cols, rows });
  state.clock = () => app.frame.time;
  app.settle();
  const host = link.host!;
  // Engine events change what is drawn without a key: draw the whole screen again.
  const render = (frames = 512) => {
    host.render(frames);
    app.resize(cols, rows);
  };
  const letGo = () => {
    app.advance(600);
    render();
  };
  const shown = () => app.screen().join("\n");
  const dump = (name: string) => {
    if (process.env.TERM_MPC_DUMP?.split(",").includes(name)) console.log(`===== ${name.toUpperCase()} =====\n${shown()}\n`);
  };
  const log = (name: string, ok: boolean, info: unknown) => {
    if (!ok) console.log(`${name}:`, info);
    return ok;
  };

  // --- Knob FX: three effects loaded by name from FX SELECT; each load is echoed by the engine.
  app.press("tab");
  app.press("f4"); // SHIFT+KNOB FX: FX SELECT
  const names = ["Reverb Large", "LP Filter", "Tape Delay"];
  const load = (name: string): boolean => {
    const before = link.fxEcho.knobLoads;
    const steps = KNOB_FX_NAMES.indexOf(name) - state.fx.listCursor;
    for (let i = 0; i < Math.abs(steps); i++) app.press(steps > 0 ? "right" : "left");
    const listed = app.screen().some((line) => line.includes(`▸`) && line.includes(name));
    app.press("enter");
    render();
    return listed && state.project.knobFx.type === name && link.fxEcho.knobFx === name && link.fxEcho.knobLoads === before + 1;
  };
  const loads = names.map(load);
  // Delay's K1 reads the sync list while SHIFT+K1 Sync is on, and time while it is off.
  load("Delay");
  app.press("f4"); // KNOB FX on
  app.press("H"); // SHIFT+K1: Sync off
  const unsynced = state.project.knobFx.params[3] < 0.5 && /K1 +Time +\d+(\.\d+)? (ms|s) /.test(shown());
  app.press("Y"); // Sync on
  const synced = state.project.knobFx.params[3] >= 0.5 && /K1 +Time +\d+\/\d+/.test(shown());
  loads.push(log("delaySync", unsynced && synced, { unsynced, synced }));
  app.press("f4"); // KNOB FX off: back to FX SELECT
  app.press("tab");
  app.press("f4");
  dump("fxselect");
  const knobLoad = log("knobLoad", state.mode === "fxselect" && loads.every(Boolean), loads);

  // LP Filter on pad 1 with the cutoff down: the same hit is quieter with Knob FX on.
  load("LP Filter");
  app.press("z"); // pad 1 feeds Knob FX
  const masked = state.project.knobFx.pads[0];
  app.press("f4"); // KNOB FX on: its page, K1-K3 play it
  for (let i = 0; i < 100; i++) app.press("h"); // K1 Frequency down
  dump("knobfx");
  const freq = state.project.knobFx.params[0];
  app.press("f1"); // SAMPLE: K1 still belongs to Knob FX
  const start = padAt(state, 0).start;
  app.press("y");
  dump("knobfx-sample");
  const knobsOwned = state.project.knobFx.params[0] > freq && padAt(state, 0).start === start && shown().includes("Frequency");
  const level = () => {
    link.stopAll();
    app.advance(600); // a second press of the same key is not a key repeat
    render(4096);
    app.press("z");
    host.render(8192);
    return host.status.peakL;
  };
  const wet = level();
  app.press("f4"); // KNOB FX off
  const dry = level();
  const knobFx = log("knobFx", masked && knobsOwned && !state.project.knobFx.on && wet < dry * 0.7, { masked, knobsOwned, wet, dry });

  // --- Pad FX: a click holds an effect (height = pressure), letting go releases it; B1 latches.
  app.press("f3");
  const pad3 = state.hits.find((h) => h.id === "pad3")?.rect;
  let clicked = false;
  if (pad3) {
    app.input(`\x1b[<0;${at(pad3)}M`);
    render();
    const on = link.fxEcho.padFx.engaged.includes(2);
    app.input(`\x1b[<32;${at(pad3, pad3.rows - 1)}M`); // drag down: less pressure
    app.input(`\x1b[<0;${at(pad3, pad3.rows - 1)}m`);
    render();
    clicked = on && !link.fxEcho.padFx.engaged.includes(2) && state.fx.held.size === 0;
  } else {
    app.press("c");
    render();
    const on = link.fxEcho.padFx.engaged.includes(2);
    letGo();
    clicked = on && !link.fxEcho.padFx.engaged.includes(2);
  }
  dump("padfx");
  const faces = shown().includes("FLANG") && shown().includes("REVE");
  app.press("y"); // K1 edits the last touched effect: Flanger Rate
  const edited = state.project.padFx.params[2][0] > 0.5 && shown().includes("Rate");
  app.press("7"); // B1 LATCH
  app.press("v"); // pad 4 Phaser
  letGo();
  const latched = link.fxEcho.padFx.latch && link.fxEcho.padFx.latched.includes(3) && link.fxEcho.padFx.engaged.includes(3);
  app.press("v"); // a latched pad tapped again lets go
  render();
  const unlatched = !link.fxEcho.padFx.engaged.includes(3);
  for (const key of "zxcqw") app.press(key); // five latched effects: the oldest is bypassed
  render();
  const five = link.fxEcho.padFx.engaged.length === 5 && link.fxEcho.padFx.active.length === 4 && !link.fxEcho.padFx.active.includes(0);
  letGo(); // the keys let go: latched effects stay
  app.press("7"); // LATCH off releases them all
  render();
  const padFx = log("padFx", clicked && faces && edited && latched && unlatched && five && link.fxEcho.padFx.engaged.length === 0 && !state.project.padFx.latch, {
    clicked,
    faces,
    edited,
    latched,
    unlatched,
    five,
    echo: link.fxEcho.padFx,
  });

  // --- Flex Beat: pad 2 runs Chop 8ths in the engine; B3 quantize, K1 mode.
  app.press("escape");
  app.press("tab");
  app.press("f3");
  app.press("space"); // Flex Beat works on the playing sequence
  app.press("x");
  render();
  dump("flexbeat");
  const flexOn = link.fxEcho.flexPad === 1 && shown().includes("CHOP 8THS");
  app.press("9"); // B3 quantize off
  app.press("y"); // K1 Loop
  app.press("z"); // pad 1 Empty
  render();
  app.press("space");
  const flex = log("flex", state.mode === "flexbeat" && flexOn && !state.project.flexBeat.quantize && state.project.flexBeat.mode === "loop" && link.fxEcho.flexPad === 0, {
    flexOn,
    flex: state.project.flexBeat,
    echo: link.fxEcho.flexPad,
  });

  // --- Compressor: Amount and In Boost up; the same hit renders at another level once B3 engages it.
  app.press("escape");
  app.press("A"); // SHIFT+PAD 5
  for (let i = 0; i < 100; i++) app.press("i"); // K3 Amount
  for (let i = 0; i < 100; i++) app.press("I"); // SHIFT+K3 In Boost
  const bypassed = level();
  app.press("9"); // B3: engage
  const engaged = level();
  app.press("7"); // B1 COLOR
  dump("compressor");
  const comp = log("compressor", state.mode === "compressor" && !state.project.compressor.bypass && state.project.compressor.color && Math.abs(engaged - bypassed) > 0.05 * bypassed && shown().includes("In Boost"), {
    bypassed,
    engaged,
    c: state.project.compressor,
  });
  app.press("9");
  link.stopAll();

  // Effect settings survive a save/load and a fresh engine project.
  const saved = validProject(JSON.parse(JSON.stringify(state.project)));
  const persists = saved.knobFx.type === "LP Filter" && saved.padFx.params[2][0] === state.project.padFx.params[2][0] && saved.flexBeat.mode === "loop" && saved.compressor.color;

  return { knobLoad, knobFx, padFx, flex, compressor: comp, persists, ...(await midiChecks(state, app, render)) };
}

async function midiChecks(state: State, app: TestApp, render: () => void): Promise<Record<string, boolean>> {
  const shown = () => app.screen().join("\n");
  app.press("escape");
  app.press("F"); // SHIFT+PAD 8: MIDI CONFIG
  if (process.env.TERM_MPC_DUMP?.split(",").includes("midiconfig")) console.log(`===== MIDICONFIG =====\n${shown()}\n`);
  const page = state.mode === "midiconfig" && shown().includes("Fader Takeover") && !shown().includes("MIDI Port");
  app.press("enter"); // select Parameter Takeover
  app.press("right"); // Scaled -> Instant
  app.press("right"); // -> Pickup
  const editing = state.fx.midiEdit && shown().includes("[Pickup]");
  app.press("enter"); // confirm
  app.press("right"); // the encoder moves between settings again
  const rowMoved = state.fx.midiRow === 1;
  app.press("left");
  const set = editing && rowMoved && state.project.takeover.params === "pickup";

  // Pickup: after keys move START away, dragging K1 does nothing until it crosses the value.
  app.press("f1");
  const pad = padAt(state, state.cursor);
  const drag = (to: number) => turnControl(state, "k1", 0, { to, drag: true });
  drag(0.2);
  const first = Math.abs(pad.start - 0.2) < 0.01;
  for (let i = 0; i < 60 && pad.start < 0.395; i++) app.press("y"); // keys: START to 0.4
  app.settle();
  const arrow = state.hits.some((h) => h.id === "k1") ? shown().includes("▶") : true;
  drag(0.3);
  const held = Math.abs(pad.start - 0.4) < 0.01;
  drag(0.5); // crosses 0.4: picked up
  const picked = Math.abs(pad.start - 0.5) < 0.01;
  pad.start = 0;
  const takeover = page && set && first && arrow && held && picked;
  if (!takeover) console.log("takeover:", { page, set, first, arrow, held, picked, start: pad.start });

  // RESET SETTINGS and RESET DATA, each behind B3 YES / B1 NO.
  app.press("F");
  for (let i = 0; i < 3; i++) app.press("right");
  app.press("enter");
  app.press("9"); // YES
  const settings = state.project.takeover.params === "scaled";
  let data = true;
  const env = process.env;
  const temp = [tmpdir(), "/tmp", "/private/tmp"].map((d) => resolve(d) + "/");
  const scratch = (p: string | undefined) => !!p && temp.some((t) => resolve(p).startsWith(t));
  if (scratch(env.TERM_MPC_STATE) && scratch(env.TERM_MPC_RECORD_DIR) && scratch(env.TERM_MPC_PROJECTS_DIR)) {
    const rec = env.TERM_MPC_RECORD_DIR;
    const proj = join(env.TERM_MPC_PROJECTS_DIR, "smoke-demo");
    mkdirSync(rec, { recursive: true });
    mkdirSync(proj, { recursive: true });
    mkdirSync(dirname(env.TERM_MPC_STATE), { recursive: true });
    writeFileSync(join(rec, "smoke-take.wav"), "x");
    writeFileSync(join(rec, "smoke-notes.txt"), "x");
    writeFileSync(join(proj, "project.json"), "{}");
    writeFileSync(join(proj, "kick.wav"), "x");
    const working = join(env.TERM_MPC_PROJECTS_DIR, ".working");
    mkdirSync(join(working, "samples"), { recursive: true });
    writeFileSync(join(working, "project.json"), "{}");
    writeFileSync(join(working, "samples", "rec-A1.wav"), "x");
    writeFileSync(join(env.TERM_MPC_PROJECTS_DIR, "settings.json"), "{}");
    writeFileSync(env.TERM_MPC_STATE, "{}");
    state.project.bpm = 99;
    app.press("right");
    app.press("enter");
    const asked = shown().includes("RESET DATA?");
    app.press("7"); // NO
    const kept = existsSync(join(rec, "smoke-take.wav")) && state.project.bpm === 99;
    app.press("enter");
    app.press("9"); // YES
    render();
    data =
      asked &&
      kept &&
      !existsSync(join(rec, "smoke-take.wav")) &&
      existsSync(join(rec, "smoke-notes.txt")) &&
      !existsSync(proj) &&
      !existsSync(working) &&
      !existsSync(join(env.TERM_MPC_PROJECTS_DIR, "settings.json")) &&
      !existsSync(env.TERM_MPC_STATE) &&
      state.project.bpm === 120;
    if (!data) console.log("resetData:", { asked, kept, bpm: state.project.bpm });
  } else {
    console.log("resetData: skipped (state, record and projects paths must all be under a temp folder)");
  }
  return { takeover, resets: settings && data, ...defaultTakeover(state, app) };
}

/** The default modes after RESET SETTINGS: Scaled K1-K3 on a stepped parameter, Pickup on the fader. */
function defaultTakeover(state: State, app: TestApp): Record<string, boolean> {
  const p = state.project;
  const modes = p.takeover.params === "scaled" && p.takeover.fader === "pickup";
  state.fx.touch = {};
  app.press("f2"); // Sequence screen: K3 RT Swing, 26 steps
  app.advance(600);
  p.rtSwing = 55;
  const k3 = (to: number) => turnControl(state, "k3", 0, { to, drag: true });
  k3(0.2);
  const grabbed = p.rtSwing === 55;
  for (let i = 0; i < 10; i++) app.press("i"); // keys: 65 %
  const moved = p.rtSwing === 65;
  const arrow = !state.hits.some((h) => h.id === "k3") || app.screen().join("\n").includes("▶65%");
  const seen: number[] = [];
  for (let i = 1; i <= 20; i++) {
    k3(0.2 + (0.4 * i) / 20);
    seen.push(p.rtSwing);
  }
  const scaled = modes && grabbed && moved && arrow && seen[9] > 65 && seen.every((v, i) => i === 0 || v >= seen[i - 1]) && seen.at(-1)! < 75;
  if (!scaled) console.log("scaledTakeover:", { modes, grabbed, moved, arrow, seen });

  app.press("f1");
  app.advance(600);
  p.fader = "padVolume";
  p.faderOn = true;
  const pad = padAt(state, state.cursor);
  const fader = (to: number) => turnControl(state, "fader", 0, { to, drag: true });
  fader(0.5);
  const at = pad.volumeDb;
  for (let i = 0; i < 6; i++) app.press("o"); // keys move the volume up 6 dB
  const keyed = pad.volumeDb;
  fader(0.45);
  const held = pad.volumeDb === keyed && /FADER: move it/.test(state.status);
  fader(0.7); // crosses the value: picked up
  const picked = Math.abs(pad.volumeDb - (-74 + 0.7 * 80)) < 0.11;
  const faderTakeover = keyed === at + 6 && held && picked;
  if (!faderTakeover) console.log("faderTakeover:", { at, keyed, held, picked, db: pad.volumeDb, status: state.status });
  return { scaledTakeover: scaled, faderTakeover };
}
