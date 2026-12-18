<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo-light.svg" alt="term-mpc" width="360">
</picture>

<p><strong>A pad sampler in your terminal, modelled on the Akai MPC Sample.</strong></p>

<p>
  <a href="package.json"><img src="https://img.shields.io/badge/Node-24%2B-5FA04E?logo=nodedotjs&amp;logoColor=white" alt="Node 24+"></a>
  <a href="src"><img src="https://img.shields.io/badge/TypeScript-no%20build%20step-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript, no build step"></a>
  <a href="#install"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-555" alt="Platform: macOS and Linux"></a>
  <a href="PARITY.md"><img src="https://img.shields.io/badge/guide%20parity-row%20by%20row-2ea44f" alt="Guide parity, row by row"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue" alt="License: GPL-3.0"></a>
  <a href="https://github.com/Obedience-Corp/festival"><img src="https://img.shields.io/badge/built%20with-Festival-7c3aed.svg" alt="Built with Festival"></a>
</p>

<p>
  <a href="#install">Install</a> ·
  <a href="#lessons">Lessons</a> ·
  <a href="docs/keys.md">Keys</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="PARITY.md">Parity</a>
</p>

<img src="demos/term-mpc.gif" alt="term-mpc playing the Starter Beat, sweeping a Knob FX filter">

With sound:

https://github.com/user-attachments/assets/efc69316-0e8a-4640-b28a-c20d178288f0

</div>

Sixteen pads, eight banks, 128 sequences, chopping, sampling and a song list,
laid out like the hardware. Your keyboard is the pads. For anyone who wants
to make a beat without leaving the terminal.

term-mpc is an unofficial recreation, not affiliated with or endorsed by
Akai. "MPC" and "Akai" are their trademarks.

## Install

You need **Node 24+** and **ffmpeg** (sampling and mp3/aif/flac/ogg import use
it). On macOS, also the Xcode Command Line Tools: `cc` builds the small
CoreAudio helpers on first launch.

From a clone of this repository:

```sh
just install    # puts term-mpc in ~/.local/bin (add it to your PATH)
term-mpc
```

No `just`? `npm install && npm start` runs it from the clone.

- **Linux** also needs one audio player (`pw-cat`, `pacat`/`paplay` or
  `aplay`) and `pactl` to list inputs. Linux audio is untested on real
  hardware so far.
- `just doctor` checks all of this. `just install to <prefix>` installs
  elsewhere; `just install remove` takes it away.

## Your first five minutes

Never touched an MPC? Start here. The pads are the left of your keyboard:

```
keyboard        pads
1 2 3 4         13 14 15 16
q w e r          9 10 11 12
a s d f          5  6  7  8
z x c v          1  2  3  4
```

| Control | Keys | What it does |
| --- | --- | --- |
| SAMPLE | `f1` `ctrl+a` | sample mode: your sounds, one per pad |
| SEQ | `f2` `ctrl+w` | sequence mode: your patterns |
| PAD FX · KNOB FX | `f3` `ctrl+p` · `f4` `ctrl+k` | effects you play from the pads or the knobs |
| PLAY/STOP | `space` | play, or stop when playing |
| SHIFT | `tab` | then a pad or button for the red name under it |
| GUIDE | `ctrl+g` | the lessons |
| EXPLAIN | `\` | press any control to see what it does instead of doing it |
| HELP | `?` | every key, page by page |
| QUIT | `ctrl+q` `ctrl+c` | quit (your project saves) |

Every key, and the mouse, is in [docs/keys.md](docs/keys.md).

## Lessons

Each lesson takes a few minutes and runs in the app beside the pads
(`ctrl+g`). It shows one step at a time and ticks it off when you do it.

1. [First song](docs/lessons/01-first-song.md): a kit, a pattern, a sample, a song, a WAV
2. [Finger drumming](docs/lessons/02-drums.md): metronome, overdub, undo, quantize, swing
3. [Chop a loop](docs/lessons/03-chop.md): slices across the pads, a new beat from them
4. [Sample a sound](docs/lessons/04-sampling.md): record from a microphone, trim, name it
5. [Shape a sound](docs/lessons/05-shape.md): tune, envelope, filter, effects, 16 Levels
6. [Build a song](docs/lessons/06-song.md): sequences, mutes, SONG, export, resample
7. [Projects](docs/lessons/07-projects.md): save, save as, open, start fresh

Prefer reading? [Your first song](docs/first-song.md) explains the two modes,
then walks the whole thing. All lessons: [docs/lessons](docs/lessons/README.md).

<p align="center"><img src="demos/first-song.gif" alt="A first song from an empty project, following the in-app lesson" width="640"></p>

---

## What it does

- **Pads:** 16 pads in 8 banks, with trim, tune, envelopes, filter, loop,
  reverse, 16 Levels and mute groups.
- **Sampling:** record from any input device onto a pad, with a threshold,
  monitoring and Recall of the last 25 seconds.
- **Chop:** by threshold, into 4, 8 or 16 regions, or by hand.
- **Sequences:** 128 of them, with real-time recording, step edit, quantize,
  swing, note repeat and a metronome.
- **Song mode:** chain sequences, then export a WAV or one long sequence.
- **Effects:** Pad FX, Flex Beat, the Knob FX set and a compressor.
- **Resample:** render a sequence onto a pad.
- **Projects:** one folder per song, auto-saved, with a demo and two kits to
  start from.
- **A command line and a config file:** `term-mpc list`, `term-mpc config`.
- **Two sizes:** the whole panel at 88×36 or bigger, a compact console below.

## Honest status

| Checked by automation | Not yet checked |
| --- | --- |
| every screen, driven headless at three sizes | how it sounds and feels: only an informal listen so far |
| launch, signals and quit in a pty | a real microphone (the input test uses a loopback device) |
| the demos: the engine's real output, recorded and checked | Linux audio on real hardware |

**Differences from the hardware** (the full list is in [PARITY.md](PARITY.md)):

- Keys have no velocity or pressure: a key hit is velocity 100 (127 with FULL
  LEVEL). The mouse gives both (click higher for harder, drag for pressure).
- Held buttons need a terminal that reports key release (kitty). Elsewhere
  they work as one-shot toggles or a short held window.
- Inputs are your computer's devices plus Resample. No MIDI, no CV, no SD
  card, no battery.
- The PROJECT menu has more than the hardware's: a project list, Save As,
  Rename, Duplicate, Delete and Storage.

## More

- [Docs](docs/README.md): [the panel](docs/panel.md), [sampling](docs/sampling.md),
  [projects](docs/projects.md), [configuration](docs/configuration.md), [audio](docs/audio.md).
- [Development](docs/development.md): run `just test all` before a commit
  (no audio device, scratch folders only). `just test input` records through
  a BlackHole loopback without a sound; `just demo record` re-records the demo.

## License

Copyright (C) 2026 lancekrogers. term-mpc is free software under the [GNU General Public
License, version 3](LICENSE): use it, change it and share it, and if you distribute your
version, share its source under the same license. It comes with no warranty.

The sounds in `samples/` are the exception. They were synthesized for this project and are dedicated to the
public domain under [CC0 1.0](LICENSES/CC0-1.0.txt), so use them in any music. What you make
with term-mpc is yours.
