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

The screen is drawn as the hardware panel (in a terminal of at least 88x36):
mode buttons on the left, SHIFT / PAD BANK / ERASE / transport on the right,
B1-B3 above the screen, K1-K3 below it, the fader, MAIN VOLUME with the bank
letter, L/R meters and the 16 pads. Every button shows its key and, in red,
its SHIFT function. Smaller terminals get a compact console with the same keys.
Controls whose screens have not been built yet open a placeholder that says so.

The bottom line always shows what K1-K3, B1-B3, the encoder and -/+ do on the
current screen; `?` lists every key, page by page.

## Keys

| Control | Key | SHIFT |
| --- | --- | --- |
| Pads 1-16 (pad 1 bottom-left) | `z x c v` / `a s d f` / `q w e r` / `1 2 3 4` | the pad's printed SHIFT function (`Z`… or `tab` then the pad) |
| SHIFT | `tab` (sticky) | |
| SAMPLE · SEQ · PAD FX · KNOB FX | `F1` `F2` `F3` `F4` | INPUT CONFIG · STEP EDIT · FLEX BEAT · FX SELECT |
| CHOP · LOOP · MUTE · 16 LEVELS | `5`/`F5` `g`/`F6` `m`/`F7` `6`/`F8` | NOTE ON · REVERSE · UNMUTE ALL · TYPE |
| SAMPLE RECORD · SEQ RECORD | `F9` / `ctrl+e` · `F10` / `ctrl+r` | RECALL |
| PLAY · STOP · play/stop | `p` · `.` (twice: all off) · `space` | CONTINUE |
| ERASE · NOTE REPEAT | `backspace` · `n` | COPY · TRIPLET |
| PAD BANK · SAMPLE SELECT · TAP TEMPO | `b` · `;` · `t` | PREV BANK · SAVE SAMPLE · METRO |
| B1 B2 B3 | `7` `8` `9` | |
| K1 K2 K3 | `y`/`h` `u`/`j` `i`/`k` | upper case |
| fader · encoder · MAIN VOLUME | `o`/`l` · `←`/`→` + `enter` · `]`/`[` | |
| - / + | `-` `=` (or `↓` `↑`) | UNDO / REDO (also `ctrl+z` / `ctrl+y`) |

SHIFT, ERASE and the other modifiers act while held where the terminal reports
key release (kitty keyboard protocol) and always work as one-shot toggles: press
ERASE, then a pad. `esc` goes back, `ctrl+s` saves, `ctrl+c` quits (the project
also saves on exit).

Mouse: click a pad higher for a harder hit; drag on it for pressure; drag a knob
or slider; the wheel turns whatever is under the pointer.

## Making a beat

1. `F2` (SEQ): the pads pick sequences (PAD BANK reaches all 128); while
   playing, a picked sequence is queued. Hold `F2` and press `F1` for
   Sample/Seq mode (pads play samples, the Sequence display stays).
2. `F10` arms recording (the pads play samples), `space` plays and records;
   `F10` again keeps playing, `.` stops. B1 opens the BPM window (`enter`
   switches whole/decimal, B1 closes it), B2 SEQ/GBL tempo, B3 Rec Quantize.
3. SHIFT+SEQ (`tab` `F2`) is Step Edit: `←`/`→` step at Q, `-`/`=` or a pad
   picks an event, the fader (`o`/`l`) nudges it, K3 sets its velocity.
4. SHIFT+pad 14 (`@`) is Time Correct: pads (or B2 all), K1 Q, K2 Shift,
   K3 Swing, B3 Do It.
5. SHIFT+pad 12 (`R`) opens SONG: pads pick a sequence, B3 inserts it,
   `p` plays from the top, `P` from the highlight; B1 exports it as audio
   (name it with the encoder, B3 Do It) or as one long sequence.

## Sampling

SAMPLE RECORD (`F9`) records audio into pads via `ffmpeg`'s avfoundation backend.
**Tap a pad to start recording into it, tap it again to stop.**

- Recordings are saved to `recordings/` (shown on the RECORD screen); override
  the folder with `TERM_MPC_RECORD_DIR`. Recording into a pad replaces that
  pad's sample (the file is kept, and the pad points at it in `state.json`).
- Press SHIFT+SAMPLE (`tab` then `F1`), or tap a pad when no input is chosen, to open the **input picker**;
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
  K1 sets it. Recording auto-stops at that length, or tap the pad again.
- macOS asks for microphone permission the first time.

Capture streams the device's **native** rate straight to the app, which writes a
correct WAV and labels it with the rate it measures from the capture. That avoids
a subtle ffmpeg trap: forcing `-ar 44100` against a device that misreports its
rate (the Studio Display Microphone claims 96 kHz but runs ~44.1 kHz) resamples
against the wrong rate and time-compresses the result. Stopping kills the capture
and writes the file in Node, so it is immediate and never leaves the mic held.

Tip: pick a real audio interface (e.g. a Volt) rather than a display/voice mic —
those are processed and tend to sound dull.

## Projects and the sample browser

Projects live in `projects/<name>/project.json` (override the folder with
`TERM_MPC_PROJECTS_DIR`), with the samples they use in `projects/<name>/samples/`.
The current project auto-saves in the background and on quit, and the last one
opened reopens at launch; an unsaved project (New Project, a demo, a kit) is kept
in `projects/.working/` until Save Project names it. A first launch with an old
`state.json` and no projects imports it once as a named project (the file is left
alone); a launch with neither opens a copy of the demo. Recordings go into the current project's `samples/` folder unless
`TERM_MPC_RECORD_DIR` names one.

SHIFT+PAD 16 (`$`) opens PROJECT: **Load Project** (Demos, Kits, User; in Kits
the encoder push loads the kit with its sequences and B3 LOAD KIT only its pads
and samples), **Save Project** (type a name: ⏎ saves, esc cancels; the encoder,
-/+ and B1-B3 work as on the hardware) and **New Project** (B3 confirms).
Saving copies every sample the project uses from outside the shipped `samples/`
and `content/` into its folder. Demos and kits ship read-only in `content/`.

SAMPLE SELECT (`;`) browses folders: the encoder (or ↑/↓) moves, push opens a
folder or loads the file into the selected pad, B1 goes back, B2 switches between
INTERNAL (`samples/`) and USER (this project's samples, `~/Music/term-mpc` or
`TERM_MPC_SAMPLES_DIR`, other projects), B3 turns auto-preview on/off. WAV files
are used in place; mp3, aif/aiff, flac and ogg are converted once to a WAV in
the project's samples.

`ctrl+s` saves and `ctrl+o` reloads the current project. `TERM_MPC_STATE`
names a single project file instead of the projects folder (no import, no
last-opened pointer) — useful for keeping tests away from your real projects.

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
| `content/` | Read-only demo project and kits |
| `projects/`, `recordings/`, `state.json` | Saved projects, captured samples, the old single-file project (gitignored) |

## Reference Documents

- Per-device feature breakdown: `workflow/explore/explore-vercel-tui-library/SAMPLER-RESEARCH.md`
- Akai *MPC Sample User Guide* (v1.0) drove this interface (SAMPLE / CHOP /
  RECORD / SEQ / SONG, trim page, chop types, sequence/song model).
