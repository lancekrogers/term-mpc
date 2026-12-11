# term-mpc

<p>
  <a href="package.json"><img src="https://img.shields.io/badge/Node-24%2B-5FA04E?logo=nodedotjs&amp;logoColor=white" alt="Node 24+"></a>
  <a href="src"><img src="https://img.shields.io/badge/TypeScript-no%20build%20step-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript, no build step"></a>
  <a href="#requirements"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-555" alt="Platform: macOS and Linux"></a>
  <a href="PARITY.md"><img src="https://img.shields.io/badge/guide%20parity-200%20of%20233%20exact-2ea44f" alt="Guide parity: 200 of 233 behaviours exact"></a>
  <a href="https://github.com/Obedience-Corp/festival"><img src="https://img.shields.io/badge/built%20with-Festival-7c3aed.svg" alt="Built with Festival"></a>
</p>

A terminal take on the **Akai MPC Sample**: sixteen pads in eight banks, 128
sequences, chopping, sampling, a song list, Pad FX, Flex Beat, Knob FX and the
compressor, laid out like the hardware, with the screen above the pads. Sound
comes from a resident audio engine that renders every voice, effect and the
sequencer itself, so a hit costs no process start.

**New here? Start with [your first song](docs/first-song.md).** It explains
the two modes, SAMPLE for your sounds and SEQ for patterns. Then it walks a
song step by step: load a kit, record a pattern, record a sample onto a pad,
record a second pattern, chain them in Song, export a WAV and save.
In the app, the same steps show beside the pads and tick off as you go; it is
the first lesson in the `ctrl+g` menu.

**Then the [lessons](docs/lessons/README.md)**, each a few minutes long and
each in the app under `ctrl+g`. A lesson shows one step at a time, what to do
and why, with the exact keys, and moves on when the app shows you did it;
`ctrl+n` skips a step, `ctrl+b` goes back one. Finished lessons keep their tick.
A lesson starts in a new project and keeps the one you had open (unsaved work
is saved first as `Unsaved work`):
1. [First song](docs/lessons/01-first-song.md)
2. [Finger drumming](docs/lessons/02-drums.md): metronome, count-in, overdub,
   undo, erase, quantize, swing
3. [Chop a loop](docs/lessons/03-chop.md): slices across the pads, a trimmed
   slice, a new beat from them
4. [Sample a sound](docs/lessons/04-sampling.md): SAMPLE REC from a microphone,
   the threshold, trimming, saving it under a name
5. [Shape a sound](docs/lessons/05-shape.md): tune, envelope, filter, Pad FX,
   Knob FX, the fader, 16 Levels
6. [Build a song](docs/lessons/06-song.md): several sequences, mutes and mute
   groups, SONG, a WAV, resampling a part to a pad
7. [Projects](docs/lessons/07-projects.md): Save, Save As, opening another
   project, New Project, the recent list

`PARITY.md` goes through the user guide behaviour by behaviour: what matches,
what is approximated and how, and what proves each one.

## Demo

![term-mpc playing the Starter Beat, sweeping a Knob FX filter](demos/term-mpc.gif)

[The full demo with sound](demos/term-mpc.mp4) (47 s): a few pads, the
Starter Beat, a Knob FX low-pass sweep, a latched Pad FX Beat Repeat, four
claps recorded into the sequence and played back, and CHOP.

`npm run demo` records it again (it needs `vhs`, `ttyd`, `ffmpeg`, `perl` and
the JetBrainsMono Nerd Font). VHS types the keys of `demos/term-mpc.tape` into
the real app in a real terminal, and the engine writes what it plays to a file
instead of a device. The run then puts that audio under the video and checks
it: the screens the tape expects appeared, the audio has the hits and the
filter sweep, the saved project holds the recorded claps, the app quit
cleanly, and pads light with their sound from start to end. If any check
fails, it exits 1 and leaves `demos/` untouched. Everything it writes is under
`/tmp/term-mpc-demo`, and nothing plays through the speakers.

The video proves the engine rendered that audio in real time from those
keystrokes. It does not prove CoreAudio output or latency.

`npm run demo:song` (`just demo song`) records a second tape,
`demos/song.tape`. It starts from an empty project and follows only the
first-song guide: it loads a kit, records a sequence, resamples it onto a pad,
records a second sequence with that sample, chains them in Song, exports a
WAV, saves the project and relaunches the app. Then it checks
the run:
- the guide showed each step and ticked it
- the saved project holds both sequences and the song
- the WAV has sound and the song's length
- the relaunch reopened the project.

It writes only under `/tmp/term-mpc-demo-song` and plays no sound, and on
success it refreshes `demos/first-song.gif`. `demos/song-skip.tape` leaves a
step out, and those checks must fail on it.

## Requirements

- macOS or Linux, and Node 24. Node runs the TypeScript directly; there is no
  build step.
- On macOS, `cc` (the Xcode Command Line Tools). The first launch compiles the
  small CoreAudio helpers in `native/sink.c` (output) and `native/capture.c`
  (input) and caches them in `~/Library/Caches/term-mpc`.
- On Linux, one audio player: `pw-cat` (PipeWire), `pacat`/`paplay`
  (pulseaudio-utils, also works with PipeWire's pulse server), or `aplay`
  (alsa-utils). `pactl` lists the input sources. **Linux output and input are
  not yet verified by listening**; see "Needs a listening check".
- `ffmpeg`. It lists the macOS inputs, captures audio input on Linux (pulse)
  and on macOS when the capture helper cannot be built, converts mp3, aif,
  flac and ogg files, and is a fallback output.

## Install

```sh
just install          # copies the app to ~/.local/share/term-mpc, puts term-mpc in ~/.local/bin
term-mpc
```

Projects live outside the app, so reinstalling never touches them. The app
picks the folder itself, the same way whether it was installed or started
from a checkout (see [Configuration](#configuration)). `just install to <prefix>` installs somewhere else, `just install link`
points the command at this checkout instead of a copy, and `just install remove`
takes the command away and lists what is left on disk. `just doctor` checks
Node, the compiler (macOS) or the audio player and `pactl` (Linux), and ffmpeg.

## Running

From the checkout, `just` lists everything. The groups:

```sh
just setup            # npm ci
just run              # the device, from this checkout
just run list         # any term-mpc arguments (see Command line)
just test             # unit tests, the smoke at both layouts, the pty lifecycle (scratch paths, no audio device)
just test smoke 80 24 # one smoke size
just test input       # record from the BlackHole 16ch loopback, silently (see Testing the input)
just demo             # record and check the demo video (see Demo)
```

The same things without `just`:

```sh
npm install
npm start                                                    # the device (npm start -- list passes arguments)
npm test                                                     # engine, model and interface tests
npm run test:pty                                             # launch, quit and signal handling in a real pty
npm run demo                                                 # record and check the demo video (see Demo)
TERM_MPC_SMOKE=1 node --experimental-strip-types src/app.ts  # headless smoke: drives every screen, prints the checks
```

The smoke and the tests in `just test` never open an audio device: they use
the null sink, a fake helper or a fake `afplay`. The one test that builds and runs the real
CoreAudio helper is skipped unless `TERM_MPC_TEST_NATIVE_SINK=1`. To keep a smoke run away
from your own projects and config file, point it at a scratch folder (`just
test` does this; `TERM_MPC_TEST_DIR` picks its folder):

```sh
TERM_MPC_SINK=null TERM_MPC_STATE=/tmp/mpc/state.json TERM_MPC_RECORD_DIR=/tmp/mpc/rec \
  TERM_MPC_PROJECTS_DIR=/tmp/mpc/projects XDG_CONFIG_HOME=/tmp/mpc/config \
  TERM_MPC_SMOKE=1 node --experimental-strip-types src/app.ts
```

`TERM_MPC_COLS` and `TERM_MPC_ROWS` set the smoke's terminal size (default
100x40). At 80x24 it checks the compact console.

The `just test` recipes put every path under `TERM_MPC_TEST_SCRATCH` (default
`/tmp/term-mpc-test`).

### Testing the input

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
   delay, a recording and its caps, and the failures: a device name that is
   not there, stopping before any audio, and a helper that cannot start.
2. `scripts/input-loopback-pty.py` runs the app in a pty on a file sink: the
   input chosen in the `ctrl+d` picker, the level on screen, a pad-tapped take
   (24-bit, length, pitch, alignment with the tap), playing that take back
   from its pad through the file sink, threshold start, chops, SEQ length,
   Recall, Monitor, Input Config, `ctrl+t`, and stand-in helpers for the
   failures (a missing or disconnected device, a helper that fails, a
   capture that ends at once, one that never sends audio). Last it ends the app with SIGTERM,
   SIGHUP, a closed terminal and SIGKILL in the middle of a take and checks
   that no capture process is left.

Both refuse to run unless every `TERM_MPC_*` path is inside
`TERM_MPC_TEST_SCRATCH` and the sink is `null` or a file there, and every
capture they start is capped in seconds and in frames.
`TERM_MPC_LOOPBACK_DEVICE` names another loopback device.

## The device

With a large terminal (≥ 88×36), term-mpc draws the **whole MPC Sample panel
in the hardware's arrangement**:

- across the top: AKAI, the three B1-B3 buttons over the display, MPC SAMPLE;
  under them the round MAIN VOLUME knob, the current bank as one large letter
  with a green LED (lit while the audio output runs), the display, the
  five-LED L/R meters (IN while sampling) and the speaker grille
- the left column: MODE (SAMPLE, SEQ, PAD FX, KNOB FX), SHIFT and PAD BANK,
  the fader with its LED, then ERASE and NOTE REPEAT
- the middle: the round K1-K3 knobs over the 4×4 pads, each pad's number and
  SHIFT function printed under it, as on the panel
- the right column: PAD PLAY (CHOP, MUTE, LOOP, 16 LEVELS), SAMPLE SELECT and
  TAP TEMPO, the encoder wheel with − and + under it, SAMPLE REC and SEQ REC,
  then STOP and PLAY

Buttons are filled caps in the hardware's colours: SAMPLE and SEQ dark grey,
the FX pair orange, PAD PLAY blue, SHIFT darker, the rest grey, with a red bar
on the record pair, white on STOP and green on PLAY. Pads are grey, outlined
blue in Sample Mode and green in Sequence Mode (a sequence with notes), the
selected pad outlined yellow; MUTE lights them red and yellow.

**The panel shows what does something right now.** A button is bright while
it is in effect, normal when pressing it does something on this screen, and
dark when it does nothing here (CHOP, LOOP and 16 LEVELS in Sequence Mode, for
example). Pressing a dark control does nothing but say so. Knobs, B1-B3, the
encoder and the fader go dark the same way. One table (`src/ui/live.ts`)
decides all of it, so the lights, the bottom line and explain mode always
agree.

**Explain mode** (`\`, or `ctrl+/` where the terminal sends it): press any
control (a key, a click or the wheel) and the display says what it does on
this screen, its SHIFT function and its key, in plain words, instead of doing
it. Sampler words (chop, resample, 16 levels, note repeat, quantize, swing,
pad bank, sequence vs song, Pad FX vs Knob FX, takeover) get a one-line
definition. `\` again or `esc` leaves.

**SHIFT**: tap `tab`, then a control, for its red function (the shifted key,
`Z`, `!` and so on, does both at once). While SHIFT is on, a ⇧ SHIFT tag
shows on the display, the red names light up and the pad names dim.

The display shows what the hardware's does. A row of B1-B3 tabs runs across
the top, the one in effect highlighted. **Sample Mode** has the pad and sample
(`A01  kick`), the Note On, Reverse, Loop and 16 Levels icons, the stereo
waveform between two rulers with its start, end and loop markers, and the
three knob parameters along the bottom, the selected one bracketed.
**Sequence Mode** has the tempo, SEQ/GBL and Rec Quant tabs, `Seq A01`, the
time signature, metronome setting and count-in icon, the playhead as
`001 . 01 . 000` (bar, beat, tick), a lane per pad with notes, and the length,
Q and RT Swing along the bottom. The current sequence's pad flashes while
stopped. B1 opens the BPM window with the tempo in large digits.

What a terminal needs and the panel lacks: the transport (playhead, sequence,
tempo) sits under MAIN VOLUME, and each control shows its key.

The panel has a **natural size** (up to 122×46). A bigger terminal shows it at
that size, centred, rather than stretching the display or spreading the
columns apart. Smaller terminals get a compact console: the same display, a
pad grid and the same keys, without the panel.

**Every control is clickable, and the knobs and fader are draggable** (drag
sideways on a knob). Colour follows **your terminal's palette** for text and
the default background. Small tags on a pad mark Mute (M), Loop (L), Reverse
(R) and Note On (H).

The bottom line lists what is live on the current screen with its keys, from
the same table as the lights; `?` lists every key, page by page. A
lesson (`ctrl+g`) takes the meters' and speaker's place while it is open.

**Arrows**: `↑`/`↓` move up and down any list or menu (the sample browser,
the Project menu and its lists, FX SELECT, the Song list, the Fader menu,
Input Config and MIDI Config rows). On a value they raise and lower it, as +
and − do. The encoder (`←`/`→`) turns as the hardware's does: right
(clockwise) is the next item, further down a list. The wheel over the display
scrolls a list the same way.

## Keys

The panel controls, from the binding table in `src/ui/bindings.ts` (a test
checks this table against it):

| Control | Key | SHIFT | SHIFT key |
| --- | --- | --- | --- |
| SAMPLE | `f1` `ctrl+a` | INPUT CONFIG | `shift+f1` |
| SEQ | `f2` `ctrl+w` | STEP EDIT | `shift+f2` |
| PAD FX | `f3` `ctrl+p` | FLEX BEAT | `shift+f3` |
| KNOB FX | `f4` `ctrl+k` | FX SELECT | `shift+f4` |
| CHOP | `5` `f5` | NOTE ON | `%` `shift+f5` |
| LOOP | `g` `f6` | REVERSE | `G` `shift+f6` |
| MUTE | `m` `f7` | UNMUTE ALL | `M` `shift+f7` |
| 16 LEVELS | `6` `f8` | TYPE | `^` `shift+f8` |
| SAMPLE REC | `f9` `ctrl+e` | RECALL | `shift+f9` |
| SEQ REC | `f10` `ctrl+r` | RECALL | `shift+f10` |
| PLAY | `p` | CONTINUE | `P` |
| STOP (twice quickly: all audio off) | `.` | | |
| PLAY/STOP | `space` | CONTINUE | `shift+space` |
| ERASE | `backspace` | COPY | `shift+backspace` |
| NOTE REPEAT | `n` | TRIPLET | `N` |
| PAD BANK | `b` | PREV BANK | `B` |
| SAMPLE SEL | `;` | SAVE SAMPLE | `:` |
| TAP TEMPO | `t` | METRO | `T` |
| SHIFT (sticky: tap, then the control) | `tab` `shift+tab` | | |
| − | `-` | UNDO | `_` `ctrl+z` |
| + | `=` | REDO | `+` `ctrl+y` |
| B1 · B2 · B3 | `7` · `8` · `9` | | `&` · `*` · `(` |
| K1 (turn up / down) | `y` / `h` | | `Y` / `H` |
| K2 (turn up / down) | `u` / `j` | | `U` / `J` |
| K3 (turn up / down) | `i` / `k` | | `I` / `K` |
| FADER (up / down) | `o` / `l` | | |
| ENCODER (turn / push) | `→` / `←` · `enter` | | `shift+→` / `shift+←` · `shift+enter` |
| MAIN VOLUME (up / down) | `]` / `[` | | |

The `ctrl` keys beside `f1`-`f4` are for keyboards whose function keys are
media keys.

The pads, numbered as on the hardware (pad 1 bottom-left), with the function
printed under each:

| Pad | Key | SHIFT | SHIFT key |
| --- | --- | --- | --- |
| 13 14 15 16 | `1` `2` `3` `4` | TRIM SAMPLE · TIME CORRECT · WARP · PROJECT | `!` `@` `#` `$` |
| 9 10 11 12 | `q` `w` `e` `r` | FADER · REC QUANTIZE · RESAMPLE · SONG | `Q` `W` `E` `R` |
| 5 6 7 8 | `a` `s` `d` `f` | COMPRESSOR · HALF SPEED · DOUBLE SPEED · MIDI CONFIG | `A` `S` `D` `F` |
| 1 2 3 4 | `z` `x` `c` `v` | FULL LEVEL · HALF SEQ · DOUBLE SEQ · COUNT-IN | `Z` `X` `C` `V` |

And the app's own keys:

| Control | Key | Does |
| --- | --- | --- |
| HELP | `?` | every key, page by page |
| EXPLAIN | `\` `ctrl+/` | explain mode: the next control says what it does on this screen instead of doing it; `\` again or `esc` leaves |
| ↑/↓ | `↑` `↓` | up and down a list or menu (the highlight moves the way the arrow points); on a value, raise or lower it like + and − |
| GUIDE | `ctrl+g` | the lessons: pick one, skip or go back a step |
| BACK | `esc` | close / disarm / back to SAMPLE |
| SAVE | `ctrl+s` | save the project now (it also auto-saves) |
| RELOAD | `ctrl+o` | reload the project from disk |
| INPUT TEST | `ctrl+t` | play a sound and check the input hears it |
| INPUT | `ctrl+d` | choose the input device |
| QUIT | `ctrl+c` `ctrl+q` | quit (saves) |

**SHIFT and the other modifiers** (ERASE, MUTE, NOTE REPEAT, PAD BANK, TAP
TEMPO, SAMPLE, SEQ) behave as follows:
- They act while held where the terminal reports key release (kitty keyboard
  protocol).
- Everywhere they also work as one-shot toggles: press ERASE, then a pad.
- A key with no release report counts as held for about half a second.
- Holding one with the mouse always works.

**Mouse:**
- Click a pad higher for a harder hit, and drag on it for pressure (Pad FX
  amount).
- Drag a knob or slider.
- The wheel turns whatever is under the pointer.

Knobs and the fader follow the takeover mode set in MIDI CONFIG (Pickup, Scaled
or Instant) when dragged. An arrow beside the control points toward the
parameter's value until the control catches it. Keys always change the value
directly.

## Screens

| Screen | Open with | What it does |
| --- | --- | --- |
| SAMPLE | `f1` `ctrl+a` | waveform with Start/End/Loop markers; B1 Trim/Mix/Amp Env, B2 Tune/Play, B3 Filter/Filt Env pages; SHIFT+B1 Loop Lock, SHIFT+B2 Normalize |
| CHOP | `5` | Threshold, Regions 4/8/16 or Manual; pads play slices; SHIFT+B1 Extract, B2 Split, B3 Merge |
| SAMPLE RECORD | `f9` | Source, Rec Length (Free/Seq), Threshold, Monitor; tap a pad to record |
| INPUT CONFIG | `shift+f1` | source, threshold, monitor, Rec Input Effects |
| SAMPLE SELECT | `;` | browse `samples/` and the USER tree; B3 auto-preview |
| SEQ | `f2` `ctrl+w` | pads pick sequences; length, Q, swing, BPM window, SEQ/GBL tempo, Rec Quantize |
| STEP EDIT | `shift+f2` | step at Q, pick an event, fader nudges it, K3 velocity |
| TIME CORRECT | `@` | quantize, shift and swing chosen pads |
| SONG | `R` | a list of sequences; play it, export it as audio or as one sequence |
| PAD FX | `f3` `ctrl+p` | 16 performance effects on the pads, B1 Latch, up to four at once |
| FLEX BEAT | `shift+f3` | 15 time effects on the playing sequence, pad 1 Empty |
| KNOB FX / FX SELECT | `f4` `ctrl+k` / `shift+f4` | the guide's 26 effects (28 entries: three reverb sizes) on K1-K3; pick the effect and the pads it affects |
| COMPRESSOR | `A` | Attack, Release, Amount, In Boost, Color, Bypass |
| FADER | `Q` | pick what the fader controls, or turn it off |
| RESAMPLE | `E` | render the current sequence onto a pad |
| MIDI CONFIG | `F` | takeover modes, Reset Settings, Reset Data |
| PROJECT | `$` | Load (Demos, Kits, User), Save, New Project; then Projects, Save As, Rename, Duplicate, Delete, Storage |

## Making a beat

1. **Pick a sequence.** Press `f2` (SEQ): the pads pick sequences, and PAD
   BANK reaches all 128. While playing, a picked sequence is queued and its
   pad blinks until it starts. Hold `f2` and press `f1` for Sample/Seq mode:
   the pads play samples while the Sequence display stays.
2. **Record.** `f10` arms recording (the pads play samples). `space` plays
   and records. `f10` again keeps playing, and `.` stops.
   - B1 opens the BPM window: `enter` switches whole/decimal, and B1 closes it.
   - B2 switches between SEQ and GBL tempo.
   - B3 turns Rec Quantize on or off.
3. **Edit steps.** SHIFT+SEQ (`tab` `f2`) is Step Edit: `←`/`→` step at Q,
   `-`/`=` or a pad picks an event, the fader (`o`/`l`) nudges it, and K3
   sets its velocity.
4. **Fix the timing.** SHIFT+pad 14 (`@`) is Time Correct: pick pads (or B2
   for all), then K1 Q, K2 Shift, K3 Swing, and B3 Do It.
5. **Build a song.** SHIFT+pad 12 (`R`) opens SONG.
   - Pads pick a sequence and B3 inserts it.
   - `p` plays from the top, and `P` from the highlight.
   - B1 exports: B2 makes an audio mixdown (type a name, `enter` or B3 to
     render it) and B3 makes one long sequence in the next free slot.

## Sampling

SAMPLE RECORD (`f9`) records into pads. **Tap a pad to start recording into
it, tap it again to stop**:
- STOP also stops and keeps you in Sample Record.
- SAMPLE RECORD stops and returns to Sample Mode with the take selected.
- Tapping other pads while recording drops chop points.

The engine does the recording, so a take lines up with what you hear. Each
take is saved as a 24-bit WAV.

- **K1 Source** picks one of:
  - one of the computer's input devices at its native rate: on macOS through
    the CoreAudio helper (`native/capture.c`), which opens the device by name
    and uses channels 1 and 2 (a mono device plays on both sides); on Linux
    through `ffmpeg`'s pulse input
  - the system-audio shortcut
  - **Resample**, which records the engine's own output.

  Turning K1 opens each device it passes. To choose without that, use the
  picker or `TERM_MPC_INPUT`.
- **Choosing the input.** Nothing is recorded until an input is chosen; the
  choice is saved with the app settings.
  - `ctrl+d` lists the inputs (`[index] name`): arrows move, enter chooses.
  - `TERM_MPC_INPUT` chooses at launch: a device name
    (`TERM_MPC_INPUT='BlackHole 16ch'`), `default` for the system's default
    input, or an index (`:3`). A name that is not listed is reported on the
    status line and nothing is opened.
  - If the chosen device is gone, nothing else is opened in its place, even
    if another device now has its index: Sample Record says `input … is not
    connected` and `ctrl+t` says `no input device named …`. On macOS, when
    the capture helper cannot be built or fails to start, `ffmpeg` takes over
    only if a fresh listing still shows the same name at the same index.
- **K2 Rec Length** is `FREE` (up to 30 s) or `SEQ` (one pass of the current
  sequence). With SEQ, recording waits for the end of the loop if the
  sequence is playing.
- **K3 Threshold** (−96 to 0 dB): recording starts when the input crosses
  it, and the icon in the corner lights while it is above. −96 starts at once.
- **B1 Monitor** is Off, Auto or On.
- **SHIFT+SAMPLE RECORD Recall** puts the last 25 s of the source on the next
  free pad. A device's audio is kept only while it is being listened to:
  with Sample Record or Input Config open, Monitor On, or a take running.
- **SHIFT+pad 11 (`E`) Resample** renders the current sequence offline onto
  the pad you choose.
- **`ctrl+t` tests the input**: it plays a sound and listens on the chosen
  device, then reports the level (`input test OK … heard it` or `SILENT …`).
  Use it to confirm a device before recording.
- **Routing matters for system audio.** If your output goes straight to your
  speakers, *no* loopback device carries any audio, so recording eqMac,
  Background Music or BlackHole gives silence. Route the output through the
  loopback first: in **Audio MIDI Setup**, create a **Multi-Output Device**
  (BlackHole 16ch + your speakers) and select it, or run **eqMac /
  Background Music**. Then pick that device, and `ctrl+t` should hear it.
- macOS asks for microphone permission the first time.
- **On Linux** the inputs are the pulse sources (`pactl list short sources`;
  PipeWire's pulse server works). The system-audio shortcut is the monitor of
  the default output (`<sink>.monitor`), so no loopback driver is needed.

Tip: pick a real audio interface rather than a display or voice mic. Those
are processed and tend to sound dull.

## Projects and the sample browser

There is no limit on projects: each one is a song in its own folder,
`<projects folder>/<name>/project.json`, beside the samples it uses in
`<name>/samples/`. The projects folder is per user (see
[Configuration](#configuration)); the current project's name is always on
screen (above the transport, or in the header of the compact layout).
- **Saving.** The current project auto-saves in the background and on quit
  (`autoSave` turns the background part off). Takes go into its `samples/`
  folder unless `TERM_MPC_RECORD_DIR` names one.
- **Unsaved projects.** A New Project, a demo or a kit stays in
  `.working/` in the projects folder until Save Project names it.
- **Launch.** The last project opened reopens. A first launch with an old
  `state.json` and no projects imports it once as a named project (the file
  is left alone). A launch with neither opens a copy of the demo.

SHIFT+PAD 16 (`$`) opens PROJECT. The hardware's three items come first:
- **Load Project** has Demos, Kits and User. In Kits, the encoder push loads
  the kit with its sequences, and B3 LOAD KIT loads only its pads and samples.
- **Save Project** asks for a name. Type it, or use the encoder, -/+ and
  B1-B3 as on the hardware. `enter` saves and `esc` cancels.
- **New Project** clears the project after B3 confirms.

Then the ones a terminal has room for:
- **Projects** lists the saved projects, most recently changed first, with
  how long ago; `•` marks the current one. A push opens one.
- **Save As** saves a copy under a new name and switches to it. A taken name
  is refused.
- **Rename** and **Duplicate** pick a project from the same list, then ask
  for the name. Renaming the open project keeps it playing (its undo history
  starts over).
- **Delete** picks a project and asks again; only B3 goes ahead. The folder
  moves into `.trash/` in the projects folder, so nothing is erased; move it
  back out to get it back. Deleting the same name again keeps both
  (`Beat`, `Beat (2)`). Delete the open project and its latest changes go into
  the trash with it, and the most recent other project opens.
- **Storage** shows the projects folder, the sample folders, and where takes,
  exports and the config file are. Push on a folder to type a new one; B2
  REMOVE drops a sample folder from the list (the folder itself stays).
  Changes are written to the config file and apply at once. A new projects
  folder works like `term-mpc config move`: every project is copied there and
  checked first, and the old folder is left as it was.

Switching projects saves the current one first and stops the transport.

Names: a project is a folder, so a name keeps letters (any script), digits,
spaces, `-`, `_` and `.`; anything else becomes `-`, leading dots go, and it
is cut at 48 characters. A name needs at least one letter or digit. Names
that differ only in case are the same project: Save Project asks before
replacing it, and Save As, Rename and Duplicate refuse it, as they refuse a
name already used by any file in the projects folder.

One project, one running term-mpc. A project open in another term-mpc (a
`.term-mpc.lock` file in its folder names the process) cannot be opened,
renamed or deleted from a second one, and `term-mpc <name>` says so and
exits. If the second one starts on it anyway (it was the last project), it
opens without saving and the status line says so; Save As keeps a copy. A
lock left by a term-mpc that crashed is taken over.

Saving copies every sample the project uses from outside the shipped
`samples/` and `content/` into its folder. Demos and kits ship read-only in
`content/`.

### Command line

```
term-mpc                           open the last project
term-mpc "My Beat"                 open that project (asks before creating it)
term-mpc new "My Beat"             create a new project and open it (also --new)
term-mpc list                      projects, most recent first, with length (also --list)
term-mpc config                    the settings in effect and where each came from
term-mpc config init               write a commented config file (never replaces one)
term-mpc config set <setting> <value>   change one setting in the config file
term-mpc config unset <setting>    put one setting back to its default
term-mpc config move <folder>      copy every project to <folder>, check it, then use it
term-mpc config move-projects      copy an older checkout's projects/ to the default folder
term-mpc -- list                   open a project whose name is a command word
term-mpc help | version            (also --help, --version)
```

From a checkout: `just run list` or `npm start -- list`. A mistake in
the arguments prints one line and exits with status 2; the interface does
not start. `term-mpc <name>` exits with status 1, opening nothing, when the
project's `project.json` cannot be read or the project is open in another
term-mpc.

`config set` checks the value the way the file is read and refuses a bad one
(`term-mpc config set audio.latencyMs 40`, `term-mpc config set projectsDir
~/beats`, `term-mpc config set sampleDirs ~/Samples ~/Breaks`). It only
changes the setting: projects already in the old folder stay there, and it
says so. To take them along, use `config move`.

`config move <folder>` moves the projects folder safely:
1. It refuses, changing nothing, when the folder is the same one, inside the
   current one (or the other way round), a file, or holds a project with the
   same name; or when a project is open in a running term-mpc.
2. It copies every project, `.working/`, `.trash/` and `settings.json` into
   a staging folder inside the target, and compares every file byte for byte.
   If the target already has a `settings.json`, that one is kept; if it
   already has a `.trash/`, this one goes inside it as a folder.
3. Only then does it move the copies into place and write `projectsDir` to
   the config file.

A failure or an interruption at any point leaves your projects where they
were and in use; a leftover `.term-mpc-copying` folder in the target is a
partial copy and is replaced by the next attempt. The old folder is never
deleted: remove it yourself once you are happy.

```
$ term-mpc list
projects in ~/Library/Application Support/term-mpc/projects
  Old Beat   2026-12-10 15:15  just now    0:41  song, 8 parts
  My Beat    2026-12-10 15:14  just now       -  empty
```

The length is the song's, or the first sequence with notes when the song is
empty.

SAMPLE SELECT (`;`) browses folders:
- The encoder (or `↑`/`↓`) moves. A push opens a folder, or loads the file
  into the selected pad.
- B1 goes back.
- B2 switches between INTERNAL (`samples/`) and USER: this project's samples,
  each of your sample folders (`sampleDirs`, default `~/Music/term-mpc`) and
  the projects folder.
- B3 turns auto-preview on or off.

WAV files are used in place. mp3, aif/aiff, flac and ogg are converted once to
a WAV in the project's samples. SHIFT+SAMPLE SELECT (`:`) saves the selected
sample under a new name.

MIDI CONFIG (SHIFT+PAD 8, `F`) has two resets, each behind B3 YES / B1 NO:
- **Reset Settings** returns the takeover modes, the input device and the
  intro to their defaults.
- **Reset Data** deletes only what the app wrote: the projects, the takes in
  the record folder and the old `state.json`. It never touches `samples/`,
  `content/` or your user sample folder.

| Where | What |
| --- | --- |
| the projects folder (`projectsDir`) | saved projects, `.working/`, `.trash/`, `settings.json` (the last-opened project and app settings) |
| the project's `samples/`, or `recordingsDir` | takes, trims, normalized and resampled audio; exports too unless `exportDir` is set |
| `~/Music/term-mpc` (`sampleDirs`) | your own samples, shown in the USER tree |
| `samples/`, `content/` | shipped one-shots, demos and kits (read-only) |
| `state.json` (`TERM_MPC_STATE`) | the old single-file project. `TERM_MPC_STATE` also names a single project file to use instead of the projects folder (no import, no last-opened pointer), which keeps tests away from your projects |

## Configuration

Every setting is optional. An environment variable wins over the config
file, which wins over the default, setting by setting. `term-mpc config`
prints each setting in effect, the folder it resolved to, and where it came
from (env, file, default). `term-mpc config init` writes a commented
template; `term-mpc config set` and `unset` change one setting.

The file is `$XDG_CONFIG_HOME/term-mpc/config.json`, else
`~/.config/term-mpc/config.json`, on macOS and Linux alike. It is JSON that
may hold `//` and `/* */` comments and trailing commas. A setting that is
missing or `null` takes its default. Paths may start with `~`; a relative
path in the file is taken from the home folder, one in a variable from the
current folder.

Mistakes never stop the app and never cost you the file:
- An unknown key or a bad value gets one line in the status line (and from
  `term-mpc config`) and is ignored; the rest of the file still applies.
- A file that is not valid JSON (say, half-written by an editor) is reported
  the same way and the defaults are used until it is fixed. Nothing in
  term-mpc writes over it: `config set`, `config move` and the Storage page
  refuse until it parses, and `config init` never replaces a file.
- term-mpc writes the file through a temporary file, so it is never left
  half-written, and keeps your comments, your other settings and any keys it
  does not know.

```jsonc
{
  "projectsDir": "~/Music/term-mpc/projects",
  "sampleDirs": ["~/Music/term-mpc", "~/Samples/breaks"],
  "exportDir": "~/Music/term-mpc/exports",
  "audio": { "sink": "auto", "latencyMs": 30, "leadFrames": 1024, "input": "MacBook Pro Microphone" },
  "autoSave": true,
  "autoSaveSeconds": 1
}
```

| Setting | Variable | Default on macOS | Default on Linux | What it is |
| --- | --- | --- | --- | --- |
| `projectsDir` | `TERM_MPC_PROJECTS_DIR` | `~/Library/Application Support/term-mpc/projects` | `$XDG_DATA_HOME/term-mpc-data/projects` (`~/.local/share/term-mpc-data/projects`) | where projects are kept |
| `sampleDirs` | `TERM_MPC_SAMPLES_DIR` (several: `:`-separated) | `~/Music/term-mpc` | `~/Music/term-mpc` | your sample folders, each a root of SAMPLE SELECT's USER tree |
| `exportDir` | `TERM_MPC_EXPORT_DIR` | where the takes go | where the takes go | song and sequence exports (mixdowns) |
| `recordingsDir` | `TERM_MPC_RECORD_DIR` | `~/Library/Application Support/term-mpc/recordings` | `$XDG_DATA_HOME/term-mpc-data/recordings` | takes when no project folder is in use (`TERM_MPC_STATE`). A project's takes go in its `samples/`; the variable redirects those too |
| `cacheDir` | `TERM_MPC_CACHE_DIR` | `~/Library/Caches/term-mpc` | `$XDG_CACHE_HOME/term-mpc` (`~/.cache/term-mpc`) | the compiled audio helper; safe to delete |
| `audio.sink` | `TERM_MPC_SINK` (`audio.sink`) | `auto` | `auto` | the output (see [Audio](#audio)) |
| `audio.latencyMs` | `TERM_MPC_SINK_LATENCY_MS` | `30` | `30` | the buffer the Linux players are asked for |
| `audio.leadFrames` | `TERM_MPC_LEAD_FRAMES` | `1024` | `1024` | frames queued ahead of the device |
| `audio.input` | `TERM_MPC_INPUT` | none | none | input device index (`3` or `":3"`), name, or `default`; it wins over the one last chosen in SAMPLE RECORD |
| `autoSave` | `TERM_MPC_AUTOSAVE` (`on`/`off`) | `true` | `true` | background saving (quit and project switches always save) |
| `autoSaveSeconds` | `TERM_MPC_AUTOSAVE_SEC` | `1` | `1` | how often the project is checked for changes |

### Storage layout

```
~/.config/term-mpc/config.json            settings (XDG_CONFIG_HOME)
<projectsDir>/                            default: the data folder's projects/
  settings.json                           the last-opened project, app settings
  <name>/project.json                     one project (song) per folder
  <name>/samples/                         the samples it uses, its takes
  <name>/.term-mpc.lock                   while a term-mpc has it open
  .working/                               unsaved work (New Project, a demo, a kit)
  .trash/<name>/                          deleted projects; move one back to restore it
<sampleDirs>                              your own samples (read, never written)
<recordingsDir>                           takes when TERM_MPC_STATE is in use
<cacheDir>                                the compiled audio helper
```

The data folder is `~/Library/Application Support/term-mpc` on macOS and
`$XDG_DATA_HOME/term-mpc-data` (`~/.local/share/term-mpc-data`) on Linux.

**Upgrading: where your projects are.** An installed term-mpc always kept
projects in the data folder's `projects/`, which is still the default, so
nothing changes. A checkout used to keep them in `projects/` inside the app
folder:
- If that folder holds projects, nothing sets `projectsDir`, and the default
  folder has none, the app keeps using it and says so in the status line and
  in `term-mpc config`.
- If the default folder has projects too, the default folder is used, and the
  status line, `term-mpc list` and `term-mpc config` name the app folder and
  what to do, until every project in it is also in the folder in use.
- `term-mpc config move-projects` copies the app folder's projects (with
  `.working/` and `settings.json` when the default folder has none) to the
  default folder, checked the same way as `config move`, and leaves the
  originals. It refuses, copying nothing, if a project name is already taken
  there.

Nothing is moved or deleted automatically.

**Tests and demos never see your settings.** `just test` points every folder
and `XDG_CONFIG_HOME` at a scratch folder (`TERM_MPC_TEST_DIR`, default
`/tmp/term-mpc-test`). A headless run (`TERM_MPC_SMOKE=1`) goes further: any
folder setting outside a temp folder is replaced with a fresh temp folder,
no config file outside one is read, and the null sink is used unless one is
named. The demo launchers pin every folder under their `/tmp` folder and
refuse to start otherwise.

## Audio

A resident engine renders everything at 44.1 kHz in a worker thread:
- every voice, with its envelopes, filter and time-stretch
- the sequencer, the metronome and Note Repeat
- Pad FX, Flex Beat, Knob FX and the compressor.

The engine also does the sample recording and offline rendering. The main
thread only posts hits and edits to it.

Output goes to the first sink that works. On macOS:

1. the **native CoreAudio helper** (`native/sink.c`, compiled with `cc` on
   first use)
2. **`ffmpeg`'s audiotoolbox output**
3. a **null** sink that discards audio.

On Linux (not yet verified by listening):

1. **`pw-cat`** (PipeWire), raw s16le 44.1 kHz stereo from stdin with a 30 ms
   latency request
2. **`pacat`**, then **`paplay`**, raw with `--latency-msec=30`
3. **`ffmpeg`'s pulse output**, then its **alsa output** (`default`)
4. **`aplay`**, raw
5. a **null** sink.

A helper named by `TERM_MPC_SINK_BIN` is still tried first on Linux. The Linux
sinks report no consumed-frame count, so the engine paces them by the clock,
as it does the ffmpeg sink on macOS.

If the engine cannot start at all, or no real sink opens, hits fall back to
one player process per hit: `afplay` on macOS; on Linux an `afplay`-compatible
command on `PATH` if there is one, else `pw-cat`, `paplay` or `aplay` (level
only; `aplay` not even that). That fallback plays plain one-shots without
effects or live tone controls. With no player at all the status line names
what to install. The help page (`?`) names the sink in use and
says when it is on the fallback.

Every child process is tracked in `src/proc.ts` so none can outlive the app:
at most 64 at a time, wedged ones are killed, and quit, a crash or any
termination signal kills the rest. SIGKILL runs nothing in the app, so the
helpers watch for it themselves: both exit when their stdin closes. `npm run
test:pty` checks that SIGTERM, `ctrl+c` and SIGKILL leave no sink behind, and
`just test input` checks the same for the capture helper. A fallback `afplay`
voice (used only when no sink starts) is not killed by SIGKILL; it plays to
the end of its sample and exits.

| Variable | Default | Effect |
| --- | --- | --- |
| `TERM_MPC_SINK` (`audio.sink`) | `auto` | `native`, `ffmpeg` or `null` to force a sink (on Linux also `pw-cat`, `pacat`, `paplay`, `ffmpeg-pulse`, `ffmpeg-alsa`, `aplay`; there `ffmpeg` means pulse then alsa); `file:<path>` writes the stream to a file (s16le, 44.1 kHz stereo, paced by the clock) with its start time in `<path>.json` |
| `TERM_MPC_SINK_BIN` | | an already-built helper to use instead of compiling one |
| `TERM_MPC_CACHE_DIR` (`cacheDir`) | `~/Library/Caches/term-mpc`; Linux `$XDG_CACHE_HOME/term-mpc` or `~/.cache/term-mpc` | where the compiled helper is kept |
| `TERM_MPC_SINK_LATENCY_MS` | `30` | the buffer the Linux players are asked for |
| `TERM_MPC_PACTL` | on `PATH` | the `pactl` that lists Linux input sources |
| `TERM_MPC_PLATFORM` | | `darwin` or `linux` to take that side's audio choices (for tests) |
| `TERM_MPC_LEAD_FRAMES` | `1024` | frames queued ahead of the device (latency vs dropouts) |
| `TERM_MPC_ENGINE` | worker | `inline` runs the engine on the main thread |
| `TERM_MPC_FFMPEG` / `TERM_MPC_AFPLAY` | on `PATH` | the tools to run |
| `TERM_MPC_INPUT` | | choose the input at launch: a device name, `default`, or an index (`:3`; on Linux a `pactl` source index) |
| `TERM_MPC_CAPTURE` / `TERM_MPC_CAPTURE_BIN` | | `ffmpeg` captures through ffmpeg instead of the macOS helper; `_BIN` names an already-built helper |
| `TERM_MPC_CAPTURE_MAX_SEC` | | stops an input stream after this many seconds (for tests) |
| `TERM_MPC_SINK_FILE_MAX_SEC` | `3600` | a `file:` sink stops writing after this much audio (the clock keeps running) |
| `TERM_MPC_MAX_REC_SEC` | `30` | the Free recording cap |
| `TERM_MPC_MAX_PROCS`, `TERM_MPC_STUCK_MS` | `64`, `3000` | child-process cap and the wedge watchdog (ms past a child's expected end) |

## Differences from the hardware

`PARITY.md` lists every one. The main ones:

- **Keys have no velocity or aftertouch.** A key hit is velocity 100 (127 with
  FULL LEVEL). Use the mouse for velocity (click height) and pressure (drag).
- **Holds need key-release reports.** Held buttons, Note On pads and
  hold-to-engage work as on the hardware only in terminals that report key
  release (kitty). Elsewhere a modifier is a one-shot toggle or a short held
  window, and the mouse can hold anything.
- **Knobs and the fader are relative on keys.** Takeover and its arrows apply
  to mouse drags. The fader LED shows the value's brightness, not the takeover.
- **COPY completes differently.** It finishes with a second ERASE or an
  encoder push instead of on releasing SHIFT+COPY.
- **The BPM window toggles.** B1 opens it and a second B1 closes it.
- **Inputs, MIDI and storage.** Inputs are the computer's devices plus Resample.
  There is no REC GAIN, no MIDI or CV, no microSD, and no battery.
- **MIDI CONFIG** holds only the takeover settings and the two resets.
- **More project tools.** PROJECT adds a project list, Save As, Rename,
  Duplicate, Delete (to a trash folder) and Storage after the hardware's
  three items. Each project still holds one song list.
- **Flex Beat's 15 effects are our own choice.** The guide does not name them.
- **Not built yet:** buttons that do nothing in the current mode are not drawn dark.

## Needs a listening check

The automated checks run with the null sink, synthetic input and a headless
terminal, so these are unverified until someone listens. Exact steps are in
`PARITY.md` under "Needs a listening check":

1. Latency of the CoreAudio sink (try `TERM_MPC_LEAD_FRAMES` 512 and 2048).
2. Effect tone: Pad FX, Knob FX, the compressor.
3. Time-stretch quality at 50 %, 200 % and Seq warp.
4. Live input capture from a real microphone or interface, with threshold and
   Recall. `just test input` covers the capture path through BlackHole only.
5. Key release in kitty against Terminal.app or iTerm2: MUTE hold, Note On
   pads, and SHIFT as `tab` then a key.
6. Linux, none of it heard yet. Run `just doctor`, then `npm start`:
   - The help page (`?`) names the sink: expect `pw-cat sink`. Pads sound,
     and a held Note On pad stops on release.
   - Latency and drift: play a pattern for ten minutes; the pads should not
     drift late or start crackling. Try `TERM_MPC_SINK_LATENCY_MS` 20 and 60.
   - Force each sink in turn with `TERM_MPC_SINK=pacat`, `paplay`,
     `ffmpeg-pulse`, `ffmpeg-alsa`, `aplay` and listen to each.
   - Input: SHIFT+SAMPLE lists the `pactl` sources; record from the
     microphone, and from SYSTEM AUDIO (the default output's monitor) while
     something plays; `ctrl+t` should hear both.
   - Quit with `ctrl+c` and check no `pw-cat`, `pacat` or `ffmpeg` is left
     (`pgrep -a pw-cat`).

## Source

| Path | Purpose |
| --- | --- |
| `src/app.ts` | Startup: the engine, the project, the TUI loop, shutdown |
| `src/ui/` | The interface: binding table, controls and modifiers, screens, chassis and compact console, the headless smoke |
| `src/engine/` | The audio engine: voices, sequencer, recorder, effects, offline render, sinks, worker host |
| `src/link.ts` | Keeps the engine in step with the project and brings recorded events back |
| `src/model.ts`, `src/seqedit.ts`, `src/chop.ts`, `src/sampleedit.ts` | The project model and its pure edits |
| `src/projects.ts` | Project folders, import, auto-save, Reset Data |
| `src/sampler.ts`, `src/audiofile.ts`, `src/wav.ts` | Input capture, file decoding, WAV reading and writing |
| `src/platform.ts` | What differs on macOS and Linux: cache folder, sink order, fallback player, capture input |
| `src/audio.ts`, `src/proc.ts` | The per-hit player fallback and child-process tracking |
| `native/sink.c` | The CoreAudio output helper |
| `samples/`, `content/` | Synthesized one-shots; read-only demo project and kits |
| `scripts/lifecycle-pty.py` | The pty lifecycle test |
| `demos/` | The demo tapes and their launchers (`bin/`), the recording and checking scripts, and the videos and GIFs |
| `docs/first-song.md` | The first-song tutorial and recipes for a loop, a chop, sampling and resampling |
| `docs/lessons/` | The lessons, written from the same steps the app shows (`npm run docs:lessons` rewrites them; a test fails when they differ) |

## Reference Documents

- `PARITY.md`: the device against the user guide, row by row.
- `SPIKE-RESULTS.md`: the original afplay spike and why it was replaced.
- Akai *MPC Sample User Guide* (v1.3.0) drove this interface.
