// Input device helpers: the device picker (ctrl+d), the input self-test
// (ctrl+t) and names shared by the Sample Record screens.
import { type Key } from "tui";
import { PADS_PER_BANK } from "../../model.ts";
import { osOf } from "../../platform.ts";
import { listAudioDevices, startRecording, SYSTEM_AUDIO_HINTS, systemAudioDevice, type AudioDevice } from "../../sampler.ts";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RECORD_DIR, SAMPLE_DIR, SMOKE, link, rt } from "../ctx.ts";
import { BANK_NAMES, type State } from "../state.ts";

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
      state.status =
        osOf() === "mac"
          ? "no system-audio device found — install BlackHole (free) or run eqMac, then SHIFT+SAMPLE (INPUT CONFIG)"
          : "no monitor source found — check `pactl list short sources`, then SHIFT+SAMPLE (INPUT CONFIG)";
      return;
    }
    state.inputIndex = target.index;
    state.inputName = target.name;
    state.project.record.source = target.name;
    state.status = `system audio ← ${target.name}  (SHIFT+SAMPLE picks another)`;
    return;
  }
  state.inputIndex = device.index;
  state.inputName = device.name;
  state.project.record.source = device.name;
  state.status =
    state.pickMode === "record"
      ? `input: [${device.index}] ${device.name} — tap a pad to record`
      : `input: [${device.index}] ${device.name}`;
}

export function isSystemName(name: string): boolean {
  const n = (name ?? "").toLowerCase();
  return SYSTEM_AUDIO_HINTS.some((hint) => n.includes(hint));
}

export function pickSystemDevice(devices: AudioDevice[]): AudioDevice | null {
  return systemAudioDevice(devices);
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

/** ctrl+t: play a test sound and listen on the chosen input, then report the level. */
export function testInput(state: State): void {
  if (state.testing) return;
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
  const rec = startRecording(path, state.inputIndex, 5, state.inputName);
  state.testing = true;
  const label = `[${state.inputIndex}] ${state.inputName || "input"}`;
  const sys = isSystemName(state.inputName);
  state.status = `testing ${label} — playing a test sound…`;
  setTimeout(() => {
    rec.stop().then((res) => {
      state.testing = false;
      // The recording's own peak: loadWav's peaks are normalized for drawing.
      const peak = res.ok ? (res.peak ?? 0) : 0;
      try {
        rmSync(path, { force: true });
      } catch {
        /* ignore */
      }
      if (peak > 0.01) {
        state.status = `input test OK — ${label} heard it (peak ${peak.toFixed(2)})`;
      } else if (!res.ok && res.error && res.error !== "no audio") {
        state.status = `input test: ${label} failed — ${res.error.replace(/^no audio: /, "")}`;
      } else if (sys && osOf() === "linux") {
        state.status = `input test: ${label} is SILENT — pick the monitor of the output you are listening on (SHIFT+SAMPLE)`;
      } else if (sys) {
        state.status = `input test: ${label} is SILENT. System audio must be routed through a loopback: in Audio MIDI Setup make a Multi-Output Device (BlackHole 16ch + your speakers) and select it, or run eqMac / Background Music.`;
      } else {
        state.status = `input test: ${label} is SILENT — try another input (SHIFT+SAMPLE)`;
      }
      rt.appRef?.redraw();
    });
  }, 2000);
}
