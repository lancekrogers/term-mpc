import { text, type Frame, type Key, type Rect } from "tui";
import { PADS_PER_BANK } from "../../model.ts";
import { listAudioDevices, startRecording, type AudioDevice } from "../../sampler.ts";
import { loadWav } from "../../wav.ts";
import { mkdirSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { PROJECT_ROOT, RECORD_DIR, SAMPLE_DIR, SMOKE, link, rt } from "../ctx.ts";
import { assignFile, pushUndo, syncEngine } from "../edit.ts";
import { boxFor } from "./sample.ts";
import { BANK_NAMES, C, type State, globalPad, patternLen } from "../state.ts";
import type { Screen } from "./types.ts";

export const recordScreen: Screen = {
  id: "record",
  title: "SAMPLE RECORD",
  draw: (state, frame, rect) => drawRecordScreen(state, frame, rect),
  knobs: (state) => {
    const rec = state.project.record;
    return [
      {
        label: "LENGTH",
        display: rec.length === "free" ? "FREE" : "SEQ",
        meter: rec.length === "free" ? 0.5 : 1,
        apply: () => {
          rec.length = rec.length === "free" ? "seq" : "free";
          state.status = `length: ${rec.length === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE"}`;
        },
      },
    ];
  },
  push: { label: "record pad", press: (state) => recordTap(state, state.cursor) },
  pad: (state, local) => {
    recordTap(state, local);
    return true;
  },
  enter: (state) => {
    state.status = "tap a pad to record into it";
  },
  leave: (state) => {
    if (state.sampling) finishSample(state);
  },
};

// ---------------------------------------------------------------------------
// Record (sample record mode)
// ---------------------------------------------------------------------------

export function seqSeconds(state: State): number {
  return (patternLen(state) * 60) / state.project.bpm / 4;
}

export function globalName(pad: number): string {
  return `${BANK_NAMES[Math.floor(pad / PADS_PER_BANK)]}${(pad % PADS_PER_BANK) + 1}`;
}

export function openPicker(state: State, mode: "record" | "choose"): void {
  state.picking = true;
  state.pickMode = mode;
  const withSystem = (devices: AudioDevice[]): AudioDevice[] => [SYSTEM_ENTRY, ...devices];
  if (SMOKE) {
    state.devices = withSystem([
      { index: 0, name: "smoke device" },
      { index: 1, name: "BlackHole 16ch" },
    ]);
    state.deviceCursor = 0;
    state.loadingDevices = false;
    return;
  }
  state.devices = [];
  state.deviceCursor = 0;
  state.loadingDevices = true;
  listAudioDevices().then((devices) => {
    state.devices = withSystem(devices);
    state.loadingDevices = false;
    const at = state.devices.findIndex((d) => d.index === state.inputIndex);
    state.deviceCursor = at >= 0 ? at : 0;
    rt.appRef?.redraw();
  });
}

export function chooseDevice(state: State): void {
  const device = state.devices[state.deviceCursor];
  if (!device) return;
  state.picking = false;
  if (device.index === -1) {
    const target = pickSystemDevice(state.devices.filter((d) => d.index >= 0));
    if (!target) {
      state.status = "no system-audio device found — install BlackHole (free) or run eqMac, then SHIFT+SAMPLE (INPUT CONFIG)";
      return;
    }
    state.inputIndex = target.index;
    state.inputName = target.name;
    state.status = `system audio ← ${target.name}  (SHIFT+SAMPLE picks another)`;
    return;
  }
  state.inputIndex = device.index;
  state.inputName = device.name;
  state.status =
    state.pickMode === "record"
      ? `input: [${device.index}] ${device.name} — tap a pad to record`
      : `input: [${device.index}] ${device.name}`;
}

/** Devices that carry the computer's own output (virtual / loopback). */
export const SYSTEM_AUDIO_HINTS = ["eqmac", "background music", "loopback", "blackhole", "soundflower", "system audio"];

export function isSystemName(name: string): boolean {
  const n = (name ?? "").toLowerCase();
  return SYSTEM_AUDIO_HINTS.some((hint) => n.includes(hint));
}

export function pickSystemDevice(devices: AudioDevice[]): AudioDevice | null {
  for (const hint of SYSTEM_AUDIO_HINTS) {
    const hit = devices.find((d) => d.name.toLowerCase().includes(hint));
    if (hit) return hit;
  }
  return null;
}

/** Shift+S would be ambiguous in a terminal (no modifier reports), so the
 * system-audio choice lives as the first row of the input picker instead. */
export const SYSTEM_ENTRY: AudioDevice = { index: -1, name: "SYSTEM AUDIO (the computer's output)" };

export function handlePickerKey(state: State, key: Key): boolean {
  const count = Math.max(1, state.devices.length);
  if (key.name === "escape") state.picking = false;
  else if (key.name === "up") state.deviceCursor = (state.deviceCursor + count - 1) % count;
  else if (key.name === "down") state.deviceCursor = (state.deviceCursor + 1) % count;
  else if (key.name === "enter") chooseDevice(state);
  return true;
}

export function recordTap(state: State, local: number): void {
  const pad = globalPad(state, local);
  if (state.sampling) {
    if (state.recPad === pad) {
      finishSample(state);
      return;
    }
    finishSample(state, () => startSample(state, pad));
    return;
  }
  startSample(state, pad);
}

export function startSample(state: State, pad: number): void {
  if (SMOKE) {
    state.status = "sampling disabled in smoke mode";
    return;
  }
  if (state.inputIndex === null) {
    openPicker(state, "record");
    return;
  }
  try {
    mkdirSync(RECORD_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
  pushUndo(state);
  const path = join(RECORD_DIR, `rec-${Date.now()}.wav`);
  const max = state.project.record.length === "seq" ? Math.min(30, Math.max(2, seqSeconds(state))) : 30;
  state.sampling = startRecording(path, state.inputIndex, max + 3);
  state.samplingStart = Date.now();
  state.recPad = pad;
  state.status = `● recording pad ${globalName(pad)} — tap it again to stop`;
  const rec = state.sampling;
  // Stop ourselves at the chosen length (ffmpeg's own cap is a safety net).
  state.samplingTimer = setTimeout(() => {
    if (state.sampling === rec) finishSample(state);
  }, max * 1000);
}

export function finishSample(state: State, then?: () => void): void {
  if (state.samplingTimer) {
    clearTimeout(state.samplingTimer);
    state.samplingTimer = null;
  }
  const rec = state.sampling;
  if (!rec) {
    then?.();
    return;
  }
  const elapsed = (Date.now() - state.samplingStart) / 1000;
  const recPad = state.recPad;
  state.sampling = null;
  state.status = "reading sample…";
  rec.stop().then((res) => {
    const s = res.ok ? loadWav(rec.path) : null;
    const name = globalName(recPad);
    if (s) {
      const rel = relative(PROJECT_ROOT, rec.path);
      assignFile(state, recPad, rel, s);
      const silent = Math.max(...s.peaks) < 0.01;
      if (silent) {
        state.status = isSystemName(state.inputName)
          ? `pad ${name}: SILENT. System audio must be routed through a loopback — in Audio MIDI Setup make a Multi-Output Device (BlackHole 16ch + your speakers) and select it, or run eqMac / Background Music. ctrl+t tests it.`
          : `recorded pad ${name} — silent, try another input (SHIFT+SAMPLE) · ${rel}`;
      } else if (s.duration < elapsed * 0.45) {
        state.status = `pad ${name}: only ${s.duration.toFixed(2)}s of ${elapsed.toFixed(1)}s captured — check the input (SHIFT+SAMPLE)`;
      } else {
        state.status = `recorded → pad ${name} · ${s.duration.toFixed(2)}s @${s.sampleRate}Hz · ${rel}`;
      }
    } else {
      state.status = `record failed: ${res.error ?? "unknown"} (i to pick input)`;
    }
    syncEngine(state);
    rt.appRef?.redraw();
    then?.();
  });
}
/** ctrl+t: play a test sound and listen on the chosen input, then report the level. */
export function testInput(state: State): void {
  if (state.testing) return;
  if (state.sampling) {
    finishSample(state);
    return;
  }
  if (state.inputIndex === null) {
    state.status = "choose an input first (SHIFT+SAMPLE), then ctrl+t to test it";
    return;
  }
  if (SMOKE) {
    state.status = "input test skipped in smoke mode";
    return;
  }
  try {
    mkdirSync(RECORD_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
  const path = join(RECORD_DIR, `test-${Date.now()}.wav`);
  const tone = join(SAMPLE_DIR, "kick.wav");
  for (let i = 0; i < 5; i++) setTimeout(() => link.preview("__test", tone), i * 320);
  const rec = startRecording(path, state.inputIndex, 5);
  state.testing = true;
  const label = `[${state.inputIndex}] ${state.inputName || "input"}`;
  const sys = isSystemName(state.inputName);
  state.status = `testing ${label} — playing a test sound…`;
  setTimeout(() => {
    rec.stop().then((res) => {
      state.testing = false;
      const w = res.ok ? loadWav(path) : null;
      const peak = w ? Math.max(...w.peaks) : 0;
      try {
        rmSync(path, { force: true });
      } catch {
        /* ignore */
      }
      if (peak > 0.01) {
        state.status = `input test OK — ${label} heard it (peak ${peak.toFixed(2)})`;
      } else if (sys) {
        state.status = `input test: ${label} is SILENT. System audio must be routed through a loopback: in Audio MIDI Setup make a Multi-Output Device (BlackHole 16ch + your speakers) and select it, or run eqMac / Background Music.`;
      } else {
        state.status = `input test: ${label} is SILENT — try another input (SHIFT+SAMPLE)`;
      }
      rt.appRef?.redraw();
    });
  }, 2000);
}
export function drawRecordScreen(state: State, frame: Frame, rect: Rect): void {
  const inside = boxFor(state, frame, rect, "RECORD");
  let y = inside.y;
  const sys = isSystemName(state.inputName);
  const source =
    state.inputIndex !== null
      ? `${sys ? "system ← " : ""}[${state.inputIndex}] ${state.inputName || "input"}`
      : "not chosen (SHIFT+SAMPLE)";
  text(frame, inside.x, y++, "SOURCE  ", { fg: C.muted }, inside);
  text(frame, inside.x + 9, y - 1, source, { fg: state.inputIndex !== null ? (sys ? C.play : C.text) : C.rec }, inside);
  const length = state.project.record.length === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE";
  text(frame, inside.x, y, "LENGTH  ", { fg: C.muted }, inside);
  text(frame, inside.x + 9, y, length, { fg: C.text }, inside);
  y++;
  text(frame, inside.x, y, "SAVES TO", { fg: C.muted }, inside);
  text(frame, inside.x + 9, y, relative(PROJECT_ROOT, RECORD_DIR) + "/", { fg: C.faint }, inside);
  y += 2;

  if (state.sampling) {
    const el = (Date.now() - state.samplingStart) / 1000;
    text(frame, inside.x, y++, `● RECORDING into pad ${globalName(state.recPad)}  —  ${el.toFixed(1)}s`, { fg: C.rec, bold: true }, inside);
    if (y < inside.y + inside.rows)
      text(frame, inside.x, y++, `tap pad ${globalName(state.recPad)} again (or enter) to stop`, { fg: C.muted }, inside);
  } else if (state.inputIndex === null) {
    text(frame, inside.x, y++, "SHIFT+SAMPLE (INPUT CONFIG) chooses the input", { fg: C.accent, bold: true }, inside);
    if (y < inside.y + inside.rows) text(frame, inside.x, y++, "then tap a pad to record into it", { fg: C.muted }, inside);
  } else {
    text(frame, inside.x, y++, "tap any pad to record into it", { fg: C.accent, bold: true }, inside);
    if (y < inside.y + inside.rows)
      text(frame, inside.x, y++, "(pads capture audio here instead of playing)", { fg: C.faint }, inside);
    if (y < inside.y + inside.rows)
      text(frame, inside.x, y++, "INPUT CONFIG: device / system audio · ^T tests it", { fg: C.muted }, inside);
  }
}
