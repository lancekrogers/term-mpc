// term-mpc: a terminal implementation of the Akai MPC Sample workflow.
//
// The interface mirrors the hardware (per the official MPC Sample User Guide):
//   F1 SAMPLE  - pads trigger, screen shows the pad's waveform, knobs trim it
//   F2 CHOP    - the selected pad's sample is sliced, the 16 pads become slices
//   F3 RECORD  - tap a pad to record audio into it from an input device
//   F4 SEQ     - 16 tracks x steps sequencer, sequences are the building blocks
//   F5 SONG    - a list of sequences; play the chain
//
// Pads are always visible and (except in RECORD mode) always playable. Pad 1
// is bottom-left, as on the hardware; there are 8 banks (A-H) of 16.
// Audio: the resident engine (src/engine) via link.ts; afplay only when no
// output sink can start.
import { runApp } from "tui";
import { audioBackend, setAudioErrorHandler } from "./audio.ts";
import { listAudioDevices } from "./sampler.ts";
import { SMOKE, link, rt } from "./ui/ctx.ts";
import { loadState, syncEngine } from "./ui/edit.ts";
import { onKey } from "./ui/keys.ts";
import { smoke } from "./ui/smoke.ts";
import { makeState } from "./ui/state.ts";
import { playClick } from "./ui/transport.ts";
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
  await link.start();
  syncEngine(state);
  if (link.fallback) {
    if (!rt.backend.afplay) {
      state.audioError = "no audio output (no sink, afplay not found)";
      state.status = "NO SOUND: no output sink and afplay not found. Press ? for help.";
    } else {
      state.status = "no audio output sink — playing through afplay (trim/tune/level only). ? for help";
    }
  } else if (!rt.backend.ffmpeg) {
    state.status = "note: ffmpeg not found — recording and non-WAV files need it";
  } else if (loaded) {
    state.status = "loaded state.json — F4 SEQ, F5 SONG · ? help";
  }
  state.intro = !state.introSeen;
  rt.appRef = runApp({
    view: (frame) => view(state, frame),
    keys: (key) => onKey(state, key),
    mouse: true,
    heldKeys: true, // lets Note On know when a pad key is let go
  });
  // TERM_MPC_INPUT gives only an index; look the name up so labels and the
  // system-audio guidance know which device it is.
  if (state.inputIndex !== null && !state.inputName) {
    listAudioDevices().then((devices) => {
      const match = devices.find((d) => d.index === state.inputIndex);
      if (match) {
        state.inputName = match.name;
        rt.appRef?.redraw();
      }
    });
  }
}

void main();
