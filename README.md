# term-mpc

A terminal take on the **Akai MPC Sample** workflow: sixteen pads, eight
sequences, chopping, sampling, and a song list — laid out like the hardware,
with the screen above the pads.

## The device

With a large terminal (≥ 88×36) term-mpc draws the **whole MPC Sample layout**:
the top band (AKAI, the MAIN VOLUME slider, the B1-B3 function buttons and a
large SCREEN), the MODE buttons on the left, the K1-K3 sliders and the 4×4 pad
grid in the middle (with the hardware's shift labels printed between the rows),
the PAD PLAY buttons and the sampler/transport on the right, and the LEVEL fader
plus ERASE/NOTE REP on the left. It **scales with the window** — a taller
terminal gets a bigger screen and taller pads instead of empty space.

**Every control is clickable, and the sliders are draggable**: press and drag
the K1-K3 sliders, the MAIN volume and the LEVEL fader. The key printed on each
button is its shortcut.

Colour follows **your terminal's palette** (ANSI colours, default background) —
no baked-in theme — and a fill is used only for a hit or the one active control,
so nothing glares.

Controls the hardware has but term-mpc hasn't implemented yet are drawn dim:
PAD FX / FLEX BEAT / FX SELECT, NOTE ON, REVERSE, 16 LEVELS, NOTE REPEAT.

It is **mode-based** (like the device's mode buttons), so you never have to
memorize a wall of shortcuts: the bottom of the screen always shows what the
current mode's keys do.

```
 term-mpc                                              SEQ 1   120 BPM   ▶ 1.1
  F1 SAMPLE  F2 CHOP  F3 RECORD  F4 SEQ  F5 SONG              ● REC   IN3
╭  SEQ 1  ────────────────────────────────────────────────────────────╮
│ 16 steps · ▶ play · ● REC   enter:toggle step  , .:move  -/=:seq    │
│            ▼        2        3        4                              │
│  1 KICK    █··· ···· ···· ···· ···· ···· ···· ····                    │
│  2 SNARE   ···· █··· ···· ···· ···· ···· ···· ····                    │
│  3 HIHAT   ··█· ··█· ··█· ··█· ··█· ··█· ··█· ··█·                    │
│  …                                                                  │
├──────────────────────────────────────────────────────────────────────┤
│  1 KICK │ 2 SNARE │ 3 HIHAT │ 4 CLAP │ …                             │
├──────────────────────────────────────────────────────────────────────┤
│ status                              context-sensitive legend →       │
╰──────────────────────────────────────────────────────────────────────╯
```

## Modes

Switch with **F1–F5**, or click the mode bar.

| Mode | Key | What it does |
| --- | --- | --- |
| **SAMPLE** | `F1` | Pads play. The screen shows the selected pad's **waveform with START/END markers**; the knobs trim it (and playback honors it). |
| **CHOP** | `F2` | Slices the selected pad's sample (Regions 4/8/16 or Threshold) and the **16 pads become the slices**. `F1` returns to your kit. |
| **RECORD** | `F3` | **Tap a pad to record audio into it**, tap again to stop. Choose the input with `i`. |
| **SEQ** | `F4` | 16 tracks × steps with a moving playhead; sequences are the building blocks. `-`/`=` switch sequences. |
| **SONG** | `F5` | A list of sequences: pick one, `enter` inserts it, `space` plays the chain. |

Pads are always visible and — except in RECORD mode — always playable.

## Getting around

The mode bar's right edge always shows **`? help`** and **`ctrl+c quit`**, and
the line just above the pads explains what the keys do **in the current mode**.

- **`space`** play / stop · **`esc`** **back** (leaves the current screen) · **`?`** help
- **pads**: `1 2 3 4` / `q w e r` / `a s d f` / `z x c v`, or click them
- **`o`** load a `.wav` from `samples/` or `recordings/` into the selected pad
  (the browser shows each file's folder)
- **`ctrl+c`** (or `ctrl+q`) **quit** — your project saves automatically

On first run you get a **GETTING STARTED** screen; `?` brings up the full list,
including where sounds live (`samples/`, `recordings/`) and the project file.

## Making a beat

1. `F4` (SEQ), `space` to play. Tap pads while playing to hear the kit.
2. `ctrl+r` to record: play pads and the hits land on the current step. (`enter`
   toggles a step by hand; `,`/`.` move the step cursor.)
3. `F2` (CHOP) on a break/watch the pads become slices; record those into the
   sequence too.
4. `-`/`=` switch sequences; build a verse/chorus across SEQ 1 / SEQ 2.
5. `F5` (SONG): `enter` adds the current sequence to the song, `space` plays it.

## Knobs (K1–K3)

Knobs are page-dependent, like the hardware's function pages:

- **SAMPLE · TRIM** — `START`, `END`, `TUNE` (all audible)
- **SAMPLE · FX** — `FILTER`, `LEVEL`, `SWING` (press `p` for page 2)
- **CHOP** — `TYPE` (regions/threshold), `AMOUNT`/`THRESH`, `TUNE`
- **SEQ** — `BPM`, `SWING`, `LENGTH`

`tab` selects a knob, `[` / `]` adjust it.

## Sampling

`F3` (RECORD) records audio into pads via `ffmpeg`'s avfoundation backend.
**Tap a pad to start recording into it, tap it again to stop.**

- Recordings are saved to `recordings/` (shown on the RECORD screen); override
  the folder with `TERM_MPC_RECORD_DIR`. Recording into a pad replaces that
  pad's sample (the file is kept, and the pad points at it in `state.json`).
- Press `i` (or tap a pad when no input is chosen) to open the **input picker**;
  the choice is saved in `state.json`. `TERM_MPC_INPUT=':3'` preselects a
  device by index.
- **`ctrl+t` tests the input**: it plays a sound and listens on the chosen
  device, then reports the level (`input test OK — [5] … heard it` or
  `SILENT …`). Use it to confirm a device before recording.
- **Routing matters for system audio.** If your output goes straight to your
  speakers (on this machine it does — “Studio Display Speakers”), then *no*
  loopback device carries any audio, so recording eqMac/Background Music/
  BlackHole gives silence. Route the output through the loopback first: in
  **Audio MIDI Setup** create a **Multi-Output Device** (BlackHole 16ch + your
  speakers) and select it, or run **eqMac / Background Music**. Then pick that
  device and `ctrl+t` should hear it.
- **LENGTH** is `FREE` (up to 30 s) or `SEQ` (the current sequence's length) —
  `l` toggles it. Recording auto-stops at that length, or tap the pad again.
- macOS asks for microphone permission the first time.

Capture streams the device's **native** rate straight to the app, which writes a
correct WAV and labels it with the rate it measures from the capture. That avoids
a subtle ffmpeg trap: forcing `-ar 44100` against a device that misreports its
rate (the Studio Display Microphone claims 96 kHz but runs ~44.1 kHz) resamples
against the wrong rate and time-compresses the result. Stopping kills the capture
and writes the file in Node, so it is immediate and never leaves the mic held.

Tip: pick a real audio interface (e.g. a Volt) rather than a display/voice mic —
those are processed and tend to sound dull.

## Persistence

`ctrl+s` saves and `ctrl+o` loads `state.json`; quitting saves automatically and
launch loads it. It stores the kit (pad assignments + per-pad trim/tune/filter/
level/mute), all eight sequences, the song chain, tempo/swing, the chop settings,
and the sample library. Recordings live in `recordings/` (gitignored).

`TERM_MPC_STATE` overrides the project file and `TERM_MPC_RECORD_DIR` the
recordings folder — useful for keeping tests away from your real project.

## Audio

One-shot playback uses `afplay` (macOS) — one process per hit, inherently
polyphonic. TUNE, LEVEL and the trim END are instant `afplay` flags; the START
offset and FILTER pre-render a segment through `ffmpeg` into a cache. Requires
`afplay` and `ffmpeg` on `PATH` (override with `TERM_MPC_FFMPEG`).

Every child process is tracked in `src/proc.ts` so it can never outlive the
app or pile up: at most 64 at a time (the oldest is killed to make room), a
child still alive past its expected end is assumed wedged in the audio output
and killed, and exit — quit, crash, or any termination signal — kills
everything. Quitting or killing term-mpc leaves no `afplay` behind. Overrides:
`TERM_MPC_MAX_PROCS`, `TERM_MPC_STUCK_MS`, `TERM_MPC_AFPLAY`.

Run the lifecycle tests with `npm test`; they use a fake `afplay`, so no audio
hardware is involved.

## Running

```sh
npm start                                                    # interactive
TERM_MPC_SMOKE=1 node --experimental-strip-types src/app.ts  # headless smoke
node --experimental-strip-types src/spike.ts                 # audio one-shot spike
```

`npm run build` compiles a native binary with `scriptc` (needs clang + a linker).

## Source

| File | Purpose |
| --- | --- |
| `src/app.ts` | The TUI: modes, state, input, drawing |
| `src/wav.ts` | WAV parsing + peak envelope for the waveform |
| `src/audio.ts` | afplay/ffmpeg playback engine |
| `src/sampler.ts` | Audio-input capture (ffmpeg avfoundation → WAV) |
| `samples/` | Synthesized drum one-shots (kick, snare, hihat, clap, tick) |
| `recordings/`, `state.json` | Captured samples and saved project (gitignored) |

## Reference Documents

- Per-device feature breakdown: `workflow/explore/explore-vercel-tui-library/SAMPLER-RESEARCH.md`
- Akai *MPC Sample User Guide* (v1.0) drove this interface (SAMPLE / CHOP /
  RECORD / SEQ / SONG, trim page, chop types, sequence/song model).
