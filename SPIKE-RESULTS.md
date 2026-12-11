# Audio Spike Results — 4-pad one-shot player (2026-12-05)

## Question

Is the audio backend the main unknown for term-mpc? Can we trigger WAV
one-shots from the TUI with acceptable latency?

## Approach that won

**`afplay` via `node:child_process.spawn`**, one process per trigger.

- macOS-only, but term-mpc targets this machine; no dependencies to install
  (sox/ffplay were considered; afplay ships with the OS).
- Each trigger is a fresh `afplay <sample>.wav` process — inherently
  polyphonic, no audio graph to manage, no sample preloading needed.
- Node 26 `--experimental-strip-types` runs the TS sources directly; no build
  step for the spike.

## Measured results

`src/spike.ts` (functional) and `src/latency.ts` (overhead probe), run on
Mac-Studio-2 (darwin/arm64, Node v26.7.0):

| Metric | Result |
|---|---|
| Sequential one-shot playback (kick/snare/hihat/clap) | all complete, 0.7–1.5 s each |
| 4-way overlap (polyphony) | all four fire concurrently, done in 1557 ms |
| spawn() → child 'spawn' event (median, n=10, warmed) | **2.0 ms** (min 1.6, max 2.5) |
| 8-way rapid fire dispatch | 8 spawns in **14.8 ms** (~1.9 ms each) |

Interpretation: the Node-side trigger path adds ~2 ms of overhead per hit.
The remaining keypress→sound delay is afplay's own CoreAudio engine startup
(not measurable from Node without audio loopback capture); on Apple Silicon
this is typically tens of ms, which is acceptable for finger-drumming but is
the one number not yet directly measured.

## Verdict

**Backend validated.** Latency budget: ~2 ms controllable overhead + afplay
CoreAudio startup. Rapid retrigger and polyphony are fine for a 16-pad
performance instrument at typical playing speeds.

## What remains for the full 16-pad build

1. Measure true keypress→speaker latency (e.g. loopback capture or a mic
   tap) to confirm the CoreAudio startup component; if it exceeds ~50 ms,
   switch to a resident audio daemon (one long-lived process holding the
   audio device, fed triggers over a socket/stdin) to eliminate per-hit
   process + engine startup.
2. Extend pad grid to a true 16-pad layout with per-pad velocity/pressure
   semantics and bank switching across 16 assignable slots.
3. Replace the pseudo-amplitude waveform with real sample analysis
   (peak/RMS from the WAV header + data) for the visualizer.
4. Sequence/arranger mode on top of the validated trigger path.
5. Optional: velocity-sensitive triggering (harder/softer key repeat) mapped
   to sample gain, if afplay proves too coarse (`afplay -v` exists; a
   resident daemon would give finer control).

## How to run

```sh
node --experimental-strip-types src/spike.ts     # functional one-shot test
node --experimental-strip-types src/latency.ts   # trigger overhead probe
TERM_MPC_SMOKE=1 node --experimental-strip-types src/app.ts  # TUI smoke
node --experimental-strip-types src/app.ts       # interactive (wsad/space)
```

## Follow-up (implemented)

The full app now supersedes the spike's placeholder UI: real WAV peak envelopes
(`src/wav.ts`), an ffmpeg-rendered TRIM/FILTER path plus instant `afplay -r`
TUNE (`src/audio.ts`), a real 16-step per-pad sequencer, bank switching, undo/redo,
and a hardware-style pad grid with hit animation and mouse. The original
constant-tone placeholder samples were replaced with synthesized drum one-shots
(kick/snare/hihat/clap) so both the waveform display and playback read as an
instrument.
## 2026-12-10: the resident engine replaced the afplay path

The per-hit `afplay` path described above is no longer how term-mpc plays sound. A
resident engine (`src/engine/`) runs in a worker thread and renders every voice,
the sequencer and the effects into one long-lived output sink: the native CoreAudio
helper (`native/sink.c`), then ffmpeg's audiotoolbox output. That is next step 1 above. `afplay` is
kept only as a fallback when no sink can open. The "How to run" commands above
are the spike's; the README and [docs/development.md](docs/development.md) have the current ones.
