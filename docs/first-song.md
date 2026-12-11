# Your first song

This page explains how term-mpc thinks first, then walks a first song from an
empty project. In the app it is lesson 1 of the [lessons](lessons/README.md):
an empty project opens it beside the pads, and `ctrl+g` opens the lesson menu.
The guide shows which mode each step happens in and ticks the step off when
the project changes. It takes no key from the device: only `ctrl+g` (the
menu), `ctrl+n` (skip a step) and `ctrl+b` (back a step), which nothing else
uses.

![A first song from an empty project, following the in-app guide](../demos/first-song.gif)

## Two modes to learn first

Like the MPC Sample, term-mpc has two modes, and almost everything happens in
one of them.

**SAMPLE mode (`ctrl+a`) is your sound palette.**
- Each of the 16 pads (times 8 banks) holds one sound.
- You load sounds onto pads, or record them: from a microphone, from system
  audio, or from the device itself (resampling).
- Then you shape each sound: trim its start and end, tune it, filter it, chop
  it into slices, spread it across 16 Levels, or mute it.
- Tapping a pad plays it and selects it for editing.

**SEQ mode (`ctrl+w`) arranges that palette into patterns.**
- Here each pad is a *sequence*: a loop of a set number of bars.
- You pick a sequence with its pad, set the tempo, the length in bars, Rec
  Quantize and swing, then record by tapping the sound pads while it loops.
- A song usually spreads its parts across sequences: the hook on sequence 1,
  the verse on 2, a hook variation on 3, a verse variation on 4.

**SONG (`R`, SHIFT+PAD 12) chains sequences in order.** It plays them back as
one song and exports that song as audio.

So the order of work is: sounds onto pads (SAMPLE), patterns from them (SEQ),
patterns into a song (SONG).

## Keys you will use

- The pads are `z x c v` (pads 1-4, the bottom row), `a s d f`, `q w e r` and
  `1 2 3 4`.
- A capital letter is SHIFT plus that pad, so `$` is SHIFT+PAD 16 (PROJECT),
  `R` is SHIFT+PAD 12 (SONG) and `E` is SHIFT+PAD 11 (RESAMPLE). You can also
  tap `tab` and then the pad. The red label under each pad names its SHIFT
  function.
- `7 8 9` are B1-B3, the buttons over the screen. `y/h`, `u/j` and `i/k` turn
  K1-K3, the knobs under it.
- `enter` pushes the encoder, and `←`/`→` turn it.
- `ctrl+a` is SAMPLE, `ctrl+w` is SEQ, `ctrl+e` is SAMPLE REC and `ctrl+r` is
  SEQ REC. `f1`, `f2`, `f9` and `f10` do the same where your function keys
  work.
- `space` plays and stops, and `.` is STOP.

## Start empty

`$` opens PROJECT. Turn to **New Project** with `→ →`, push with `enter`, then
press `9` (B3) to clear the project. Only B3 clears it; a second `enter` does
nothing. An empty project opens the guide by itself.

## 1. Put sounds on the pads (SAMPLE)

`$` PROJECT, `enter` on **Load Project**, `→` to **Kits**, `enter`, then `9`
(B3 **LOAD KIT**). That puts the kit's sixteen sounds on bank A and leaves your
sequences alone. (`enter` on a kit instead loads it together with its own
sequences.) Tap `z x c v` to hear them.

For one sound at a time, select a pad, press `;` (SAMPLE SELECT), move with
`↑`/`↓` and press `enter` to load the highlighted file onto that pad. Tapping an
empty pad tells you it is empty.

## 2. Record a beat into SEQ 1 (SEQ)

`ctrl+w` opens SEQ. Its pads now pick sequences, and the screen shows the
current sequence's notes as lanes. Then:
1. `ctrl+r` arms recording, and the pads play sounds again.
2. `space` starts playing and recording.
3. Tap a beat. The lanes fill as you play. The sequence loops, so the next pass
   adds to it.
4. `.` stops.

The status line says how many notes went in, for example `■ stop · 16 notes
recorded into SEQ 1 (16 in it) · re-arm SEQ REC`. STOP disarms recording, so
press `ctrl+r` again before the next take. While armed but not playing, the
status reads `armed, not recording yet`; with COUNT-IN on, hits during the
count-in bar are not recorded.

`9` (B3, REC QNT) turns Rec Quantize on, so your hits snap to the grid. K1
(`y`/`h`) sets the length in bars, B1 opens the tempo, and K3 sets the swing.
SHIFT+PAD 14 (`@`, TIME CORRECT) fixes timing afterwards, and `ctrl+z` undoes a
take.

## 3. Record a sample onto a pad (SAMPLE RECORD)

This is how your own sounds get onto pads.
1. `ctrl+e` (or `f9`) opens SAMPLE RECORD.
2. Turn K1 (`y`/`h`) to choose the **source**:
   - a microphone or another Mac input
   - system audio, which is whatever the computer is playing
   - **Resample**, which is term-mpc's own output.

   `ctrl+d` opens the device picker. `ctrl+t` plays a test sound and reports
   whether the input heard it.
3. K3 (`i`/`k`) sets the threshold. Recording starts when the input gets louder
   than it, and −96 dB starts at once. B1 sets monitoring.
4. **Tap a pad to start recording into it, and tap the same pad again to
   stop.** The take is saved as a 24-bit WAV on that pad. Tapping other pads
   while recording drops chop points.
5. `ctrl+a` goes back to SAMPLE mode. Tap the pad to hear the take, then trim
   it with K1/K2 (start and end).

macOS asks for microphone permission the first time. System audio needs the
output routed through a loopback device; see [Sampling](sampling.md#recording-system-audio-on-macos).

**No microphone? Resample.** `E` (SHIFT+PAD 11), then a pad, renders the
current sequence offline onto that pad and selects it. The guide names a free
pad, or pad 16 when the bank is full. The recorded demo uses this, because it
may not open an input device.

## 4. Record a second sequence (SEQ)

`ctrl+w`, then `x` (pad 2) picks SEQ 2. Record as before, with `ctrl+r`,
`space`, your pads (the new sample too) and `.`. Make it the verse to SEQ 1's
hook.

## 5. Chain them in Song (SONG)

`R` opens SONG. A pad picks a sequence and `9` (B3) inserts it after the
highlighted entry, so `z 9` adds SEQ 1 and `x 9` adds SEQ 2. The status line
says how long the song is now (`song: 2 parts, 4 bars`).
- `p` plays the song from the top, `P` from the highlighted entry, and `.`
  stops.
- `8` (B2) removes the highlighted entry.
- The pads pick sequences in the current bank, so in bank B `z` picks SEQ 17.

## 6. Export a mixdown (SONG)

In SONG, press `7` (B1 EXPORT), then `8` (B2 AUDIO). Type a name and press
`enter`. The song renders offline, and the status line names the WAV it wrote.
Pressing `9` (B3) instead of `8` joins the song into one long sequence.

## 7. Save the project (PROJECT)

`$` PROJECT, `→` to **Save Project**, `enter`, type a name, `enter`. The project
and copies of the samples it uses go into its own folder in the projects folder
(`term-mpc config` shows where). It also auto-saves as you work, and the next
launch reopens it. Its name stays on screen above the transport.

Each project is one song, and you can keep as many as you like. Further down
the same menu, **Projects** lists them (most recent first), and **Save As**,
**Rename**, **Duplicate** and **Delete** manage them. From the shell,
`term-mpc list` lists them and `term-mpc "First Song"` opens this one.

## Recipes

### A loop

A loop is a sequence rendered to a pad. With the beat you want in the
current sequence:
1. Press `E` (SHIFT+PAD 11, RESAMPLE).
2. Tap the pad that should hold it. To use an empty one in bank B, tap `b`,
   then `x` within half a second to jump to bank B. Wait a moment, then tap
   `z`. A pad tapped within half a second of `b` picks a bank instead.
3. `g` (LOOP) makes the pad repeat while it plays. Tap the pad to start it and
   tap it again to stop it.

### A chopped sample

1. In SAMPLE mode (`ctrl+a`), tap the pad to select it.
2. `5` opens CHOP. K3 (`i`/`k`) picks the chop type: Threshold, Regions 4/8/16
   or Manual. The pads now play the slices.
3. Act on the selected slice:
   - `&` (SHIFT+B1, EXTRACT) copies it to the next free pad.
   - `8` (B2) splits it.
   - `9` (B3) merges it with the next one.
4. `5` again goes back to trimming.

### Resampling live

In SAMPLE RECORD, set K1 to **Resample**. Tap a pad to record everything the
device plays: pads you tap, a sequence, effects you sweep. Tap the pad again to
stop.

## Proof

`npm run demo:song` (or `just demo song`) records `demos/song.tape`. The tape
starts the real app on an empty project and follows only what the guide shows.
For the sample step it uses Resample, because the demo may not open an input
device. Then it checks that:
- the guide showed every step and ticked it
- the saved project holds both sequences, the resampled pad and the song
- the exported WAV has sound and the song's length
- a relaunch reopens the project.

`demos/song-skip.tape` skips a step, and the same checks must fail on it. The
microphone and system-audio paths in step 3 are not in the recorded run.
