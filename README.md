# term-mpc

A terminal MPC-style sample device: 16 pads, three banks, a 16-step sequencer,
Q-Link knobs, real waveform display, and live sample triggering — laid out like
the hardware, with the display **above** the pads.

```
 term-mpc   A  B  C                              ▶  120.0 BPM  1.1
╭ DISPLAY ───────────────────────────────────────────────────────╮
│ KICK.WAV  pad 1  44.1kHz mono  0.45s                            │
│ waveform                              K1  TRIM              0.00 │
│ ████████████████████████              ░░░░░░░░░░░░░░░░░░░░░░░░░ │
│ ██████████  ██ █ █ █                  K2  TUNE              0.50 │
│ █████  ██ █                           ███████████░░░░░░░░░░░░░░ │
│ 1        2        3        4          K3  FLTR              1.00 │
│ ███ ······························    ██████████████████████████ │
│     ▲                                                           │
│ PATTERN pad 1 kick  step 2/16  playing                          │
╰─────────────────────────────────────────────────────────────────╯
╭──────────╮ ╭──────────╮ ╭──────────╮ ╭──────────╮
│ 1 KICK   │ │ 2 SNARE  │ │ 3 HIHAT  │ │ 4 CLAP   │
╰──────────╯ ╰──────────╯ ╰──────────╯ ╰──────────╯
   … 4×4 pad grid …
```

## Controls

| Key | Action |
| --- | --- |
| `1 2 3 4` / `q w e r` / `a s d f` / `z x c v` | Trigger the 16 pads (classic drum-rack layout) |
| Mouse click | Trigger a pad |
| Arrow keys | Move the pad selection |
| `space` | Play / stop the loop |
| `ctrl+r` | Record (overdub) — arms and starts playback; pad hits are written to the current step |
| `ctrl+e` | Sample the audio input into the selected pad (opens the input picker on first use) |
| `ctrl+d` | Choose the input device (microphone / interface) |
| `m` | Metronome on / off (click on each beat) |
| `l` | Loop length: 4 / 8 / 16 / 32 steps |
| `g` | Swing: 0 / 20 / 40 / 60 % |
| `enter` | Toggle the current step for the selected pad |
| `,` `.` | Move the step cursor |
| `backspace` | Clear the selected pad's steps |
| `delete` | Clear the bank's steps |
| `b` | Mute the selected pad in the pattern (manual hits still sound) |
| `-` `=` | Pad velocity down / up |
| `n` | Cycle the selected pad's sample |
| `p` | Append the current bank to the song chain |
| `ctrl+p` | Song mode on / off (play the chain, one bank per loop) |
| `tab` / `shift+tab` | Select the Q-Link knob (K1–K3) |
| `[` `]` | Adjust the selected knob |
| `shift+A` `shift+B` `shift+C` | Switch bank |
| `t` | Tap tempo |
| `ctrl+z` / `ctrl+y` | Undo / redo |
| `ctrl+s` / `ctrl+o` | Save / load `state.json` |
| `?` | Help overlay |
| `esc` / `ctrl+c` | Quit (saves state) |

### Making a beat

1. `space` to start the loop (default 120 BPM, 16 steps).
2. With a pad selected, `enter` toggles steps for it, or `ctrl+r` to record live:
   play pads with the keyboard/mouse while the loop runs and the hits land on
   the current step.
3. Arrows pick a pad; `shift+A/B/C` switch banks; `n` swaps a pad's sample.
4. `m` for a metronome while you play; `l` for loop length, `g` for swing.
5. `b` mutes a pad's part; `-`/`=` set its velocity (shown as a bar on the pad's bottom edge).
6. `ctrl+s` saves — and quitting saves automatically to `state.json`, reloaded
   on the next launch.

### Song mode

Banks A/B/C each carry their own pad assignments and patterns. Build an
arrangement with the song chain:

- `p` appends the current bank to the chain (e.g. `A A B A`).
- `ctrl+p` toggles song mode; while it plays, the transport advances to the
  next bank in the chain at the end of every loop.

The chain shows in the display (`SONG 1/4  A B C A`) and persists in `state.json`.

### Sampling

`ctrl+e` records from the audio input into the selected pad. It uses `ffmpeg`'s
avfoundation backend and saves a mono 44.1 kHz WAV under `recordings/`.
Recordings become normal samples — they show in the waveform, tune/filter with
the knobs, and persist across launches.

- The first `ctrl+e` opens an **input device picker** (arrow keys + `enter`);
  `ctrl+d` reopens it any time. The choice is saved in `state.json`, and the
  header shows `IN<index>`.
- `TERM_MPC_INPUT=':3'` preselects a device by avfoundation index (skips the
  picker).
- macOS asks for microphone permission the first time; permission denials and
  device errors appear in the status line.
- Recording runs until you press `ctrl+e` again (30 s safety cap).
- Heads-up: some devices report the wrong sample rate through avfoundation —
  e.g. the Studio Display Microphone claims 96 kHz and is captured at roughly
  half length, so it plays back sped up. If the status mentions a short capture,
  pick a different device (a real interface like the Volt 476 behaves
  correctly). The default `:0` is often a virtual device (eqMac) that records
  silence, which is why choosing the input matters.

The knobs are real:

- **K1 TRIM** — start offset (rendered with ffmpeg, cached)
- **K2 TUNE** — playback rate (±1 octave, instant via `afplay -r`)
- **K3 FLTR** — low-pass cutoff (rendered with ffmpeg, cached)

## Audio

One-shot playback uses `afplay` (macOS), one process per hit — inherently
polyphonic, no audio graph to manage. Latency was measured in the spike
(see `SPIKE-RESULTS.md`). TUNE maps onto `afplay -r`; TRIM and FILTER are
rendered on demand by `ffmpeg` into `$TMPDIR/term-mpc-cache` and played back
once ready, falling back to the original until then. Quiet samples get makeup
gain from `afplay -v`.

Requires `afplay` (macOS) and, for TRIM/FILTER, `ffmpeg` on `PATH`
(override with `TERM_MPC_FFMPEG`).

## Running

```sh
npm start                                        # interactive
TERM_MPC_SMOKE=1 node --experimental-strip-types src/app.ts   # headless smoke
node --experimental-strip-types src/spike.ts     # audio one-shot spike
node --experimental-strip-types src/latency.ts   # trigger overhead probe
```

`npm run build` compiles a native binary with `scriptc` (needs clang + a linker).

## Source

| File | Purpose |
| --- | --- |
| `src/app.ts` | The TUI: state, input, layout, drawing |
| `src/wav.ts` | WAV parsing + peak envelope for the waveform |
| `src/audio.ts` | afplay/ffmpeg playback engine |
| `src/sampler.ts` | Audio-input sampling via ffmpeg/avfoundation |
| `samples/` | Synthesized drum one-shots (kick, snare, hihat, clap, tick) |
| `recordings/` | Samples captured with `ctrl+e` (gitignored) |
| `state.json` | Saved project: pads, patterns, mute/velocity, chain (gitignored) |

## Reference Documents

- Per-device feature breakdown: `workflow/explore/explore-vercel-tui-library/SAMPLER-RESEARCH.md`
- Unified feature matrix and prioritized feature list: `workflow/explore/explore-vercel-tui-library/RESEARCH.md`
