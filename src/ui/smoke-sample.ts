// Headless checks of the Sample pages, Chop, Sample Record and their menus.
// Every knob turn must change the model and reach the engine; input is fed
// as a synthetic tone, never from a device.
import { createTestApp } from "tui";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { EngineCommand } from "../engine/engine.ts";
import { PROJECT_ROOT, link } from "./ctx.ts";
import { syncEngine } from "./edit.ts";
import { onKey } from "./keys.ts";
import { pressControl, turnControl } from "./controls.ts";
import { nameEntryText } from "./nameentry.ts";
import { PAGES } from "./screens/sample-params.ts";
import { detachEvents } from "./screens/sample-record.ts";
import { sui } from "./screens/sample-state.ts";
import { curSequence, makeState, padAt } from "./state.ts";
import { watchMeters } from "./transport.ts";
import { view } from "./view.ts";

type Cmd = EngineCommand & Record<string, unknown>;

export async function sampleSmoke(cols: number, rows: number): Promise<Record<string, boolean>> {
  const state = makeState();
  syncEngine(state);
  const app = createTestApp({ view: (f) => view(state, f), keys: (k, f) => onKey(state, k, f), mouse: true, heldKeys: true, columns: cols, rows });
  state.clock = () => app.frame.time;
  const host = link.host!;
  watchMeters(state, () => {});
  const sent: Cmd[] = [];
  const send = host.send.bind(host);
  host.send = (cmd) => {
    sent.push(cmd as Cmd);
    send(cmd);
  };
  const fails: string[] = [];
  const check = (name: string, ok: boolean, info?: unknown) => {
    if (!ok) fails.push(name + (info === undefined ? "" : ` ${JSON.stringify(info)}`));
    return ok;
  };
  const letGo = () => app.advance(600);
  const screen = () => app.screen().join("\n");
  const lastSetPad = (pad: number) => [...sent].reverse().find((c) => c.type === "setPad" && c.pad === pad) as { params: Record<string, unknown> } | undefined;
  const engineHas = (pad: number) => JSON.stringify(lastSetPad(pad)?.params) === JSON.stringify(state.project.pads[pad]);
  const feed = (seconds: number, amp: number) => {
    const n = 2048;
    for (let done = 0; done < seconds * 44100; done += n) {
      const l = new Float32Array(n);
      for (let i = 0; i < n; i++) l[i] = amp * Math.sin(((done + i) * 2 * Math.PI * 220) / 44100);
      link.feedInput(l, l.slice());
      host.render(n);
    }
    app.advance(20); // the record screen animates while a take runs
  };
  const bits = (rel: string) => {
    const buf = readFileSync(resolve(PROJECT_ROOT, rel));
    return buf.readUInt16LE(34);
  };
  const pathOf = (pad: number) => state.project.library.find((e) => e.id === state.project.pads[pad].sample)?.path ?? "";

  app.press("escape");
  app.press("f1");
  letGo();
  app.press("z"); // pad A1, the kick

  // ---- every Sample page: K and SHIFT+K change the pad (or kit) and the engine hears it ----
  const pageKeys = ["7", "7", "7", "8", "8", "9", "9"];
  let pagesOk = true;
  const up = ["y", "u", "i"];
  const down = ["h", "j", "k"];
  const shiftUp = ["Y", "U", "I"];
  const shiftDown = ["H", "J", "K"];
  for (let i = 0; i < PAGES.length; i++) {
    const page = PAGES[i];
    // B1 x3 visits Trim, Mix, Amp Env; B2 x2 Tune, Play; B3 x2 Filter, Filt Env.
    if (i > 0) app.press(pageKeys[i]);
    else {
      app.press("8");
      app.press("7");
    }
    pagesOk &&= check(`page ${page.name}`, state.knobPage === i, state.knobPage);
    for (const shift of [false, true]) {
      (shift ? page.shift : page.knobs).forEach((param, k) => {
        if (!param) return;
        const pad = padAt(state, 0);
        const before = JSON.stringify([pad, state.project.kitVolumeDb, sui(state).zoom]);
        sent.length = 0;
        app.press((shift ? shiftUp : up)[k]);
        let after = JSON.stringify([padAt(state, 0), state.project.kitVolumeDb, sui(state).zoom]);
        if (after === before) {
          app.press((shift ? shiftDown : down)[k]);
          after = JSON.stringify([padAt(state, 0), state.project.kitVolumeDb, sui(state).zoom]);
        }
        const label = `${page.name} ${shift ? "SHIFT+" : ""}K${k + 1}`;
        const zoom = label.includes("TRIM SHIFT");
        const kit = label === "MIX SHIFT+K2";
        const reached = zoom ? true : kit ? sent.some((c) => c.type === "kitVolume" && c.db === state.project.kitVolumeDb) : engineHas(0);
        pagesOk &&= check(label, after !== before && reached, { reached });
      });
    }
  }
  // Pitch warp makes Semi/Fine unavailable; SHIFT+PAD 15 toggles the mode.
  app.press("8"); // B2: TUNE (from FILT ENV)
  const tune = PAGES[state.knobPage].name === "TUNE";
  app.press("#"); // SHIFT+PAD 15 WARP: PITCH
  app.press("i"); // K3 warp on
  const fineBefore = padAt(state, 0).fine;
  app.press("u");
  const warp = check("warp pitch", tune && padAt(state, 0).warpMode === "pitch" && padAt(state, 0).fine === fineBefore && /unavailable/.test(state.status), state.status);
  app.press("#");
  padAt(state, 0).warp = "off";

  // Encoder push cycles the page's parameters, the encoder and -/+ adjust the selected one.
  app.press("7"); // TRIM
  app.press("enter"); // K2 END
  const selEnd = sui(state).sel.k === 1 && !sui(state).sel.shift;
  const end0 = padAt(state, 0).end;
  app.press("left");
  const end1 = padAt(state, 0).end;
  app.press("-");
  const encoder = check("encoder", selEnd && end1 < end0 && padAt(state, 0).end < end1 && engineHas(0), { selEnd, end0, end1 });
  app.press("shift+enter"); // back to K1 START
  const backSel = check("encoder back", sui(state).sel.k === 0 && !sui(state).sel.shift, sui(state).sel);

  // Icons: loop, 16 Levels with its type, Full Level; Loop Lock; a muted pad greys (state only).
  app.press("g"); // LOOP
  app.press("6"); // 16 LEVELS
  app.press("^"); // SHIFT+16 LEVELS: type
  app.press("Z"); // SHIFT+PAD 1 FULL LEVEL
  const lcd = screen();
  // The Loop and 16 icons are always drawn: lit means bold and not dim.
  const lit = (icon: string) => {
    const at = app.find(`[${icon}]`);
    return !!at && app.cell(at.x + 1, at.y).bold && !app.cell(at.x + 1, at.y).dim;
  };
  const icons = check("icons", lit("↻") && lit("16") && lcd.includes("16:FILT") && lcd.includes("FULL") && padAt(state, 0).loop, lcd.split("\n").find((l) => l.includes("KICK")));
  app.press("6");
  app.press("Z");
  app.press("g");
  app.press("&"); // SHIFT+B1 LOOP LOCK off
  const loopLock = check("loop lock", !padAt(state, 0).loopLock && engineHas(0));
  app.press("&");

  // ---- destructive edits ----
  const kickId = padAt(state, 0).sample;
  for (let i = 0; i < 20; i++) app.press("y"); // Start up 20 %
  const frames = link.buffers.get(kickId!)!.frames;
  app.press("!"); // SHIFT+PAD 13 TRIM SAMPLE
  const trimmed = link.buffers.get(padAt(state, 0).sample!);
  const trim = check("trim", padAt(state, 0).sample !== kickId && padAt(state, 0).start === 0 && !!trimmed && Math.abs(trimmed.frames - frames * 0.8) < frames * 0.02 && bits(pathOf(0)) === 24 && sent.some((c) => c.type === "loadSample"), {
    frames,
    now: trimmed?.frames,
  });
  const beforeNorm = padAt(state, 0).sample;
  app.press("*"); // SHIFT+B2 NORMALIZE
  const normAudio = link.buffers.get(padAt(state, 0).sample!);
  let peak = 0;
  for (const v of normAudio?.l ?? []) peak = Math.max(peak, Math.abs(v));
  const normalize = check("normalize", padAt(state, 0).sample !== beforeNorm && peak > 0.98 && peak <= 1.0001, peak);

  // ---- CHOP ----
  app.press("5");
  const chopOn = state.mode === "chop" && padAt(state, 0).chop.on && state.slices.length === padAt(state, 0).chop.points.length + 1;
  for (let i = 0; i < 4; i++) app.press("k"); // K3 type -> THRESHOLD
  for (let i = 0; i < 2; i++) app.press("i"); // -> REGIONS 8
  const regions = padAt(state, 0).chop.type === "regions8" && padAt(state, 0).chop.points.length === 8 && engineHas(0);
  sent.length = 0;
  app.press("c"); // slice 3 plays and is selected
  const slicePlay = state.cursor === 2 && sent.some((c) => c.type === "padDown" && c.pad === 0 && c.slice === 2);
  const p3 = padAt(state, 0).chop.points[2];
  app.press("y"); // K1 slice start
  const moved = padAt(state, 0).chop.points[2] > p3 && padAt(state, 0).chop.type === "manual" && engineHas(0);
  app.press("*"); // SHIFT+B2 SPLIT
  const split = padAt(state, 0).chop.points.length === 9;
  app.press("("); // SHIFT+B3 MERGE
  const merge = padAt(state, 0).chop.points.length === 8;
  app.press("backspace");
  app.press("v"); // ERASE + pad 4 removes slice 4
  const erase = padAt(state, 0).chop.points.length === 7;
  const free = state.project.pads.findIndex((p) => !p.sample);
  app.press("&"); // SHIFT+B1 EXTRACT
  const extract = !!state.project.pads[free]?.sample && link.buffers.has(state.project.pads[free].sample!);
  for (let i = 0; i < 4; i++) app.press("k");
  const th0 = padAt(state, 0).chop.threshold;
  app.press("I"); // SHIFT+K3 threshold
  const threshold = padAt(state, 0).chop.type === "threshold" && padAt(state, 0).chop.threshold === th0 + 1 && engineHas(0);
  const chop = check("chop", chopOn && regions && slicePlay && moved && split && merge && erase && extract && threshold, { chopOn, regions, slicePlay, moved, split, merge, erase, extract, threshold });
  const chopLcd = screen();

  // Manual: PAD 1 plays the sample, later taps drop slice points at the engine's playhead.
  for (let i = 0; i < 4; i++) app.press("i"); // -> MANUAL
  sent.length = 0;
  app.press("z");
  host.render(4410);
  app.press("x");
  host.render(4410);
  app.press("c");
  host.render(512);
  app.settle();
  const manual = check("manual chop", sent.some((c) => c.type === "chopPlay") && sent.filter((c) => c.type === "chopMark").length === 2 && padAt(state, 0).chop.points.length === 3, padAt(state, 0).chop.points);
  app.advance(5000); // the marking window ends; pads play slices again

  // Slices record into the sequence.
  app.press("f10");
  app.press("space");
  host.render(11025);
  app.press("x");
  host.render(512);
  app.settle();
  app.press(".");
  host.render(256);
  const sliceRec = check("slice recorded", curSequence(state).events.some((e) => e.pad === 0 && e.slice === 1), curSequence(state).events);

  // ---- SAMPLE RECORD ----
  app.press("f9");
  const focused = state.mode === "record" && sent.some((c) => c.type === "recConfig" && c.focused === true);
  app.press("y"); // K1 source: first entry, the system-audio shortcut
  for (let i = 0; i < 3; i++) app.press("y"); // ... to RESAMPLE
  const resampleSrc = state.project.record.source === "resample" && screen().includes("RESAMPLE");
  app.press("h"); // back to "smoke device"
  app.press("u"); // K2 Rec Length SEQ
  const seqLen = state.project.record.length === "seq";
  app.press("j");
  for (let i = 0; i < 56; i++) app.press("i"); // K3 threshold to -40 dB
  app.press("7"); // B1 monitor AUTO -> ON
  const monitor = state.project.record.monitor === "on";
  app.press("7");
  app.press("7"); // OFF -> AUTO
  const cfg = [...sent].reverse().find((c) => c.type === "recConfig");
  const settings = check(
    "record settings",
    focused && resampleSrc && seqLen && monitor && state.project.record.source === "smoke device" && state.project.record.thresholdDb === -40 && cfg?.thresholdDb === -40 && cfg?.source === "smoke device" && cfg?.monitor === "auto",
    { focused, resampleSrc, seqLen, monitor, src: state.project.record.source, th: state.project.record.thresholdDb, cfg },
  );
  feed(0.1, 0.002); // under the threshold
  const quiet = link.status?.rec?.signal === false;
  feed(0.1, 0.5);
  const indicator = check("threshold indicator", quiet && link.status?.rec?.signal === true && state.meters.input > 0.3, { quiet, signal: link.status?.rec?.signal, input: state.meters.input });

  const before2 = padAt(state, 1).sample;
  app.press("x"); // pad 2: armed, starts on the threshold
  feed(0.3, 0.5);
  const recording = link.status?.rec?.state === "recording" && screen().includes("● REC");
  app.press("c"); // another pad drops a chop point
  feed(0.3, 0.5);
  app.press("x"); // the same pad stops; stays in Sample Record
  host.render(256);
  app.settle();
  const take = padAt(state, 1).sample !== before2 && padAt(state, 1).chop.points.length === 2 && state.mode === "record" && bits(pathOf(1)) === 24 && existsSync(resolve(PROJECT_ROOT, pathOf(1)));
  const takeOk = check("record take", recording && take, { recording, take, status: state.status });

  const before3 = padAt(state, 2).sample;
  app.press("c");
  feed(0.2, 0.5);
  app.press("."); // STOP: take kept, still in Sample Record
  host.render(256);
  app.settle();
  const stopLand = padAt(state, 2).sample !== before3 && state.mode === "record";
  const before4 = padAt(state, 3).sample;
  app.press("v");
  feed(0.2, 0.5);
  app.press("f9"); // SAMPLE RECORD: take kept, lands in Sample Mode on it
  host.render(256);
  app.settle();
  const recLand = padAt(state, 3).sample !== before4 && state.mode === "sample" && state.cursor === 3;
  const landing = check("landing modes", stopLand && recLand, { stopLand, recLand, mode: state.mode });

  const freePad = state.project.pads.findIndex((p) => !p.sample);
  app.press("shift+f9"); // RECALL
  host.render(256);
  app.settle();
  const recall = check("recall", freePad >= 0 && !!state.project.pads[freePad].sample && (link.buffers.get(state.project.pads[freePad].sample!)?.frames ?? 0) > 44100, state.status);

  // ---- Input Config, Fader, Save Sample, Resample ----
  app.press("tab");
  app.press("f1"); // SHIFT+SAMPLE: INPUT CONFIG
  const inConfig = state.mode === "inputconfig";
  for (let i = 0; i < 4; i++) app.press("right"); // Rec Input FX row
  sent.length = 0;
  app.press("=");
  const fx = state.project.record.inputFx && sent.some((c) => c.type === "recConfig" && c.inputFx === true);
  app.press("9"); // B3 back
  const inputConfig = check("input config", inConfig && fx && state.mode === "sample", { inConfig, fx, mode: state.mode });

  app.press("Q"); // SHIFT+PAD 9 FADER
  const inFader = state.mode === "fader";
  app.press("right");
  app.press("enter");
  const pan = state.project.fader === "pan";
  app.press("9");
  const off = !state.project.faderOn;
  app.press("9");
  app.press("7"); // B1 back
  const pan0 = padAt(state, state.cursor).pan;
  app.press("o");
  const fader = check("fader menu", inFader && pan && off && state.project.faderOn && state.mode === "sample" && padAt(state, state.cursor).pan !== pan0, { inFader, pan, off });
  state.project.fader = "padVolume";

  const pathBefore = pathOf(state.cursor);
  app.press(":"); // SHIFT+SAMPLE SELECT: SAVE SAMPLE, in the shared name entry
  const inSave = state.mode === "nameentry" && app.screen().join("\n").includes("SAVE SAMPLE") && nameEntryText(state) !== "";
  pressControl(state, "b1"); // B1 cancels back to the sample page, nothing written
  const cancelled = state.mode === "sample" && pathOf(state.cursor) === pathBefore;
  app.press(":");
  pressControl(state, "shift");
  pressControl(state, "b2"); // SHIFT+B2 clears
  turnControl(state, "encoder", 1, { shift: true }); // encoder: A
  pressControl(state, "encoder"); // push: next
  app.type("B");
  pressControl(state, "b3"); // DO IT
  const saved = pathOf(state.cursor);
  const save = check("save sample", inSave && cancelled && /AB(-\d+)?\.wav$/.test(saved) && bits(saved) === 24 && state.mode === "sample", { inSave, cancelled, saved });

  app.press("E"); // SHIFT+PAD 11 RESAMPLE
  const inResample = state.mode === "resample";
  app.press("4"); // pad 16 gets the sequence
  for (let i = 0; i < 100 && sui(state).rendering >= 0; i++) await new Promise((r) => setTimeout(r, 50));
  const resample = check("resample", inResample && !!padAt(state, 15).sample && (link.buffers.get(padAt(state, 15).sample!)?.frames ?? 0) === 176400 && state.mode === "sample", state.status);

  host.send = send;
  detachEvents();
  if (process.env.TERM_MPC_DUMP?.split(",").includes("samplechop")) console.log(`===== SAMPLE CHOP =====\n${chopLcd}\n`);
  if (fails.length) console.log("sample smoke:", fails);
  return {
    samplePages: pagesOk && warp,
    sampleEncoder: encoder && backSel,
    sampleIcons: icons && loopLock,
    sampleEdits: trim && normalize,
    chop: chop && chopLcd.includes("slices"),
    chopManual: manual && sliceRec,
    recordSettings: settings && indicator,
    recordTake: takeOk && landing,
    recall,
    inputConfig,
    faderMenu: fader,
    saveSample: save,
    resample,
  };
}

