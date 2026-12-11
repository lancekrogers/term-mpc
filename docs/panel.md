# The panel and its screens

What you see: the MPC Sample's panel drawn in the terminal, the display in
the middle, and the screens each button opens.

## Two sizes

- **88×36 or bigger:** the whole panel in the hardware's arrangement. It has
  a natural size of 122×46; a bigger terminal shows it at that size, centred.
- **Smaller:** a compact console with the same display, a pad grid and the
  same keys, without the panel.

## The layout

- **Top:** the B1-B3 buttons over the display. Under them the MAIN VOLUME
  knob, the current bank as a large letter with a green LED (lit while the
  audio output runs), the display, the five-LED L/R meters (IN while
  sampling) and the speaker grille.
- **Left column:** MODE (SAMPLE, SEQ, PAD FX, KNOB FX), SHIFT and PAD BANK,
  the fader with its LED, then ERASE and NOTE REPEAT.
- **Middle:** the K1-K3 knobs over the 4×4 pads, each pad's number and SHIFT
  function printed under it.
- **Right column:** PAD PLAY (CHOP, MUTE, LOOP, 16 LEVELS), SAMPLE SELECT and
  TAP TEMPO, the encoder with − and + under it, SAMPLE REC and SEQ REC, then
  STOP and PLAY.

What a terminal needs and the panel lacks: the transport (playhead, sequence,
tempo) sits under MAIN VOLUME, and each control shows its key.

**Colours.** Buttons are filled caps in the hardware's colours: SAMPLE and
SEQ dark grey, the FX pair orange, PAD PLAY blue, a red bar on the record
pair, white on STOP, green on PLAY. Pads are outlined blue in Sample Mode and
green in Sequence Mode (a sequence with notes); the selected pad is outlined
yellow; MUTE lights them red and yellow. Text and background follow your
terminal's palette. Small tags on a pad mark Mute (M), Loop (L), Reverse (R)
and Note On (H).

## Live, normal, dark

A control is bright while it is in effect, normal when pressing it does
something on this screen, and dark when it does nothing here (CHOP, LOOP and
16 LEVELS in Sequence Mode, for example). Pressing a dark control only says
so. One table (`src/ui/live.ts`) decides this, so the lights, the bottom line
and explain mode always agree.

**Explain mode** (`\`, or `ctrl+/` where the terminal sends it): press any
control and the display says what it does on this screen, its SHIFT function
and its key, instead of doing it. Sampler words (chop, resample, 16 levels,
note repeat, quantize, swing, pad bank, sequence vs song, Pad FX vs Knob FX,
takeover) get a one-line definition. `\` again or `esc` leaves.

While SHIFT is on, a ⇧ SHIFT tag shows on the display, the red names light
up and the pad names dim. A lesson (`ctrl+g`) takes the meters' and speaker's
place while it is open.

## The display

A row of B1-B3 tabs runs across the top, the one in effect highlighted.

- **Sample Mode:** the pad and sample (`A01  kick`), the Note On, Reverse,
  Loop and 16 Levels icons, the stereo waveform with its start, end and loop
  markers, and the three knob parameters along the bottom.
- **Sequence Mode:** the tempo, SEQ/GBL and Rec Quant tabs, `Seq A01`, the
  time signature, metronome and count-in icons, the playhead as
  `001 . 01 . 000` (bar, beat, tick), a lane per pad with notes, and the
  length, Q and RT Swing. The current sequence's pad flashes while stopped.
  B1 opens the BPM window.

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
| FLEX BEAT | `shift+f3` | 15 time effects on the playing sequence, pad 1 Empty (the guide does not name its effects; these are our own choice) |
| KNOB FX / FX SELECT | `f4` `ctrl+k` / `shift+f4` | the guide's 26 effects (28 entries: three reverb sizes) on K1-K3; pick the effect and the pads it affects |
| COMPRESSOR | `A` | Attack, Release, Amount, In Boost, Color, Bypass |
| FADER | `Q` | pick what the fader controls, or turn it off |
| RESAMPLE | `E` | render the current sequence onto a pad |
| MIDI CONFIG | `F` | takeover modes, Reset Settings, Reset Data |
| PROJECT | `$` | Load (Demos, Kits, User), Save, New Project; then Projects, Save As, Rename, Duplicate, Delete, Storage |

## Sequences and songs, in brief

The [first song](first-song.md) and the [lessons](lessons/README.md) walk
through this; here are the keys.

1. **Pick a sequence.** `f2` (SEQ): the pads pick sequences, and PAD BANK
   reaches all 128. While playing, a picked sequence is queued and its pad
   blinks until it starts. Hold `f2` and press `f1` for Sample/Seq mode: the
   pads play samples while the Sequence display stays.
2. **Record.** `f10` arms recording. `space` plays and records. `f10` again
   keeps playing; `.` stops. B1 opens the BPM window (`enter` switches
   whole/decimal, B1 closes it), B2 switches SEQ/GBL tempo, B3 turns Rec
   Quantize on or off.
3. **Edit steps.** SHIFT+SEQ (`tab` `f2`) is Step Edit: `←`/`→` step at Q,
   `-`/`=` or a pad picks an event, the fader (`o`/`l`) nudges it, K3 sets
   its velocity.
4. **Fix the timing.** SHIFT+pad 14 (`@`) is Time Correct: pick pads (or B2
   for all), then K1 Q, K2 Shift, K3 Swing, and B3 Do It.
5. **Build a song.** SHIFT+pad 12 (`R`) opens SONG. Pads pick a sequence and
   B3 inserts it. `p` plays from the top, `P` from the highlight. B1 exports:
   B2 makes an audio mixdown (type a name, `enter` or B3 to render) and B3
   makes one long sequence in the next free slot.
