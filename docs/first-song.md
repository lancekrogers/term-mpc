# Your first song

term-mpc follows the MPC Sample's own workflow: put sounds on the pads, record
a sequence, record another, chain them in Song, export the song as audio, and
save the project. This page walks that path from an empty project. Press
`ctrl+g` in the app to see the same steps beside the pads. The guide ticks each
step off as the project changes, and it never takes a key from the device.

![A first song from an empty project, following the in-app guide](../demos/first-song.gif)

Keys you will use:
- The pads are `z x c v` (pads 1-4), `a s d f`, `q w e r` and `1 2 3 4`.
- `$` is SHIFT+PAD 16 (PROJECT) and `R` is SHIFT+PAD 12 (SONG). A capital
  letter is SHIFT and that pad, or tap `tab` and then the pad.
- `7 8 9` are B1-B3, the buttons over the screen.
- `enter` pushes the encoder, and `←`/`→` turn it.
- `ctrl+w` is SEQ, `ctrl+a` is SAMPLE and `ctrl+r` is SEQ REC. `f2`, `f1` and
  `f10` do the same where your function keys work.
- `space` plays and stops. `.` is STOP.

## Start empty

`$` opens PROJECT. Turn to **New Project** with `→ →`, push with `enter`, then
press `9` (B3) to clear the project. Only B3 clears it. A second `enter` does
nothing. An empty project opens the guide by itself.

## 1. Put sounds on the pads

`$` PROJECT, `enter` on **Load Project**, `→` to **Kits**, `enter`, then `9`
(B3 **LOAD KIT**). That puts the kit's sixteen sounds on bank A and leaves your
sequences alone. (`enter` on a kit instead loads it with its own sequences.)
Tap `z x c v` to hear them.

For one sound at a time, select a pad, press `;` (SAMPLE SELECT), move with
`↑`/`↓` and press `enter` to load the highlighted file onto that pad. Tapping an
empty pad tells you it is empty.

## 2. Record a beat into SEQ 1

`ctrl+w` opens SEQ. Its pads now pick sequences, and the screen shows the
sequence's notes as lanes. Then:
1. `ctrl+r` arms recording, and the pads play sounds again.
2. `space` starts playing and recording.
3. Tap a beat. The lanes fill as you play, and the sequence loops, so the next
   pass adds to it.
4. `.` stops.

The status line says how many notes went in, for example `■ stop · 16 notes
recorded into SEQ 1 (16 in it)`.

`9` (B3, REC QNT) turns record quantize on, so your hits snap to the grid.
SHIFT+PAD 14 (`@`, TIME CORRECT) fixes timing afterwards. `ctrl+z` undoes a
take.

## 3. Record a second sequence

Still in SEQ, `x` (pad 2) picks SEQ 2. Then `ctrl+r`, `space`, a different
pattern, and `.`, as before.

## 4. Chain them in Song

`R` opens SONG. A pad picks a sequence and `9` (B3) inserts it after the
highlighted entry. So `z 9` adds SEQ 1 and `x 9` adds SEQ 2, and the status
says how long the song is now (`song: 2 parts, 4 bars`). `p` plays the song
from the top, `P` plays from the highlighted entry, and `.` stops. `8` (B2)
removes the highlighted entry.

The pads pick sequences in the current bank, so in bank B `z` picks SEQ 17.

## 5. Export a mixdown

In SONG, press `7` (B1 EXPORT), then `8` (B2 AUDIO). Type a name and press
`enter`. The song renders offline, and the status line names the WAV it wrote.
`9` (B3) instead of `8` joins the song into one long sequence in the next free
slot.

## 6. Save the project

`$` PROJECT, `→` to **Save Project**, `enter`, type a name, `enter`. The project
and copies of the samples it uses go into its own folder. It also auto-saves
as you work, and the next launch reopens it.

## Recipes

### A loop

A loop is a sequence rendered to a pad. With the beat you want in the
current sequence:
1. Press `E` (SHIFT+PAD 11, RESAMPLE).
2. Tap the pad that should hold it. Use an empty one, for instance in bank B:
   tap `b`, then `x` within half a second to jump to bank B, then `z`.
3. The sequence renders offline onto that pad, and the pad is selected.
4. `g` (LOOP) makes the pad repeat while it plays. Tap the pad to start it and
   tap it again to stop it.

### A chopped sample

1. Select the pad, for instance the loop above. `ctrl+a` opens SAMPLE, and
   tapping the pad selects it.
2. `5` opens CHOP.
3. Turn K3 with `i`/`k` to pick the chop type: Threshold, Regions 4/8/16 or
   Manual. The pads now play the slices.
4. Act on the selected slice:
   - `&` (SHIFT+B1, EXTRACT) copies it to the next free pad as a sample of its
     own.
   - `8` (B2) splits it.
   - `9` (B3) merges it with the next one.
5. `5` again goes back to trimming.

### Sampling from an input

1. `ctrl+e` (or `f9`) opens SAMPLE RECORD.
2. Turn K1 (`y`/`h`) to choose the source: a Mac input device, system audio or
   Resample. `ctrl+d` opens the device picker, and `ctrl+t` plays a test sound
   to check that the input hears it.
3. K3 (`i`/`k`) sets the threshold. Recording starts when the input crosses
   it, and −96 dB starts at once.
4. Tap a pad to start recording into it, and tap it again to stop. The take is
   saved on that pad as a 24-bit WAV. Tapping other pads while recording
   drops chop points.

macOS asks for microphone permission the first time. To record system audio,
see "Sampling" in the README.

### Resampling

There are two ways to resample:
- **Offline.** `E` (SHIFT+PAD 11) and a pad render the current sequence onto
  that pad, as in the loop recipe.
- **Live.** In SAMPLE RECORD, set K1 to **Resample**, then tap a pad to record
  whatever the device is playing, including pads you tap and effects you sweep.
  Tap the pad again to stop.

## Proof

`npm run demo:song` (or `just demo song`) records `demos/song.tape`. The tape
starts the real app on an empty project, follows only what the guide shows,
and checks four things:
- the guide showed every step and ticked it
- the saved project holds both sequences and the song
- the exported WAV has sound and the song's length
- a relaunch reopens the project.

`demos/song-skip.tape` skips step 3, and the same checks must fail on it.
