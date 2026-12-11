// SAMPLE RECORD on the engine's recorder: K1 Source, K2 Rec Length, K3
// Threshold, B1 Monitor, pad taps start/stop/chop a take, SHIFT+SAMPLE
// RECORD recalls the last 25 s. Takes and recalls come back from the engine
// as `capture` events and are written here as 24-bit WAVs on their pad.
import { drawMeter, text, type Frame, type Rect, type StyleInput } from "tui";
import { cleanPoints } from "../../chop.ts";
import { landingMode, RESAMPLE_SOURCE, type RecCapture, type RecStatus } from "../../engine/record.ts";
import type { EngineEvent } from "../../engine/engine.ts";
import { PADS_PER_BANK } from "../../model.ts";
import { inputSources, listAudioDevices, streamInput, type AudioDevice, type InputSource } from "../../sampler.ts";
import { nextFreePad } from "../../sampleedit.ts";
import { SMOKE, link, rt } from "../ctx.ts";
import { pushUndo, syncEngine } from "../edit.ts";
import { C, type State, clamp, globalPad, patternLen } from "../state.ts";
import { tempo } from "./seqtools.ts";
import { applyMark } from "./chop.ts";
import { setScreen } from "./index.ts";
import { globalName } from "./record.ts";
import { freshPatch, storeAudio } from "./sample-edits.ts";
import { knobOf, list, num, type Param } from "./sample-params.ts";
import { sui } from "./sample-state.ts";
import { boxFor } from "./sample.ts";
import type { Screen } from "./types.ts";

/** Devices listed under SMOKE, so no device is ever queried or opened there. */
export const SMOKE_DEVICES: AudioDevice[] = [
  { index: 0, name: "smoke device" },
  { index: 1, name: "BlackHole 16ch" },
];

// ---- engine events ----

const hosts = new WeakSet<object>();
let active: State | null = null;

/** Stops routing events (a smoke run's state is done). */
export function detachEvents(): void {
  active = null;
}

/** Routes recorder and chop events to `state` (the one on screen). */
export function attachEvents(state: State): void {
  active = state;
  const host = link.host;
  if (!host || hosts.has(host)) return;
  hosts.add(host);
  host.onEvents((events) => {
    if (active) onEngineEvents(active, events);
  });
}

function onEngineEvents(state: State, events: EngineEvent[]): void {
  let edited = false;
  let shown = false;
  for (const ev of events) {
    switch (ev.type) {
      case "capture":
        onCapture(state, ev as unknown as RecCapture);
        edited = true;
        break;
      case "recallEmpty":
        state.status = "RECALL: nothing captured from this source yet (input is heard while SAMPLE RECORD is open or Monitor is On)";
        shown = true;
        break;
      case "recEmpty": {
        const e = ev as unknown as { pad: number; waiting: boolean; thresholdDb: number };
        state.status = e.waiting
          ? `nothing recorded on pad ${globalName(e.pad)}: the input never rose above the ${e.thresholdDb} dB threshold (K3 lowers it)`
          : `nothing recorded on pad ${globalName(e.pad)}: no audio arrived from the input before the stop`;
        sui(state).takePad = -1;
        shown = true;
        break;
      }
      case "chopMark": {
        const e = ev as unknown as { pad: number; point: number };
        applyMark(state, e.pad, e.point);
        edited = true;
        break;
      }
      case "sampleRec": {
        if ((ev as unknown as RecStatus).state === "idle") sui(state).takePad = -1;
        shown = true;
        break;
      }
    }
  }
  if (edited) syncEngine(state);
  if (edited || shown) {
    updateStream(state);
    rt.appRef?.redraw();
  }
}

function onCapture(state: State, ev: RecCapture): void {
  const ui = sui(state);
  const name = globalName(ev.pad);
  pushUndo(state);
  const points = ev.points.length > 1 ? cleanPoints(ev.points) : [0];
  const rel = storeAudio(state, ev.pad, { l: ev.l, r: ev.r, frames: ev.l.length }, ev.kind === "recall" ? `recall-${name}` : `rec-${name}`, freshPatch(points));
  const secs = (ev.l.length / 44100).toFixed(2);
  const chops = points.length > 1 ? ` · ${points.length} slices` : "";
  state.status = `${ev.kind === "recall" ? "recalled" : "recorded"} → pad ${name} · ${secs}s${chops} · ${rel}`;
  ui.takePad = -1;
  if (ev.kind === "record" && ev.stop && landingMode(ev.stop) === "sample") selectGlobal(state, ev.pad, true);
}

/** Selects a global pad (its bank too); `toSample` also goes to Sample Mode. */
function selectGlobal(state: State, pad: number, toSample: boolean): void {
  state.bank = Math.floor(pad / PADS_PER_BANK);
  if (toSample && state.mode !== "sample") setScreen(state, "sample");
  state.cursor = pad % PADS_PER_BANK;
}

// ---- sources and the input stream ----

/** K1 Source choices: the macOS inputs, the system-audio shortcut and Resample. */
export function sourceList(state: State): InputSource[] {
  const ui = sui(state);
  if (ui.sources) return ui.sources;
  if (SMOKE) return (ui.sources = sourcesOf(SMOKE_DEVICES));
  if (!ui.listing) {
    ui.listing = true;
    listAudioDevices().then((devices) => {
      ui.sources = sourcesOf(devices);
      ui.listing = false;
      updateStream(state);
      rt.appRef?.redraw();
    });
  }
  return inputSources([]);
}

/** The system-audio shortcut stands in for its own device, so each device is listed once. */
function sourcesOf(devices: readonly AudioDevice[]): InputSource[] {
  const all = inputSources(devices);
  const system = all.find((s) => s.kind === "system");
  return system ? all.filter((s) => s.kind !== "device" || s.source !== system.source) : all;
}

export function currentSource(state: State): InputSource | null {
  const src = state.project.record.source;
  const all = sourceList(state);
  if (src) return all.find((s) => s.source === src) ?? { label: src, source: src, index: -1, kind: "device" };
  // A saved name wins over its index, which may belong to another device now.
  if (state.inputName) return all.find((s) => s.source === state.inputName) ?? null;
  if (state.inputIndex !== null) return all.find((s) => s.index === state.inputIndex) ?? null;
  return null;
}

export function setSource(state: State, s: InputSource): void {
  state.project.record.source = s.source;
  if (s.kind !== "resample") {
    state.inputIndex = s.index;
    state.inputName = s.source;
  }
  updateStream(state);
}

/** A take is waiting or recording (as the engine last said, or just started here). */
/** One pass of the current sequence at the tempo in force (Rec Length SEQ). */
function seqSeconds(state: State): number {
  return (patternLen(state) * 60) / tempo(state) / 4;
}

export function takeActive(state: State): boolean {
  const rec = link.status?.rec;
  return (rec !== undefined && rec.state !== "idle") || sui(state).takePad >= 0;
}

/** Input is streamed while Sample Record is open, Monitor is On, or a take runs. Never under SMOKE. */
export function updateStream(state: State, leaving = false): void {
  if (SMOKE || link.fallback) return;
  const ui = sui(state);
  const src = currentSource(state);
  const want =
    !!src && src.kind !== "resample" && src.index >= 0 && ((!leaving && (state.mode === "record" || state.mode === "inputconfig")) || state.project.record.monitor === "on" || takeActive(state));
  if (src?.kind === "device" && src.index < 0 && ui.sources && state.mode === "record") {
    state.status = `input ${src.label} is not connected — K1 or ctrl+d picks another`;
  }
  if (ui.stream && (!want || ui.streamIndex !== src?.index)) {
    ui.stream.stop();
    ui.stream = null;
    ui.streamIndex = -1;
  }
  if (!want || ui.stream || !src) return;
  ui.streamIndex = src.index;
  const stream = streamInput(
    src.index,
    (l, r) => link.feedInput(l, r),
    (error) => {
      // A stopped stream closes later; it must not drop the one that replaced it.
      if (ui.stream !== stream) return;
      ui.stream = null;
      ui.streamIndex = -1;
      if (error) state.status = `input ${src.label}: ${error}`;
      rt.appRef?.redraw();
    },
    src.source,
  );
  ui.stream = stream;
}

export function stopStream(state: State): void {
  const ui = sui(state);
  ui.stream?.stop();
  ui.stream = null;
  ui.streamIndex = -1;
}

// ---- parameters ----

const sourceParam: Param = {
  label: () => "SOURCE",
  display: (s) => (currentSource(s)?.label ?? "none").toUpperCase(),
  meter: (s) => {
    const all = sourceList(s);
    const at = all.findIndex((x) => x.source === currentSource(s)?.source);
    return all.length > 1 ? Math.max(0, at) / (all.length - 1) : 0;
  },
  step: (s, _p, dir) => {
    const all = sourceList(s);
    const cur = currentSource(s);
    const at = all.findIndex((x) => x.source === cur?.source);
    setSource(s, all[clamp(at < 0 ? 0 : at + Math.sign(dir), 0, all.length - 1)]);
  },
};

const lengthParam = list({
  label: "REC LENGTH",
  values: ["free", "seq"] as const,
  get: (s) => s.project.record.length,
  put: (s, _p, v) => (s.project.record.length = v),
  fmt: (v) => v.toUpperCase(),
});

const thresholdParam = num({
  label: "THRESHOLD",
  min: -96,
  max: 0,
  step: 1,
  get: (s) => s.project.record.thresholdDb,
  put: (s, _p, v) => (s.project.record.thresholdDb = v),
  fmt: (v) => `${v}dB`,
});

const MONITORS = ["off", "auto", "on"] as const;
const monitorParam = list({
  label: "MONITOR",
  values: MONITORS,
  get: (s) => s.project.record.monitor,
  put: (s, _p, v) => {
    s.project.record.monitor = v;
    updateStream(s);
  },
});

const inputFxParam = list({
  label: "REC INPUT FX",
  values: [false, true],
  get: (s) => s.project.record.inputFx,
  put: (s, _p, v) => (s.project.record.inputFx = v),
  fmt: (v) => (v ? "ON" : "OFF"),
});

/** Input Config rows, in the guide's order. */
export const CONFIG_PARAMS: Param[] = [sourceParam, monitorParam, thresholdParam, lengthParam, inputFxParam];

export function cycleMonitor(state: State): void {
  const at = MONITORS.indexOf(state.project.record.monitor);
  state.project.record.monitor = MONITORS[(at + 1) % MONITORS.length];
  updateStream(state);
  state.status = `monitor ${state.project.record.monitor.toUpperCase()}`;
}

// ---- actions ----

export function recordTap(state: State, local: number): void {
  attachEvents(state);
  const pad = globalPad(state, local);
  const idle = !takeActive(state);
  link.recPad(pad);
  if (idle) {
    sui(state).takePad = pad;
    updateStream(state);
    state.status = `● pad ${globalName(pad)}: tap it again, STOP or SAMPLE REC to stop · other pads chop`;
  } else if (pad !== (link.status?.rec?.pad ?? sui(state).takePad)) state.status = "chop point";
}

/** SAMPLE RECORD: stops a take and lands in Sample Mode on it; else enters or leaves Sample Record. */
export function sampleRecordButton(state: State): void {
  if (takeActive(state)) {
    const rec = link.status?.rec;
    const pad = rec && rec.pad >= 0 ? rec.pad : sui(state).takePad;
    link.recStop("sampleRecord");
    if (pad >= 0) selectGlobal(state, pad, false);
    setScreen(state, "sample");
    state.status = "recording stopped — the take lands on its pad";
    return;
  }
  setScreen(state, state.mode === "record" ? "sample" : "record");
}

/** STOP also ends a take (landing stays in Sample Record). */
export function stopTake(state: State): void {
  if (takeActive(state)) link.recStop("stop");
}

/** SHIFT+SAMPLE RECORD: the source's last 25 s onto the next free pad. */
export function recall(state: State): void {
  attachEvents(state);
  const pad = nextFreePad(state.project.pads, state.bank * PADS_PER_BANK);
  if (pad < 0) {
    state.status = "RECALL: no free pad";
    return;
  }
  link.sampleRecall(pad);
  state.status = `RECALL → pad ${globalName(pad)}`;
}

// ---- screen ----

export const recordScreen: Screen = {
  id: "record",
  title: "SAMPLE RECORD",
  draw: (state, frame, rect) => drawRecord(state, frame, rect),
  knobs: (state) => [knobOf(state, sourceParam, 0, false), knobOf(state, lengthParam, 1, false), knobOf(state, thresholdParam, 2, false)],
  buttons: (state) => [{ label: `MON ${state.project.record.monitor.toUpperCase()}`, press: () => cycleMonitor(state), active: state.project.record.monitor !== "off" }, null, null],
  push: { label: "record pad", press: (state) => recordTap(state, state.cursor) },
  padRole: (state) => (takeActive(state) ? "stop the take (its pad) or drop a chop point" : "start recording into that pad"),
  pad: (state, local) => {
    recordTap(state, local);
    return true;
  },
  enter: (state) => {
    attachEvents(state);
    sourceList(state);
    link.setRecFocus(true);
    updateStream(state);
    state.status = "tap a pad to record into it · K1 source · K2 length · K3 threshold · B1 monitor";
  },
  leave: (state) => {
    link.setRecFocus(false);
    updateStream(state, true);
  },
};

const fmtTime = (secs: number) => `${String(Math.floor(secs / 60)).padStart(2, "0")}:${(secs % 60).toFixed(1).padStart(4, "0")}`;
const dbOf = (peak: number) => (peak > 0 ? 20 * Math.log10(peak) : -Infinity);
const meterOf = (db: number) => (db === -Infinity ? 0 : clamp((db + 96) / 96, 0, 1));

function drawRecord(state: State, frame: Frame, rect: Rect): void {
  const inside = boxFor(state, frame, rect, "SAMPLE RECORD");
  const rec = link.status?.rec;
  const take = takeActive(state);
  if (take) frame.animate();
  const w = inside.columns;
  const x = inside.x + 1;
  let y = inside.y;
  const end = inside.y + inside.rows;
  const row = (label: string, value: string, fg: StyleInput["fg"] = C.text) => {
    if (y >= end) return;
    text(frame, x, y, label.padEnd(11), { fg: C.muted }, inside);
    text(frame, x + 11, y, value, { fg, bold: true }, inside);
    y++;
  };
  const src = currentSource(state);
  // Threshold indicator: lit while the source is over the threshold.
  const lit = !!rec?.signal;
  text(frame, inside.x + w - 4, inside.y, "≋≋", { fg: lit ? C.play : C.faint, bold: lit });
  row("SOURCE", src ? src.label.toUpperCase() : "none — K1 picks one", src ? (src.source === RESAMPLE_SOURCE ? C.accent : C.text) : C.rec);
  const length = state.project.record.length === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE";
  row("REC LENGTH", length);
  row("THRESHOLD", `${state.project.record.thresholdDb}dB${state.project.record.thresholdDb <= -96 ? " (starts on the tap)" : ""}`);
  row("MONITOR", `${state.project.record.monitor.toUpperCase()}${rec?.monitoring ? " · listening" : ""}`);
  if (y < end) {
    const inDb = dbOf(state.meters.input);
    text(frame, x, y, "INPUT".padEnd(11), { fg: C.muted }, inside);
    const barW = Math.max(4, w - 24);
    drawMeter(frame, { x: x + 11, y, columns: barW, rows: 1 }, meterOf(inDb), { style: { fg: lit ? C.play : C.muted }, track: { fg: "#24262c" } });
    const tx = x + 11 + Math.round(meterOf(state.project.record.thresholdDb) * (barW - 1));
    text(frame, tx, y, "┃", { fg: C.accent, bold: true });
    text(frame, x + 12 + barW, y, inDb === -Infinity ? "-inf" : `${inDb.toFixed(0)}dB`, { fg: C.muted }, inside);
    y++;
  }
  y = Math.min(y + (inside.rows > 8 ? 1 : 0), end - 1);
  if (take && rec?.state === "recording") {
    text(frame, x, y++, `● REC ${fmtTime(rec.frames / 44100)}  pad ${globalName(rec.pad)}  chops ${rec.chops}`, { fg: C.rec, bold: true }, inside);
    if (y < end) text(frame, x, y++, "tap it again / STOP stays here · SAMPLE REC goes to the sample · other pads chop", { fg: C.muted }, inside);
  } else if (take) {
    const pad = rec && rec.pad >= 0 ? rec.pad : sui(state).takePad;
    const why = rec && rec.startIn >= 0 ? `starts at the loop end in ${(rec.startIn / 44100).toFixed(1)}s` : "waiting for the threshold";
    text(frame, x, y++, `○ ARMED pad ${globalName(pad)} — ${why}`, { fg: C.accent, bold: true }, inside);
  } else {
    text(frame, x, y++, "tap a pad to record into it", { fg: C.accent, bold: true }, inside);
    if (y < end) text(frame, x, y++, `RECALL (SHIFT+F9) holds ${(rec?.recall ?? 0).toFixed(0)}s · INPUT CONFIG: SHIFT+SAMPLE`, { fg: C.muted }, inside);
  }
}
