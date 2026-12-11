# Development

How to run term-mpc from a checkout, test it without touching your audio or
your projects, and re-record the demos. Node runs the TypeScript directly;
there is no build step.

## Run it

```sh
just setup            # npm ci
just run              # the device, from this checkout
just run list         # any term-mpc arguments
just doctor           # checks Node, cc (macOS) or the audio player and pactl (Linux), ffmpeg
```

Without `just`: `npm install`, then `npm start` (`npm start -- list` passes
arguments).

`just install link` points the installed `term-mpc` command at this checkout
instead of a copy; `just install remove` takes the command away and lists
what is left on disk. `just install to <prefix>` installs under another
prefix.

## Tests

```sh
just test all         # unit tests, the headless smoke at 100x40, 123x36 and 80x24, the pty lifecycle
just test unit        # npm test: engine, model and interface tests
just test smoke 80 24 # one smoke size
just test pty         # launch, signal and quit the real app in a pty
just test input       # record from the BlackHole 16ch loopback, silently (see below)
just check            # the same as just test all: what must pass before a commit
```

`just test all` never opens an audio device: it uses the null sink, a fake
helper or a fake `afplay`, and puts every path, the config folder and the
cache under `TERM_MPC_TEST_SCRATCH` (default `/tmp/term-mpc-test`). The one
test that builds and runs the real CoreAudio helper is skipped unless
`TERM_MPC_TEST_NATIVE_SINK=1`.

The smoke drives every screen headless and prints its checks. To run it by
hand, keep it away from your own projects and config:

```sh
TERM_MPC_SINK=null TERM_MPC_STATE=/tmp/mpc/state.json TERM_MPC_RECORD_DIR=/tmp/mpc/rec \
  TERM_MPC_PROJECTS_DIR=/tmp/mpc/projects XDG_CONFIG_HOME=/tmp/mpc/config \
  TERM_MPC_SMOKE=1 node --experimental-strip-types src/app.ts
```

`TERM_MPC_COLS` and `TERM_MPC_ROWS` set its terminal size (default 100x40);
at 80x24 it checks the compact console.

Some tests read the docs: `src/ui/bindings.test.ts` checks the tables in
[keys.md](keys.md) and the key list in the README against the binding table,
and `src/ui/lessons/lessons.test.ts` checks that `docs/lessons/` matches the
lesson steps (`npm run docs:lessons` rewrites it) and that the README links
every lesson.

### The input test

`just test input` proves recording works end to end on a real device without
making a sound. It needs [BlackHole 16ch](https://github.com/ExistentialAudio/BlackHole),
a virtual device that is both an output and an input: what is played to it
can be captured from it, and nothing reaches the speakers. Without it the
recipe prints `skipped` and passes. The terminal needs microphone permission,
even though only BlackHole is opened.

Tones are played into BlackHole with `ffmpeg` (by its device index, looked up
before each tone, never the default output) and recorded back:

1. `scripts/input-loopback.ts` drives the capture layer: the rate the helper
   reports, a 10 s 1 kHz tone (length, pitch within 1 Hz, level 0.5, no lost
   blocks), channels 1 and 2 kept apart with channel 3 ignored, the onset
   delay, a recording and its caps, and the failures (a missing device name,
   stopping before any audio, a helper that cannot start).
2. `scripts/input-loopback-pty.py` runs the app in a pty on a file sink: the
   input chosen in the `ctrl+d` picker, the level on screen, a pad-tapped take
   (24-bit, length, pitch, alignment with the tap), playing it back from its
   pad, threshold start, chops, SEQ length, Recall, Monitor, Input Config,
   `ctrl+t`, and stand-in helpers for the failures. Last it ends the app with
   SIGTERM, SIGHUP, a closed terminal and SIGKILL mid-take and checks that no
   capture process is left.

Both refuse to run unless every `TERM_MPC_*` path is inside
`TERM_MPC_TEST_SCRATCH` and the sink is `null` or a file there, and every
capture is capped in seconds and in frames. `TERM_MPC_LOOPBACK_DEVICE` names
another loopback device.

It covers the capture path through BlackHole only, not a real microphone.

## Demos

```sh
just demo record      # npm run demo: demos/term-mpc.tape -> demos/term-mpc.mp4 and .gif
just demo song        # npm run demo:song: demos/song.tape -> demos/first-song.gif
```

They need `vhs`, `ttyd`, `ffmpeg` (with `ffprobe`) and the JetBrainsMono
Nerd Font; `just demo record` also needs `perl`. VHS types
the tape's keys into the real app in a real terminal, and the engine writes
what it plays to a file instead of a device; nothing plays through the
speakers. Everything is written under `/tmp/term-mpc-demo` (or
`/tmp/term-mpc-demo-song`), and `demos/` changes only when every check passes.

- **`just demo record`** (47 s) plays a few pads, the Starter Beat, a Knob FX
  low-pass sweep, a latched Pad FX Beat Repeat, four claps recorded into the
  sequence and played back, and CHOP. It puts the captured audio under the
  video, then checks
  that the expected screens appeared, the audio has the hits and the filter
  sweep, the saved project holds the recorded claps, the app quit cleanly,
  and pads light with their sound throughout. It proves the engine rendered
  that audio in real time from those keystrokes, not CoreAudio output or
  latency.
- **`just demo song`** starts from an empty project and follows only the
  first-song lesson: load a kit, record a sequence, resample it onto a pad,
  record a second sequence with it, chain them in Song, export a WAV, save,
  relaunch. It checks that the lesson ticked each step, the saved project
  holds both sequences and the song, the WAV has sound and the song's length,
  and the relaunch reopened the project. `demos/song-skip.tape` leaves a step
  out, and those checks must fail on it.

## Source map

| Path | Purpose |
| --- | --- |
| `src/app.ts` | Startup: the engine, the project, the interface loop, shutdown |
| `src/cli.ts`, `src/config.ts` | The command line, the config file and settings |
| `src/ui/` | The interface: binding table, controls and modifiers, live-controls table (`live.ts`), explain mode, screens, chassis and compact console, the headless smoke |
| `src/ui/lessons/` | The lessons and the generator for `docs/lessons/` |
| `src/engine/` | The audio engine: voices, sequencer, recorder, effects, limiter, offline render, sinks, worker host |
| `src/link.ts` | Keeps the engine in step with the project and brings recorded events back |
| `src/model.ts`, `src/seqedit.ts`, `src/chop.ts`, `src/sampleedit.ts` | The project model and its pure edits |
| `src/projects.ts`, `src/projectops.ts`, `src/lock.ts` | Project folders, import, auto-save, copy/move, Reset Data, the one-app-per-project lock |
| `src/sampler.ts`, `src/audiofile.ts`, `src/wav.ts` | Input capture, file decoding, WAV reading and writing |
| `src/platform.ts` | What differs on macOS and Linux: folders, sink order, fallback player, capture input |
| `src/audio.ts`, `src/proc.ts` | The per-hit player fallback and child-process tracking |
| `native/sink.c`, `native/capture.c` | The CoreAudio output and input helpers |
| `samples/`, `content/` | Synthesized one-shots; read-only demo project and kits |
| `scripts/` | The pty lifecycle test (`lifecycle-pty.py`), the input loopback tests, the lesson-docs writer |
| `demos/` | The demo tapes and their launchers (`bin/`), the recording and checking scripts, the videos and GIFs |
| `.justfiles/` | The `just` modules and the install, uninstall and doctor scripts |

## Reference documents

- [PARITY.md](../PARITY.md): the device against the user guide, row by row,
  and the listening checklist.
- [SPIKE-RESULTS.md](../SPIKE-RESULTS.md): the original `afplay` spike and why
  it was replaced.
- The Akai *MPC Sample User Guide* (v1.3.0) drove this interface.
