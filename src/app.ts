// term-mpc: a terminal implementation of the Akai MPC Sample.
//
// The interface lives in src/ui: the panel and its controls (bindings.ts,
// chassis.ts), what each control does (actions.ts, controls.ts) and one file
// per screen (screens/). Audio: the resident engine (src/engine) via link.ts;
// a one-shot player per hit (afplay; pw-cat, paplay or aplay on Linux) only
// when no output sink can start.
import { runApp } from "tui";
import { audioBackend, setAudioErrorHandler } from "./audio.ts";
import { osOf } from "./platform.ts";
import { findInput, listAudioDevices } from "./sampler.ts";
import { SMOKE, link, rt } from "./ui/ctx.ts";
import { loadState, syncEngine } from "./ui/edit.ts";
import { offerGuide } from "./ui/guide.ts";
import { onKey } from "./ui/keys.ts";
import { updateStream } from "./ui/screens/sample-record.ts";
import { smoke } from "./ui/smoke.ts";
import { startAutoSave } from "./ui/session.ts";
import { envInputName, makeState } from "./ui/state.ts";
import { playClick, watchMeters } from "./ui/transport.ts";
import { view } from "./ui/view.ts";

async function main(): Promise<void> {
  if (SMOKE) {
    await smoke();
    return;
  }
  const state = makeState();
  setAudioErrorHandler((message) => {
    state.audioError = message;
    state.status = message;
    rt.appRef?.redraw();
  });
  rt.backend = audioBackend();
  link.onError = (message) => {
    state.status = message;
    rt.appRef?.redraw();
  };
  link.onClick = playClick;
  const loaded = loadState(state);
  startAutoSave(state, (message) => (state.status = message));
  await link.start();
  syncEngine(state);
  if (link.fallback) {
    const { player, hint } = rt.backend;
    if (!rt.backend.afplay) {
      state.audioError = `no audio output (no sink, ${hint})`;
      state.status = `NO SOUND: no output sink and ${hint}. Press ? for help.`;
    } else {
      const what = player === "afplay" ? "trim/tune/level only" : player === "aplay" ? "plain one-shots" : "level only";
      state.status = `no audio output sink — playing through ${player} (${what}). ? for help`;
    }
  } else if (!rt.backend.ffmpeg) {
    state.status = "note: ffmpeg not found — recording and non-WAV files need it";
  } else if (loaded) {
    state.status = `loaded ${state.project.name} — F2 SEQ · SHIFT+PAD 16 PROJECT · ? help`;
  }
  state.intro = !state.introSeen;
  const offer = offerGuide(state);
  if (offer && !link.fallback) state.status = `empty project · ${offer}`;
  rt.appRef = runApp({
    view: (frame) => view(state, frame),
    keys: (key, frame) => onKey(state, key, frame),
    mouse: true,
    heldKeys: true, // Note On and held buttons follow key release where the terminal reports it
  });
  watchMeters(state, () => rt.appRef?.redraw());
  // TERM_MPC_INPUT names a device (or `default`): find its index. As an
  // index, look the name up so labels and the system-audio guidance know
  // which device it is. Pulse indexes change between sessions, so on Linux a
  // saved name finds its index again.
  const linux = osOf() === "linux";
  const wanted = envInputName();
  if (wanted) {
    findInput(wanted).then((device) => {
      if (device) {
        state.inputIndex = device.index;
        state.inputName = device.name;
        state.project.record.source = device.name;
        // Sample Record may already be open on the old source.
        updateStream(state);
      } else {
        state.status = `TERM_MPC_INPUT: no input named "${wanted}" (ctrl+d lists them)`;
      }
      rt.appRef?.redraw();
    });
  } else if (state.inputIndex !== null && (!state.inputName || linux)) {
    listAudioDevices().then((devices) => {
      const match = linux && state.inputName ? devices.find((d) => d.name === state.inputName) : devices.find((d) => d.index === state.inputIndex);
      if (match) {
        state.inputIndex = match.index;
        state.inputName = match.name;
        updateStream(state);
        rt.appRef?.redraw();
      }
    });
  }
}

void main();
