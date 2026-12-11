# Parity with the MPC Sample

How term-mpc measures up to the MPC Sample User Guide v1.3.0. Each behaviour in the acceptance checklist has one row: the guide page, where it stands, and what proves it. A checklist line that bundles several behaviours is split into one row per behaviour.

**Status values**
- **done**: behaves as the guide describes.
- **approximated**: works, but differs from the guide in the way described.
- **not possible in a terminal**: needs hardware a terminal app cannot have.
- **missing**: not built.

**Proved by** names the test file and test, or the flag in the headless smoke run (`TERM_MPC_SMOKE=1`). The smoke prints every flag and exits 1 if any is false. A row marked *unverified* says why nothing checks it.

**Where the evidence runs**
- Tests run with `npm test`.
- The smoke runs at 100x40 and 123x36, where it draws the hardware chassis (at most 122x46, centred in a bigger terminal), and at 80x24, where it draws the compact console.
- `src/ui/worker-ui.test.ts` drives the interface through the worker engine host, which the app uses, with the null sink.

Every row was checked against the guide text and the code. The cited test names and smoke flags were matched by script against the test files and the smoke output.

## Count

| Status | Acceptance rows | Features chapter rows |
| --- | --- | --- |
| done | 200 | 24 |
| approximated | 33 | 8 |
| not possible in a terminal | 0 | 6 |
| missing | 0 | 0 |
| **total** | **233** | **38** |

A Features row is counted by its first status. A row such as ERASE (done) with COPY (approximated) also appears among the acceptance rows, where each part has its own status.

7 acceptance rows also carry an *unverified* note: P23, P28, P29, P33, P47, S25, S36. No Features item is missing.

## Features chapter, control by control (guide pp.15-23)

Every numbered control and every SHIFT function printed on the panel, with the rows that cover it. Keys come from the binding table in `src/ui/bindings.ts`. `src/ui/bindings.test.ts` checks that every row dispatches, that every key reaches its control, and that every screen it opens exists.

| # | Control | Primary function | SHIFT function | Status |
| --- | --- | --- | --- | --- |
| 1 | POWER | power on/off | — | **not possible in a terminal**: ctrl+q / ctrl+c quits |
| 2 | USB-C | power, audio/MIDI, files | — | **not possible in a terminal** |
| 3 | REC GAIN | analogue input level of the rear inputs | — | **not possible in a terminal**: there is no analogue stage; set the input level in macOS Sound settings |
| 4 | AUDIO IN | line/mic input | — | **approximated**: the Mac's input devices (R1) |
| 5 | AUDIO OUT | output | — | **approximated**: the Mac's default output |
| 6-9 | MIDI IN/OUT, SYNC OUT, PHONES, microSD | — | — | **not possible in a terminal** |
| 10 | Display | menus and parameters | — | **done**: drawn LCD in the chassis, the whole console in compact |
| 11-12 | Battery, Charging icons | — | — | **not possible in a terminal** |
| 13 | MAIN VOLUME | output level | — | **done**: `]`/`[`, drag, wheel; smoke `extras` (a click on the slider, chassis layout) |
| 14 | Meters | output level; input level while recording | — | **approximated**: R6; smoke `meters` |
| 15-16 | Speaker, Microphone | — | — | **not possible in a terminal**: the Mac's speaker and microphone are used as its output and inputs |
| 17 | SHIFT | hold for secondary functions | — | **approximated**: tab arms it for the next control, shifted keys (`Z`, `!`, `Y` …) do it in one key, and it is held where releases are reported. The K/B labels switch to their SHIFT parameters while it is armed. |
| 18 | ENCODER | navigate, adjust, push | — | **done**: ←/→, ⏎, wheel; `bindings.test.ts` "the encoder, its push and -/+ work on every screen" |
| 19 | -/+ | decrease/increase, list down/up | UNDO / REDO | **done**: S62, S63 |
| 20 | B1-B3 | page and function buttons | per screen | **done**: every screen's buttons are in its row below |
| 21 | K1-K3 | parameters; arrows toward the value | per screen | **approximated**: P64, P65 |
| 22 | FADER | pad volume by default; Step Edit timing | (PAD 9 picks the target) | **approximated**: P61-P63, S56; its LED shows the value, not the takeover (P65) |
| 23 | ERASE | erase sample / events / sequence / automation | COPY | **done** P58, S30-S32, S34, C20; COPY **approximated**: P59, S61 |
| 24 | NOTE REPEAT | repeat at the division, B1-B3 division, hold | TRIPLET | **done** S35, S37-S39; hold **approximated** S36 |
| 25 | PAD BANK | next bank; hold + pad 1-8 jumps | previous bank | **done** P1, P2; hold **approximated** P3 |
| 26 | SAMPLE SELECT | browser | SAVE SAMPLE | **done** J10-J16 |
| 27 | TAP TEMPO | tap a tempo; hold + ENCODER | METRO | **done** S28, S29, S26 |
| 28 | PADS | velocity-sensitive pads with aftertouch | functions under each pad (below) | **approximated**: a key hit is velocity 100 (127 with FULL LEVEL). With the mouse, the height of the click sets velocity and a vertical drag sets pressure (E4); smoke `mouse` |
| 29 | SAMPLE | Sample Mode; hold + pad selects | INPUT CONFIG | **done** P57, S5, R16-R19 |
| 30 | SEQ | Sequence Mode | STEP EDIT | **done** S1, S52-S58 |
| 31 | PAD FX | Pad FX | FLEX BEAT | **done** E1-E6, E7-E12 |
| 32 | KNOB FX | Knob FX on/off | FX SELECT | **done** E13-E21 |
| 33 | CHOP | Chop | NOTE ON | **done** C1-C21, P30 |
| 34 | LOOP | loop | REVERSE | **done** P31-P35 |
| 35 | MUTE | mute mode; hold | UNMUTE ALL | **done** P46, P48, P49, P50; hold **approximated** P47 |
| 36 | 16 LEVELS | 16 Levels | TYPE | **done** P51-P55 |
| 37 | SAMPLE RECORD | Sample Record | RECALL | **done** R1-R15 |
| 38 | SEQ RECORD | Sequence Record | RECALL | **done** S17-S22, S60 |
| 39 | PLAY | play from the start | CONTINUE | **done** S18, S25, G7, G8 |
| 40 | STOP | stop; double-press stops all audio | — | **done** S23, S24 |
| PAD 1 | | | FULL LEVEL | **done** P56 |
| PAD 2 / 3 | | | HALF SEQ / DOUBLE SEQ | **done** S40, S41 |
| PAD 4 | | | COUNT-IN | **approximated** S27 |
| PAD 5 | | | COMPRESSOR | **done** E22-E29 |
| PAD 6 / 7 | | | HALF SPEED / DOUBLE SPEED | **done** S42, S43 |
| PAD 8 | | | MIDI CONFIG | **approximated** J17-J20 |
| PAD 9 | | | FADER | **done** P61-P63 |
| PAD 10 | | | REC QUANTIZE | **done** S14 |
| PAD 11 | | | RESAMPLE | **done** R15 |
| PAD 12 | | | SONG | **done** G1-G13 |
| PAD 13 | | | TRIM SAMPLE | **done** P60 |
| PAD 14 | | | TIME CORRECT | **done** S44-S51 |
| PAD 15 | | | WARP | **done** P45 |
| PAD 16 | | | PROJECT | **done** J2-J8; the microSD access it mentions is **not possible in a terminal** |
| — | Button lights | bright = active, dim = available, off = unavailable | SHIFT lights its functions red | **done**: buttons are filled caps in the panel's colours, bright when in effect, normal when available, dark when they do nothing here; SHIFT lights the red names and dims the pad names. `src/ui/live.test.ts` "a control the table calls dead changes nothing; a live one never says it does nothing" |
| — | Unavailable buttons dark (p.23) | a button with no function in this mode is off | — | **done**: one table of live controls (`src/ui/live.ts`) dims the panel, refuses the press, writes the bottom line and explain mode. CHOP, LOOP and 16 LEVELS are dark on the sequence screens and the menus. `src/ui/live.test.ts` "CHOP, LOOP and 16 LEVELS are dark in Sequence Mode and lit in Sample Mode"; "the legend lists only live controls, and every live knob and B button is in it" |
| — | Shift icon (p.17) | shows that a page has SHIFT parameters | — | **approximated**: ⇧ at the end of the K1-K3 row on the Sample and Sequence pages when the page has SHIFT parameters (other screens show none), and a ⇧ SHIFT tag on the display while SHIFT is held or armed |

## Open

Nothing in the Features chapter is missing. The approximations are listed in their rows.

## Needs a listening check

The automated checks use the null sink, synthetic input and a headless terminal. These five things need a person at the Mac:

1. **Latency of the CoreAudio sink.**
   - Steps: run `npm start`, then tap `z` (the kick) along with a metronome click.
   - Expect: the hit should feel immediate, with no audible lag behind the key.
   - Also try: `TERM_MPC_LEAD_FRAMES=512` and `TERM_MPC_LEAD_FRAMES=2048` (the frames queued ahead of the device; default 1024), and `TERM_MPC_SINK=ffmpeg` for the fallback sink.
   - On failure: note the smallest lead that plays without clicks or dropouts.
2. **Effect tone.**
   - Pad FX: with the Starter Beat playing (`p`), open Pad FX (F3) and hold pads 1-16 one at a time. Each should sound like its name in the guide's table.
   - Knob FX: open FX SELECT (tab, F4), load Reverb Large, LP Filter, Tape Delay, Bus Compressor and Vinyl, and turn K1-K3 on each.
   - Compressor (`A`): K3 Amount up should audibly squash the beat with no level jump when bypassed.
3. **Time-stretch quality.**
   - Steps: on a drum loop pad, set Warp to 50 % and 200 % (TUNE page, K3), then to Seq at 90 and 140 BPM.
   - Expect: no clicks or obvious flanging at the loop seam. Pitch mode (`#`) should change pitch with the length.
4. **Live input capture.**
   - Steps: in Sample Record (F9), set K1 to the built-in microphone, set the threshold to −40 dB and Monitor to Auto.
   - Then: tap pad 2, speak, and tap pad 2 again.
   - Expect: the take plays back without gaps or a pitch shift, the threshold icon lights while you speak, and SHIFT+F9 Recall brings back the last few seconds.
5. **Key release, kitty vs other terminals.**
   - In kitty: hold `m` (MUTE), tap two pads, then let go. MUTE should end when the key is released.
   - Hold a Note On pad's key: the sound should stop when the key is released.
   - In Terminal.app or iTerm2: the same gestures fall back to a sticky one-shot or a ~0.5 s window. Check that nothing sticks on, and that tab then a key gives the SHIFT function.

## Rows

Row IDs: P = pads and Sample Mode, C = Chop, R = Sample Record, S = Sequence Mode and recording, G = Song, E = effects, J = project and browser.

### Pads and Sample Mode

| ID | Behaviour | Guide | Status | Proved by |
| --- | --- | --- | --- | --- |
| P1 | 8 pad banks A-H; PAD BANK cycles | p.19 | **done** | smoke `banks` |
| P2 | SHIFT+PAD BANK goes back | p.19 | **done** | `src/ui/pads.test.ts` "PAD BANK steps banks, SHIFT+PAD BANK goes back, held PAD BANK + pad 1-8 jumps" |
| P3 | Hold PAD BANK + pad 1-8 jumps | p.19 | **approximated**: a held key counts only where the terminal reports key releases (kitty); elsewhere a tap arms it for the next control or ~0.5 s, and the mouse can hold it | `src/ui/pads.test.ts` "PAD BANK steps banks, SHIFT+PAD BANK goes back, held PAD BANK + pad 1-8 jumps"; smoke `modifiers` |
| P4 | B1 cycles Trim / Mix / Amp Env | p.25 | **done** | smoke `samplePages` |
| P5 | B2 cycles Tune / Play | p.27 | **done** | smoke `samplePages` |
| P6 | B3 cycles Filter / Filt Env | p.29 | **done** | smoke `samplePages` |
| P7 | Trim: K1 Start, K2 End, K3 Loop | p.25 | **done** | `src/engine/engine.test.ts` "Start and End trim the played region"; `src/engine/engine.test.ts` "Loop with Loop Lock repeats from Start; unlocked from the loop point"; smoke `samplePages`; smoke `sampleEncoder` |
| P8 | Trim: SHIFT+K1/K2/K3 Zoom Start/End/Loop | p.25 | **approximated**: one zoom level shared by the three zoom knobs, centred on the point last zoomed | `src/sampleedit.test.ts` "zoomRange: 0 is the whole sample, 100 the smallest span, always inside"; `src/sampleedit.test.ts` "peaks at any zoom"; smoke `samplePages` |
| P9 | Mix: K1 Volume (-INF, -74..+6 dB) | p.25 | **done** | `src/engine/engine.test.ts` "volume"; smoke `samplePages` |
| P10 | Mix: SHIFT+K2 Kit Volume | p.25 | **done** | `src/engine/engine.test.ts` "main and kit volume scale the mix"; smoke `samplePages` |
| P11 | Mix: K3 Pan 50L-C-50R | p.25 | **done** | `src/engine/engine.test.ts` "pan"; smoke `samplePages` |
| P12 | Amp Env: K1 Attack, K2 Decay (Release when Note On), K3 Vel Sens | p.26 | **done** | `src/engine/engine.test.ts` "amp attack"; `src/engine/engine.test.ts` "amp decay from Start and from End"; `src/engine/engine.test.ts` "Note On plays while held; Decay becomes Release"; `src/engine/engine.test.ts` "Vel Sens"; smoke `samplePages` |
| P13 | Amp Env: SHIFT+K2 Decay From | p.26 | **done** | `src/engine/engine.test.ts` "amp decay from Start and from End"; smoke `samplePages` |
| P14 | Tune: K1 Semi (-24..24), K2 Fine (-90..90) | p.27 | **done** | `src/engine/engine.test.ts` "semi and fine tune"; smoke `samplePages` |
| P15 | Tune: K3 Warp (Off, 50-200 %, Seq) | p.27 | **done** | smoke `samplePages` |
| P16 | Tune: SHIFT+K3 # Beats | p.27 | **done** | `src/engine/engine.test.ts` "Seq locks # Beats to the tempo"; smoke `samplePages` |
| P17 | Play: K1 Polyphony, K2 Mute Group, K3 Offset | p.28 | **done** | smoke `samplePages` |
| P18 | Play: SHIFT+K2 Pad Link | p.28 | **done** | `src/engine/engine.test.ts` "Pad Link triggers the linked pad in the same bank"; smoke `samplePages` |
| P19 | Filter: K1 Cutoff, K2 Reso, K3 Type (no SHIFT params) | p.29 | **done** | smoke `samplePages` |
| P20 | Filt Env: K1 Attack, K2 Decay/Release, K3 Depth, SHIFT+K2 Decay From | p.30 | **done** | `src/engine/engine.test.ts` "filter envelope opens the filter and decays back"; `src/engine/engine.test.ts` "filter envelope attack delays the opening"; smoke `samplePages` |
| P21 | SHIFT+B1 Loop Lock | p.24 | **done** | `src/engine/engine.test.ts` "Loop with Loop Lock repeats from Start; unlocked from the loop point"; `src/model.test.ts` "defaults follow the guide"; smoke `sampleIcons` |
| P22 | SHIFT+B2 Normalize | p.24 | **done** | `src/sampleedit.test.ts` "Normalize brings the peak between Start and End to 0 dB"; smoke `sampleEdits` |
| P23 | Waveform with Start/End/Loop markers | p.25 | **done** | unverified: drawn only; no check reads the start/end heads or the L marker on the waveform |
| P24 | Note On icon | p.32 | **done** | `src/ui/controls.test.ts` "Sample Mode lights the Note On and Reverse icons for the selected pad" |
| P25 | Loop icon | p.33 | **done** | smoke `sampleIcons` |
| P26 | Reverse icon | p.33 | **done** | `src/ui/controls.test.ts` "Sample Mode lights the Note On and Reverse icons for the selected pad" |
| P27 | 16 Levels icon | p.35 | **done** | smoke `sampleIcons` |
| P28 | Muted pad's waveform greyed | p.34 | **done** | unverified: drawn colour only; no check reads the waveform colour of a muted pad |
| P29 | Mix page shows volume and pan meters | p.25 | **done** | unverified: drawn only; no check reads the Mix page meters |
| P30 | One Shot vs Note On (SHIFT+CHOP) | p.32 | **approximated**: Note On stops on key release only where the terminal reports releases; otherwise on mouse release or tui's held-key window | `src/link.test.ts` "Note On pads stop on padUp; one-shots ignore it"; `src/engine/engine.test.ts` "Note On plays while held; Decay becomes Release"; `src/engine/engine.test.ts` "padUp releases only Note On pads; stopAll silences everything"; smoke `noteOn` |
| P31 | LOOP toggles loop | p.33 | **done** | `src/engine/engine.test.ts` "Loop with Loop Lock repeats from Start; unlocked from the loop point"; smoke `sampleIcons` |
| P32 | SHIFT+LOOP Reverse | p.33 | **done** | `src/engine/engine.test.ts` "Reverse plays from End back to Start"; smoke `reverse` |
| P33 | Reverse + Loop: End → Start (or loop point), then back to End | p.33 | **done** | unverified: no render test plays Reverse and Loop together |
| P34 | Decay From loop rules (End = loops forever; Start = ends with the envelope) | p.33 | **done** | `src/engine/engine.test.ts` "Decay From End loops indefinitely; Decay From Start ends the loop" |
| P35 | Tapping a looping pad again stops it (Note On + Loop loops while held) | p.33 | **done** | `src/engine/engine.test.ts` "tapping a looping pad again stops it"; `src/engine/engine.test.ts` "Note On + Loop loops while held" |
| P36 | Mono retriggers and cuts itself | p.28 | **done** | `src/engine/engine.test.ts` "Mono cuts the previous hit; Poly layers" |
| P37 | Mute group: last pad played silences the group | p.28 | **done** | `src/engine/engine.test.ts` "mute group: the last pad played silences the others" |
| P38 | Pad Link triggers linked pad in the same bank | p.28 | **done** | `src/engine/engine.test.ts` "Pad Link triggers the linked pad in the same bank" |
| P39 | Offset delays the trigger | p.28 | **done** | `src/engine/engine.test.ts` "Offset delays the trigger by a fraction of a beat" |
| P40 | Filter types Off/Classic/LPF2/4/HPF2/4/BPF2/4, resonance | p.29 | **done** | `src/engine/engine.test.ts` "Off passes both tones"; `src/engine/engine.test.ts` "LPF2 / LPF4 / Classic cut highs, 4-pole more"; `src/engine/engine.test.ts` "HPF2 / HPF4 cut lows, 4-pole more"; `src/engine/engine.test.ts` "BPF2 / BPF4 keep the centre and cut both sides"; `src/engine/engine.test.ts` "resonance boosts the cutoff frequency" |
| P41 | Filter envelope | p.30 | **done** | `src/engine/engine.test.ts` "filter envelope opens the filter and decays back"; `src/engine/engine.test.ts` "filter envelope attack delays the opening" |
| P42 | Amp envelope (attack, decay from Start/End, release) | p.26 | **done** | `src/engine/engine.test.ts` "amp attack"; `src/engine/engine.test.ts` "amp decay from Start and from End"; `src/engine/engine.test.ts` "Note On plays while held; Decay becomes Release" |
| P43 | Vel Sens (0 = always full) | p.26 | **done** | `src/engine/engine.test.ts` "Vel Sens" |
| P44 | Warp Off / 50-200 % / Seq | p.27 | **done** | `src/engine/engine.test.ts` "Off leaves the length alone"; `src/engine/engine.test.ts` "Stretch changes length, keeps pitch"; `src/engine/engine.test.ts` "Seq locks # Beats to the tempo" |
| P45 | Stretch vs Pitch; SHIFT+PAD 15 toggles | p.20 | **done** | `src/engine/engine.test.ts` "Pitch changes length and pitch together, ignoring tune"; smoke `samplePages` |
| P46 | MUTE then pad toggles mute | p.34 | **done** | `src/engine/engine.test.ts` "a muted pad does not trigger, and muting cuts it"; `src/link.test.ts` "pad edits reach the engine through sync"; `src/ui/pads.test.ts` "MUTE mode lights every pad: muted red, unmuted yellow, on any screen" |
| P47 | MUTE hold engages temporarily | p.34 | **approximated**: a held key counts only where the terminal reports key releases (kitty); elsewhere a tap arms it for the next control or ~0.5 s, and the mouse can hold it | unverified: a held key needs a terminal with key-release reports; see the listening check |
| P48 | Muted pads lit red (unmuted yellow) | p.34 | **done** | `src/ui/pads.test.ts` "MUTE mode lights every pad: muted red, unmuted yellow, on any screen" |
| P49 | SHIFT+MUTE unmutes all | p.34 | **done** | `src/ui/controls.test.ts` "SHIFT+MUTE unmutes every pad" |
| P50 | Muted pads keep their events | p.22 | **done** | `src/engine/seq.test.ts` "mute skips a pad's events without deleting them" |
| P51 | 16 LEVELS copies the selected pad across 16 pads | p.35 | **done** | `src/engine/engine.test.ts` "16 Levels velocity, tune and filter ramps"; smoke `sixteen` |
| P52 | SHIFT+16 LEVELS cycles type Velocity/Filter/Tune | p.35 | **done** | smoke `sampleIcons` |
| P53 | Velocity ramp | p.35 | **done** | `src/engine/engine.test.ts` "16 Levels velocity, tune and filter ramps" |
| P54 | Filter ramp: pads 1-8 min→Cutoff, 9-16 Cutoff→max | p.35 | **done** | `src/engine/engine.test.ts` "16 Levels velocity, tune and filter ramps" |
| P55 | Tune ramp, original pitch on pad 4 | p.35 | **done** | `src/engine/engine.test.ts` "16 Levels velocity, tune and filter ramps" |
| P56 | SHIFT+PAD 1 FULL LEVEL | p.20 | **done** | `src/engine/engine.test.ts` "Full Level plays every hit at velocity 127"; `src/engine/seq.test.ts` "FULL LEVEL records velocity 127; playback keeps the recorded velocity"; smoke `shiftPad` |
| P57 | SAMPLE held + pad selects without triggering | p.24 | **approximated**: a held key counts only where the terminal reports key releases (kitty); elsewhere a tap arms it for the next control or ~0.5 s, and the mouse can hold it | `src/ui/pads.test.ts` "SAMPLE held + pad selects it without playing" |
| P58 | ERASE + pad erases the sample (stopped, Sample Mode) | p.18 | **done** | `src/sampleedit.test.ts` "next free pad, erase, assign"; `src/ui/pads.test.ts` "ERASE + pad leaves the sample alone where the pad shows an effect, a sequence pick or a song pick"; smoke `modifiers` |
| P59 | SHIFT+COPY copies the selected pad to tapped pads | p.19 | **approximated**: SHIFT+ERASE starts the copy and pads toggle red as in the guide, but the copy completes on a second ERASE or an encoder push (esc cancels), because a terminal cannot report SHIFT being released | `src/model.test.ts` "copySequence and copyPad copy onto each target, deep and without touching the source"; smoke `copy` |
| P60 | SHIFT+PAD 13 TRIM SAMPLE | p.20 | **done** | `src/sampleedit.test.ts` "Trim Sample keeps Start..End; the loop point follows the audio"; smoke `sampleEdits` |
| P61 | Fader menu (SHIFT+PAD 9): encoder browses, push selects | p.58 | **done** | `src/engine/engine.test.ts` "pan"; smoke `faderMenu` |
| P62 | Fader targets: Pad Volume, Pan, Tune, Amp Attack, Amp Decay/Release, Filter Cutoff, Kit Volume | p.58 | **approximated**: the Amp Decay/Release target is labelled DECAY on the fader | smoke `faderMenu`; smoke `extras`; smoke `autoErase` |
| P63 | Fader menu B3 turns the fader on/off | p.58 | **done** | smoke `faderMenu` |
| P64 | Takeover modes Pickup / Scaled / Instant (mouse drags of K1-K3 and fader) | p.61 | **approximated**: keys are relative, so takeover applies to mouse drags only | `src/ui/takeover.test.ts` "takeover modes: fader, parameters, and Knob FX while it is on"; `src/ui/takeover.test.ts` "a control never touched holds its parameter: the first drag moves it at once"; `src/ui/takeover.test.ts` "Scaled: after keys moved the value, the drag closes the gap and meets it at the end of travel"; `src/ui/takeover.test.ts` "Scaled on a stepped parameter still moves with small drags"; `src/ui/takeover.test.ts` "Pickup: the fader waits until it crosses the value, then follows"; `src/ui/takeover.test.ts` "Instant: the value jumps to the control"; `src/model.test.ts` "defaults follow the guide"; smoke `takeover`; smoke `scaledTakeover`; smoke `faderTakeover` |
| P65 | Takeover arrows shown | p.18 | **approximated**: the fader's LED shows its value, not the takeover; ▲/▼ arrows beside it and ◀/▶ beside the knob labels show the way to the value | `src/ui/takeover.test.ts` "Pickup: the fader waits until it crosses the value, then follows"; smoke `takeover`; smoke `scaledTakeover` |

### Chop

| ID | Behaviour | Guide | Status | Proved by |
| --- | --- | --- | --- | --- |
| C1 | CHOP chops the selected pad between Start and End | p.31 | **done** | `src/chop.test.ts` "threshold chop works inside the Start/End window"; smoke `chop` |
| C2 | Default chop type Threshold | p.22 | **done** | `src/ui/controls.test.ts` "a new pad chops by Threshold" |
| C3 | Pads play slices | p.31 | **done** | `src/engine/slice.test.ts` "a slice hit plays only that slice"; `src/engine/slice.test.ts` "slices follow the pad's Start/End, level and tune"; smoke `chop` |
| C4 | Pads select a slice for editing | p.31 | **done** | smoke `chop` |
| C5 | K1 slice Start | p.31 | **approximated**: on slice 1, K1 moves the pad's Start (no slice before it) | `src/chop.test.ts` "Manual taps add slices up to 16; Start/End stay between neighbours"; `src/ui/bindings.test.ts` "the encoder, its push and -/+ work on every screen"; smoke `chop` |
| C6 | K2 slice End | p.31 | **done** | `src/chop.test.ts` "Manual taps add slices up to 16; Start/End stay between neighbours"; `src/ui/bindings.test.ts` "the encoder, its push and -/+ work on every screen" |
| C7 | SHIFT+K1 Zoom: Start | p.31 | **done** | `src/ui/controls.test.ts` "CHOP: SHIFT+K1 and SHIFT+K2 zoom on the slice Start and End" |
| C8 | SHIFT+K2 Zoom: End | p.31 | **done** | `src/ui/controls.test.ts` "CHOP: SHIFT+K1 and SHIFT+K2 zoom on the slice Start and End" |
| C9 | K3 chop type: Threshold | p.31 | **done** | `src/chop.test.ts` "8 clicks give 8 slices at the click positions (within 5 ms)"; smoke `extras` |
| C10 | K3 chop type: Regions 4/8/16 | p.31 | **done** | `src/chop.test.ts` "regions 4/8/16"; smoke `chop` |
| C11 | K3 chop type: Manual | p.31 | **done** | smoke `chopManual` |
| C12 | SHIFT+K3 threshold 0-100 % | p.31 | **done** | smoke `chop` |
| C13 | Higher threshold = fewer slices | p.31 | **done** | `src/chop.test.ts` "a higher threshold gives fewer slices" |
| C14 | Max 16 slices | p.31 | **done** | `src/chop.test.ts` "never more than 16 slices; the strongest onsets stay"; `src/chop.test.ts` "Manual taps add slices up to 16; Start/End stay between neighbours"; `src/chop.test.ts` "Split then Merge restores the slice list" |
| C15 | Manual: tap PAD 1 starts playback (and first slice point) | p.31 | **done** | smoke `chopManual` |
| C16 | Manual: tap pads to drop slice points | p.31 | **done** | `src/engine/record.test.ts` "Manual chop marks the playhead of the playing pad"; smoke `chopManual` |
| C17 | SHIFT+B1 Extract → new sample on next free pad | p.32 | **done** | `src/sampleedit.test.ts` "Extract copies exactly the frames the slice plays"; smoke `chop` |
| C18 | SHIFT+B2 Split | p.32 | **done** | `src/chop.test.ts` "Split then Merge restores the slice list"; smoke `chop` |
| C19 | SHIFT+B3 Merge with previous slice | p.32 | **done** | `src/chop.test.ts` "Merge joins the previous slice; ERASE removes into the previous (slice 1 into the next)"; smoke `chop` |
| C20 | ERASE + pad removes a slice | p.32 | **approximated**: ERASE on slice 1 merges it into the next slice (the guide only describes merging into the previous one) | `src/chop.test.ts` "Merge joins the previous slice; ERASE removes into the previous (slice 1 into the next)"; smoke `chop` |
| C21 | Editing sets type Manual | p.32 | **done** | `src/chop.test.ts` "edits make the chop Manual; a type change re-chops"; smoke `chop` |
| C22 | (guide, same note) Slice edits not undoable | p.32 | **done** | `src/model.test.ts` "History: undo/redo snapshots, one snapshot per recording take, slice edits are not undone" |
| C23 | Slice hits record into sequences | p.31 | **done** | `src/engine/slice.test.ts` "slice hits record into the sequence with their slice"; `src/engine/slice.test.ts` "a sequenced slice event plays its slice"; smoke `chopManual` |

### Sample Record

| ID | Behaviour | Guide | Status | Proved by |
| --- | --- | --- | --- | --- |
| R1 | K1 Source | p.37 | **approximated**: the sources are the Mac's input devices, a system-audio shortcut and Resample, not Mic/Rear/USB | `src/sampler.test.ts` "sources: inputs, the system-audio shortcut and Resample"; smoke `recordSettings` |
| R2 | K2 Rec Length Free / Seq | p.37 | **approximated**: a Free take stops at 30 s (TERM_MPC_MAX_REC_SEC) | `src/engine/record.test.ts` "Seq length while stopped is exactly the sequence's length"; `src/engine/record.test.ts` "Free takes stop at the cap"; smoke `recordSettings` |
| R3 | K3 Threshold -96..0 dB | p.38 | **done** | `src/engine/record.test.ts` "threshold auto-start begins on the first sample above the threshold"; `src/engine/record.test.ts` "threshold at -96 dB records from the tap, silence included"; `src/link.test.ts` "Sample Record through the link: settings, monitor, a take and Recall"; smoke `recordSettings` |
| R4 | Threshold on-screen indicator | p.38 | **done** | `src/engine/record.test.ts` "the threshold indicator lights while the source is above it"; smoke `recordSettings` |
| R5 | B1 Monitor Off/Auto/On | p.37 | **done** | `src/engine/record.test.ts` "Monitor Off/Auto/On and the Resample source"; `src/link.test.ts` "Sample Record through the link: settings, monitor, a take and Recall"; smoke `recordSettings` |
| R6 | Input meters replace the output meters | p.17 | **approximated**: the chassis draws one IN meter in place of L/R; the compact console has no level meters | `src/ui/controls.test.ts` "the input meter replaces the output meters in Sample Record and Input Config only" |
| R7 | Tap a pad to record | p.38 | **done** | `src/engine/record.test.ts` "threshold auto-start begins on the first sample above the threshold"; `src/ui/worker-ui.test.ts` "worker: a Sample Record take from synthetic input lands on its pad as a 24-bit WAV"; smoke `recordTake` |
| R8 | Tap the pad again stops; stays in Sample Record | p.38 | **done** | `src/engine/record.test.ts` "threshold at -96 dB records from the tap, silence included"; `src/ui/worker-ui.test.ts` "worker: a Sample Record take from synthetic input lands on its pad as a 24-bit WAV"; smoke `recordTake` |
| R9 | STOP stops; stays in Sample Record | p.38 | **done** | smoke `recordTake`; `src/engine/record.test.ts` "a take stopped before any audio arrives reports that nothing was recorded" |
| R10 | SAMPLE RECORD stops; lands in Sample Mode with the take selected | p.38 | **done** | smoke `recordTake` |
| R11 | Tapping other pads while recording chops | p.38 | **done** | `src/engine/record.test.ts` "tapping other pads while recording drops chop points"; `src/ui/worker-ui.test.ts` "worker: a Sample Record take from synthetic input lands on its pad as a 24-bit WAV"; smoke `recordTake` |
| R12 | Seq length + playing: starts at the end of the current loop | p.37 | **done** | `src/engine/record.test.ts` "Seq length while playing starts at the end of the loop (…)"; `src/engine/record.test.ts` "Seq wait falls back to the threshold when the transport stops" |
| R13 | SHIFT+SAMPLE RECORD Recall: last 25 s into the next free pad | p.38 | **approximated**: the engine keeps the last 25 s only of input it was given: a device is streamed while Sample Record or Input Config is open, Monitor is On, or a take runs | `src/engine/record.test.ts` "Recall returns the last 25 s of the selected source"; `src/link.test.ts` "Sample Record through the link: settings, monitor, a take and Recall"; smoke `recall` |
| R14 | Resample source records the engine's own output | p.37 | **done** | `src/engine/record.test.ts` "Resample records exactly what the engine output"; `src/engine/record.test.ts` "Recall on Resample holds the output"; smoke `recordSettings` |
| R15 | SHIFT+PAD 11 renders the current sequence to a new sample on a chosen pad (offline) | p.42 | **done** | `src/engine/render.test.ts` "a 2-bar sequence at 120 BPM renders to exactly 176400 frames with its onsets in place"; smoke `resample` |
| R16 | Input Config opens with SHIFT+SAMPLE | p.57 | **done** | smoke `inputConfig` |
| R17 | Input Config: Source | p.57 | **done** | smoke `inputConfig` |
| R18 | Input Config: Rec Input Effects | p.57 | **done** | `src/engine/fx/inputfx.test.ts` "Rec Input Effects prints the loaded Knob FX into the take"; `src/engine/fx/inputfx.test.ts` "the input effect is off while Knob FX is off"; `src/engine/record.test.ts` "Rec Input Effects records the input through the input effect"; smoke `inputConfig` |
| R19 | Input Config closes with B3 (back to previous page) | p.57 | **done** | smoke `inputConfig` |

### Sequence Mode and recording

| ID | Behaviour | Guide | Status | Proved by |
| --- | --- | --- | --- | --- |
| S1 | SEQ: pads select sequences | p.40 | **done** | smoke `seqPads`; smoke `seq` |
| S2 | Lit pad = sequence has events | p.40 | **done** | `src/ui/controls.test.ts` "Sequence pads with events are lit, empty ones grey" |
| S3 | Selecting while playing queues for the end of the current sequence | p.40 | **done** | `src/engine/seq.test.ts` "a sequence picked while playing waits for the end of the current one"; smoke `copy` |
| S4 | Queued pad blinks | p.40 | **done** | smoke `queuedBlink` |
| S5 | Sample/Seq: hold SEQ + SAMPLE keeps the Sequence display while pads play samples | p.40 | **approximated**: the two buttons are lit, not flashing; a held key counts only where the terminal reports key releases (kitty); elsewhere a tap arms it for the next control or ~0.5 s, and the mouse can hold it | smoke `sampleSeq` |
| S6 | K1 length 1,2,4…128 (stepped) | p.39 | **done** | `src/model.test.ts` "setBars keeps events past the new end; K1 steps 1, 2, 4 … 128"; smoke `knobs`; smoke `extras` |
| S7 | SHIFT+K1 any 1-128 | p.39 | **done** | smoke `knobs` |
| S8 | K2 Q | p.39 | **done** | smoke `extras` |
| S9 | SHIFT+K2 time signature | p.39 | **done** | `src/engine/seq.test.ts` "tempo and time signature: a 3/4 bar at 100 BPM loops every 3 beats"; smoke `knobs` |
| S10 | K3 RT Swing | p.39 | **done** | `src/engine/seq.test.ts` "93.5 BPM, 60% swing: every 16th lands within one sample of its computed frame"; `src/engine/seq.test.ts` "swing does not move stored ticks, and onsets are independent of block size"; `src/engine/seq.test.ts` "with RT swing, a hit played on the swung off-beat is stored on the grid and replays where it was played"; smoke `extras` |
| S11 | SHIFT+K3 metronome volume | p.40 | **done** | `src/engine/seq.test.ts` "metronome: accent on the downbeat, quieter higher-to-lower click on other beats, Off is silent"; smoke `knobs` |
| S12 | Hold B1 for BPM (with decimals) | p.39 | **approximated**: B1 opens the BPM window and a second B1 closes it (no hold-and-release) | smoke `bpm` |
| S13 | B2 SEQ/GBL BPM | p.39 | **done** | `src/engine/seq.test.ts` "SEQ BPM mode plays each sequence at its own tempo; GBL uses the project's"; smoke `bpm` |
| S14 | B3 Rec Quantize | p.39 | **done** | `src/engine/seq.test.ts` "Rec Quantize snaps to Q, wrapping the last division to the downbeat"; smoke `recordTwo` |
| S15 | ENCODER moves the playhead by beats | p.39 | **done** | `src/engine/seq.test.ts` "locate moves the playhead by beats while stopped and while playing"; smoke `playhead` |
| S16 | SHIFT+ENCODER moves it by Q | p.39 | **done** | smoke `playhead` |
| S17 | SEQ RECORD arms (pads go to Sample/Seq) | p.41 | **done** | `src/engine/seq.test.ts` "SEQ RECORD arms; PLAY records hits with velocity at the playhead; reaching the end overdubs"; `src/ui/worker-ui.test.ts` "worker: SEQ RECORD and PLAY record a pad hit into the sequence"; smoke `transport`; smoke `recordTwo` |
| S18 | PLAY starts recording | p.41 | **done** | `src/ui/worker-ui.test.ts` "worker: SEQ RECORD and PLAY record a pad hit into the sequence"; smoke `transport`; smoke `playhead` |
| S19 | Hits record with velocity | p.41 | **done** | `src/link.test.ts` "recorded hits come back into the project and are not sent back to the engine"; `src/ui/worker-ui.test.ts` "worker: SEQ RECORD and PLAY record a pad hit into the sequence"; smoke `transport` |
| S20 | Note-On durations record | p.22 | **approximated**: a key's held time is known only where the terminal reports releases; mouse holds always work | `src/engine/seq.test.ts` "Note On pads record how long they were held"; `src/engine/seq.test.ts` "a Note On pad held over the loop point keeps sounding, then replays with its held length" |
| S21 | Reaching the end switches to overdub | p.41 | **done** | `src/engine/seq.test.ts` "SEQ RECORD arms; PLAY records hits with velocity at the playhead; reaching the end overdubs" |
| S22 | SEQ RECORD again stops recording, keeps playing | p.41 | **done** | `src/engine/seq.test.ts` "SEQ RECORD while playing toggles recording and keeps playing; STOP ends both" |
| S23 | STOP stops (recording and playback) | p.41 | **done** | `src/ui/worker-ui.test.ts` "worker: SEQ RECORD and PLAY record a pad hit into the sequence"; smoke `transport` |
| S24 | Double STOP stops all audio | p.23 | **done** | `src/engine/engine.test.ts` "padUp releases only Note On pads; stopAll silences everything"; `src/ui/controls.test.ts` "TAP TEMPO sets the tempo from the taps; a quick second STOP stops all audio" |
| S25 | SHIFT+PLAY continues from the playhead | p.23 | **done** | `src/engine/seq.test.ts` "stop keeps the playhead; continue plays from it, PLAY from the start"; smoke `songScreens`; unverified: engine test only; SHIFT+PLAY on the Sequence screen is not driven from the UI |
| S26 | Metronome Off/On/Record (SHIFT+TAP TEMPO) | p.40 | **done** | smoke `extras` |
| S27 | Count-in (SHIFT+PAD 4) | p.40 | **approximated**: the count-in clicks even with the metronome Off | `src/engine/seq.test.ts` "one-bar count-in before recording, with the metronome audible" |
| S28 | TAP TEMPO | p.19 | **done** | `src/ui/controls.test.ts` "TAP TEMPO sets the tempo from the taps; a quick second STOP stops all audio" |
| S29 | Hold TAP TEMPO + ENCODER for BPM | p.19 | **done** | smoke `bpm` |
| S30 | ERASE held + pad while playing erases as the playhead passes | p.18 | **approximated**: held ERASE + held pad erases as the playhead passes only with key-release reports or the mouse; a tapped ERASE + pad while playing erases all of that pad's events at once | `src/engine/seq.test.ts` "hold ERASE erases a pad's events as the playhead passes, and reports it" |
| S31 | Armed + pad erases the pad's events | p.41 | **done** | `src/model.test.ts` "erasePad, eraseRange, eraseSequence and eraseAutomation" |
| S32 | Sequence Mode ERASE + pad erases the whole sequence | p.18 | **done** | smoke `extras` |
| S33 | Automation of K1-K3/fader recorded while recording (volume, tune, pan, envelopes, vel sens, offset) | p.41 | **approximated**: Cutoff and Resonance moves are recorded as well | `src/engine/seq.test.ts` "recorded automation is emitted, and plays back by changing the rendered level"; `src/engine/seq.test.ts` "automation is not recorded unless recording"; smoke `autoErase` |
| S34 | ERASE + move a control erases automation after a B3 confirm | p.41 | **done** | smoke `autoErase` |
| S35 | NOTE REPEAT toggle | p.19 | **done** | `src/engine/seq.test.ts` "held pad repeats at the division while playing; triplets; recorded when armed"; `src/ui/controls.test.ts` "NOTE REPEAT: B1-B3 pick the division, SHIFT gives triplets" |
| S36 | NOTE REPEAT hold (temporary) | p.19 | **approximated**: a held key counts only where the terminal reports key releases (kitty); elsewhere a tap arms it for the next control or ~0.5 s, and the mouse can hold it | unverified: a held key needs a terminal with key-release reports |
| S37 | B1-B3 pick the repeat division | p.19 | **done** | `src/ui/controls.test.ts` "NOTE REPEAT: B1-B3 pick the division, SHIFT gives triplets" |
| S38 | SHIFT shows triplets | p.19 | **done** | `src/ui/controls.test.ts` "NOTE REPEAT: B1-B3 pick the division, SHIFT gives triplets" |
| S39 | Swing applies to Note Repeat | p.59 | **done** | `src/engine/seq.test.ts` "swing shifts every second repeat; repeats also run with the transport stopped" |
| S40 | SHIFT+PAD 2 Half Seq | p.42 | **done** | `src/model.test.ts` "halfSeq halves the length and drops what was past the new end" |
| S41 | SHIFT+PAD 3 Double Seq | p.42 | **done** | `src/model.test.ts` "doubleSeq duplicates the events into the new second half; Half Seq undoes it" |
| S42 | SHIFT+PAD 6 Half Speed | p.42 | **done** | `src/model.test.ts` "halfSpeed doubles ticks, durations and bars; doubleSpeed halves them" |
| S43 | SHIFT+PAD 7 Double Speed | p.42 | **done** | `src/model.test.ts` "halfSpeed doubles ticks, durations and bars; doubleSpeed halves them" |
| S44 | Time Correct opens (SHIFT+PAD 14) | p.59 | **done** | smoke `timeCorrect` |
| S45 | Time Correct: pick pads | p.59 | **done** | smoke `timeCorrect` |
| S46 | Time Correct: B2 all | p.59 | **done** | `src/model.test.ts` "timeCorrect snaps selected pads to Q, swings, shifts and wraps"; smoke `timeCorrect` |
| S47 | Time Correct: K1 Q | p.59 | **done** | `src/model.test.ts` "timeCorrect snaps selected pads to Q, swings, shifts and wraps" |
| S48 | Time Correct: K2 Shift | p.59 | **done** | `src/model.test.ts` "timeCorrect snaps selected pads to Q, swings, shifts and wraps" |
| S49 | Time Correct: K3 Swing | p.59 | **done** | `src/model.test.ts` "timeCorrect snaps selected pads to Q, swings, shifts and wraps" |
| S50 | Time Correct: B3 Do It | p.59 | **done** | smoke `timeCorrect` |
| S51 | Time Correct: B1 Cancel | p.59 | **done** | smoke `timeCorrect` |
| S52 | Step Edit opens (SHIFT+SEQ) | p.43 | **done** | smoke `stepEdit` |
| S53 | Step Edit: ENCODER steps at Q | p.43 | **done** | `src/model.test.ts` "step edit: eventsAtStep, nudge, setVelocity, removeEvent"; smoke `stepEdit` |
| S54 | Step Edit: -/+ selects an event | p.43 | **done** | `src/ui/controls.test.ts` "Step Edit: -/+ step between the events on the current step" |
| S55 | Step Edit: a pad selects its event | p.43 | **done** | smoke `stepEdit` |
| S56 | Step Edit: fader nudges timing | p.43 | **done** | smoke `stepEdit` |
| S57 | Step Edit: K3 velocity | p.43 | **done** | smoke `stepEdit` |
| S58 | Step Edit: B3 erases the event | p.43 | **done** | smoke `stepEdit` |
| S59 | (guide; beside SPEC) Step Edit ERASE + pad erases the pad's events, B1 Cancel / B3 Do It | p.43 | **done** | smoke `stepEdit` |
| S60 | SHIFT+SEQ RECORD Recall | p.41 | **done** | `src/engine/seq.test.ts` "SHIFT+SEQ RECORD Recall: the last loop's pad hits become events" |
| S61 | SHIFT+COPY copies the current sequence to tapped sequence pads | p.19 | **approximated**: as for pad COPY: completes on a second ERASE or an encoder push | `src/model.test.ts` "copySequence and copyPad copy onto each target, deep and without touching the source"; smoke `copy` |
| S62 | UNDO (SHIFT + −) | p.17 | **done** | smoke `extras`; smoke `timeCorrect` |
| S63 | REDO (SHIFT + +) | p.17 | **done** | `src/model.test.ts` "History: undo/redo snapshots, one snapshot per recording take, slice edits are not undone"; smoke `timeCorrect` |
| S64 | SHIFT+UNDO removes everything recorded since recording began | p.41 | **done** | `src/model.test.ts` "History: undo/redo snapshots, one snapshot per recording take, slice edits are not undone" |

### Song

| ID | Behaviour | Guide | Status | Proved by |
| --- | --- | --- | --- | --- |
| G1 | SHIFT+PAD 12 opens Song | p.44 | **done** | smoke `songScreens` |
| G2 | Pads pick a sequence | p.44 | **done** | smoke `songScreens` |
| G3 | B3 inserts after the highlight | p.44 | **done** | `src/model.test.ts` "song insert goes after the highlight; remove keeps the cursor in range"; smoke `songScreens` |
| G4 | B2 removes | p.44 | **done** | smoke `songScreens` |
| G5 | ENCODER browses entries | p.44 | **done** | `src/ui/controls.test.ts` "Song: -/+ and the encoder browse the list; B1 in the export menu cancels" |
| G6 | -/+ browse entries | — | **done** | `src/ui/controls.test.ts` "Song: -/+ and the encoder browse the list; B1 in the export menu cancels" |
| G7 | PLAY plays the song from the top | p.44 | **done** | `src/engine/seq.test.ts` "song plays its sequences in order; once stops at the end" |
| G8 | SHIFT+PLAY from the highlight | p.44 | **done** | smoke `songScreens` |
| G9 | B1 opens export | p.45 | **done** | smoke `songScreens` |
| G10 | B1 then B2: audio mixdown, a named WAV in `recordings/` | p.45 | **done** | `src/engine/render.test.ts` "song export writes a named 24-bit WAV and never replaces an existing file"; `src/engine/render.test.ts` "the master limiter keeps a loud mixdown from clipping and leaves material under 0 dBFS untouched"; smoke `songScreens` |
| G11 | B1 then B3: a new sequence in the next free slot | p.45 | **done** | `src/model.test.ts` "songToSequence joins the song into the next free slot, over 128 bars if it must"; smoke `songScreens`; smoke `song` |
| G12 | Song sequence over 128 bars has a fixed length | p.45 | **done** | `src/model.test.ts` "setBars keeps events past the new end; K1 steps 1, 2, 4 … 128" |
| G13 | B1 cancels the export | p.45 | **done** | `src/ui/controls.test.ts` "Song: -/+ and the encoder browse the list; B1 in the export menu cancels" |

### Effects

| ID | Behaviour | Guide | Status | Proved by |
| --- | --- | --- | --- | --- |
| E1 | PAD FX opens the Pad FX page; holding a pad engages its effect until let go | p.47 | **done** | `src/engine/fx/index.test.ts` "Pad FX down/up reach the mix and report what is engaged"; smoke `padFx` |
| E2 | The 16 Pad FX (one per pad) with the guide's names | p.47 | **done** | `src/engine/fx/padfx.test.ts` "16 effects with the guide's names"; `src/engine/fx/padfx.test.ts` "Half Speed drops a tone an octave"; `src/engine/fx/padfx.test.ts` "Chorus, Flanger, Phaser and Comb Filter change the signal and keep its level"; `src/engine/fx/padfx.test.ts` "Ring Mod moves a tone to sidebands"; `src/engine/fx/padfx.test.ts` "LoFi reduces distinct sample values and holds samples"; `src/engine/fx/padfx.test.ts` "Color modes each change the sound"; `src/engine/fx/padfx.test.ts` "Granulator replays grains from the past"; `src/engine/fx/padfx.test.ts` "Beat Repeat loops one division; Reverse plays it backwards"; `src/engine/fx/padfx.test.ts` "Rev Stepper alternates forward and reverse slices"; `src/engine/fx/padfx.test.ts` "Delay echoes at the set time; Ping-Pong alternates sides"; `src/engine/fx/padfx.test.ts` "Reverb leaves a tail, longer with more Decay"; smoke `padFx` |
| E3 | K1-K3 parameters per the guide's Pad FX table | p.47 | **done** | `src/engine/fx/padfx.test.ts` "16 effects with the guide's names"; smoke `padFx` |
| E4 | Pressure = amount | p.47 | **approximated**: the mouse's height on the pad and a vertical drag set pressure; a key press is full pressure | `src/engine/fx/padfx.test.ts` "pressure scales the amount"; `src/engine/fx/padfx.test.ts` "LP, HP and BP filters move band energy; pressure drives the cutoff"; `src/engine/fx/padfx.test.ts` "pressure back up after resting at zero brings the effect back"; `src/engine/fx/padfx.test.ts` "zero pressure is bit-identical"; smoke `padFx`; smoke `mouse` |
| E5 | B1 Latch | p.47 | **approximated**: B1 latches every effect engaged while it is on; a tap on a latched pad releases it and B1 again releases all (not per pad) | `src/engine/fx/padfx.test.ts` "latch holds effects after release; turning it off releases them"; smoke `padFx` |
| E6 | At most 4 at once; oldest bypassed; re-engages when newer ones are released | p.47 | **done** | `src/engine/fx/padfx.test.ts` "at most four at once: a fifth bypasses the oldest, which returns on release"; `src/engine/fx/padfx.test.ts` "a bypassed effect is not heard"; smoke `padFx` |
| E7 | SHIFT+PAD FX opens Flex Beat | p.50 | **done** | smoke `flex` |
| E8 | Pad 1 Empty (default when Flex Beat is entered) | p.50 | **done** | `src/engine/fx/flexbeat.test.ts` "pad 1 Empty and fifteen effects"; `src/engine/fx/flexbeat.test.ts` "Empty is bit-identical"; `src/ui/worker-ui.test.ts` "worker: Flex Beat starts on PAD 1 (Empty) each time it is entered"; smoke `flex` |
| E9 | Pads 2-16: 15 time effects on the whole sequence | p.50 | **approximated**: the guide names none of the 15 effects; the set (chops, stutters, reverse, tape stop, half/double time, gates) is our choice | `src/engine/fx/flexbeat.test.ts` "every effect changes the signal and stays finite"; `src/engine/fx/flexbeat.test.ts` "Stutter 16th repeats one 16th"; `src/engine/fx/flexbeat.test.ts` "Reverse Bar plays the bar before the trigger backwards"; `src/engine/fx/flexbeat.test.ts` "Tape Stop slows the pitch down"; `src/engine/fx/flexbeat.test.ts` "Gate 16ths silences the closed steps"; `src/engine/fx/flexbeat.test.ts` "Half Time plays each 8th twice"; `src/engine/fx/flexbeat.test.ts` "Double Time plays the previous bar at twice the speed"; smoke `flex` |
| E10 | K1 One Shot / Loop | p.50 | **done** | `src/engine/fx/flexbeat.test.ts` "One Shot returns to Empty and then leaves the signal alone"; `src/engine/fx/flexbeat.test.ts` "Loop keeps repeating until Empty is chosen"; smoke `flex` |
| E11 | K3 Mix 0-100 % | p.50 | **done** | `src/engine/fx/flexbeat.test.ts` "Mix 0 is bit-identical with an effect running"; `src/ui/controls.test.ts` "Compressor K2 sets Release; Flex Beat K3 sets Mix" |
| E12 | B3 Quantize | p.50 | **approximated**: "nearest time division" is fixed at a 16th | `src/engine/fx/flexbeat.test.ts` "Quantize starts the effect on the nearest 16th"; smoke `flex` |
| E13 | KNOB FX engages / disengages the effect | p.51 | **approximated**: KNOB FX opens the Knob FX page and stays on it instead of briefly showing the effect | `src/engine/fx/knobfx.test.ts` "off or bypassed is bit-identical for every effect"; smoke `knobFx` |
| E14 | All 26 guide effects (28 entries: 3 reverbs) | p.52 | **done** | `src/engine/fx/knobfx.test.ts` "every effect in the guide's list, with metadata for six knobs"; `src/engine/fx/knobfx.test.ts` "Delay echoes at the free time and at the synced division"; `src/engine/fx/knobfx.test.ts` "Diff Delay smears the echo"; `src/engine/fx/knobfx.test.ts` "Tape Delay echoes near the synced time and wobbles"; `src/engine/fx/knobfx.test.ts` "Sample Delay shifts each side"; `src/engine/fx/knobfx.test.ts` "reverbs ring after the input stops; +inf freezes the tail"; `src/engine/fx/knobfx.test.ts` "HP, LP and BP filters move band energy"; `src/engine/fx/knobfx.test.ts` "Bus Compressor lowers the crest factor; Output adds gain"; `src/engine/fx/knobfx.test.ts` "Limiter raises the level and never passes the ceiling"; `src/engine/fx/knobfx.test.ts` "Pumper ducks on every division, in time with the transport"; `src/engine/fx/knobfx.test.ts` "Transient boosts or softens attacks"; `src/engine/fx/knobfx.test.ts` "Noise Gate closes below the threshold"; `src/engine/fx/knobfx.test.ts` "Amp Sim, Tube Drive and Soft Clipper add harmonics"; `src/engine/fx/knobfx.test.ts` "modulation effects change the signal; voices and models matter"; `src/engine/fx/knobfx.test.ts` "Auto-Pan moves the signal between sides"; `src/engine/fx/knobfx.test.ts` "emulators: Vintage reduces resolution, Vinyl and Tape add noise"; `src/ui/worker-ui.test.ts` "worker: FX SELECT loads a Knob FX and the engine echoes it"; smoke `knobLoad` |
| E15 | K1-K3 parameters per the guide's table | p.51 | **done** | `src/engine/fx/knobfx.test.ts` "every effect in the guide's list, with metadata for six knobs"; smoke `knobFx` |
| E16 | SHIFT+K1-K3 parameters | p.51 | **done** | `src/engine/fx/knobfx.test.ts` "Delay echoes at the free time and at the synced division"; smoke `knobLoad` |
| E17 | FX SELECT (SHIFT+KNOB FX) lists effects; encoder or -/+ browse, push loads | p.51 | **done** | `src/ui/controls.test.ts` "FX SELECT: -/+ browse the effect list"; `src/ui/worker-ui.test.ts` "worker: FX SELECT loads a Knob FX and the engine echoes it"; smoke `knobLoad` |
| E18 | Pads choose which pads feed Knob FX (on the settings page) | p.51 | **done** | `src/engine/fx/knobfx.test.ts` "a pad outside the mask is bit-identical with the effect on and off"; smoke `knobFx` |
| E19 | B2 All Pads | p.51 | **approximated**: a second B2 turns every pad off again | `src/engine/fx/knobfx.test.ts` "B2 all pads, B3 bypass"; `src/ui/controls.test.ts` "Knob FX: B2 puts every pad through the effect, B3 bypasses it" |
| E20 | B3 Bypass | p.51 | **done** | `src/engine/fx/knobfx.test.ts` "B2 all pads, B3 bypass"; `src/engine/fx/knobfx.test.ts` "off or bypassed is bit-identical for every effect"; `src/ui/controls.test.ts` "Knob FX: B2 puts every pad through the effect, B3 bypasses it" |
| E21 | K1-K3 control only the effect while Knob FX is on | p.51 | **done** | smoke `knobFx` |
| E22 | SHIFT+PAD 5 opens Compressor | p.56 | **done** | smoke `placeholders`; smoke `compressor` |
| E23 | K1 Attack 0.100-150 ms | p.56 | **done** | `src/engine/fx/padfx.test.ts` "In Boost drives it harder; Attack lets transients through" |
| E24 | K2 Release 3.0-300 ms | p.56 | **done** | `src/ui/controls.test.ts` "Compressor K2 sets Release; Flex Beat K3 sets Mix"; `src/engine/fx/padfx.test.ts` "Release sets how fast the level comes back after a loud passage" |
| E25 | K3 Amount (threshold + ratio) | p.56 | **done** | `src/engine/fx/padfx.test.ts` "Amount reduces the crest factor, with make-up gain"; smoke `compressor` |
| E26 | SHIFT+K3 In Boost | p.56 | **done** | `src/engine/fx/padfx.test.ts` "In Boost drives it harder; Attack lets transients through"; smoke `compressor` |
| E27 | B1 Color | p.56 | **done** | `src/engine/fx/padfx.test.ts` "Color adds low end and changes the sound"; smoke `compressor` |
| E28 | B3 Bypass / engage | p.56 | **done** | `src/engine/fx/padfx.test.ts` "bypassed, and engaged at zero amount, are bit-identical"; `src/engine/fx/index.test.ts` "comp.set engages the master compressor"; smoke `compressor` |
| E29 | Automatic make-up gain | p.56 | **done** | `src/engine/fx/padfx.test.ts` "Amount reduces the crest factor, with make-up gain" |

### Project and browser

| ID | Behaviour | Guide | Status | Proved by |
| --- | --- | --- | --- | --- |
| J1 | Auto-save in the background | p.62 | **done** | `src/projects.test.ts` "auto-save writes after a quiet tick, during long edits at most every maxDelay, and on flush"; `src/projects.test.ts` "auto-save errors go to onError and the change is tried again" |
| J2 | SHIFT+PAD 16 opens the Project menu | p.62 | **done** | smoke `projectMenu` |
| J3 | Load > Demos | p.62 | **done** | `src/projects.test.ts` "the shipped demo and kits load, with every sample present"; `src/projects.test.ts` "startup prefers the last-opened project, then the most recent, then a demo"; smoke `content` |
| J4 | Load > Kits: push = kit with sequences, B3 = samples only | p.62 | **done** | `src/projects.test.ts` "a kit loads with its sequences, or only its pads and samples into the project"; smoke `content` |
| J5 | Load > User | p.62 | **done** | smoke `roundTrip` |
| J6 | Save Project with a typed name | p.62 | **done** | `src/projects.test.ts` "safeName keeps letters, digits, space, - _ . and drops leading dots"; smoke `nameEntry`; smoke `projectMenu` |
| J7 | New Project behind B3 confirm / B1 cancel (an encoder push does not confirm) | p.63 | **done** | smoke `projectMenu`; `src/ui/guide.test.ts` "New Project: a second push does not clear the project, only B3 does; the menu reopens at Load Project" |
| J8 | Projects in projects/<name>/project.json beside their samples | p.62 | **done** | `src/projects.test.ts` "Save copies outside samples beside the project and stores them relative to it"; `src/projects.test.ts` "layout: defaults under the app root, env overrides"; smoke `projectMenu` |
| J9 | Old state.json imported once as the current project | — | **done** | `src/projects.test.ts` "first run imports state.json once, leaves it in place, and remembers it"; `src/projects.test.ts` "a version 2 state.json migrates on import"; `src/projects.test.ts` "the imported project survives the working project being replaced (a demo, New Project)"; `src/projects.test.ts` "an unsaved working project reopens without a pointer and blocks a second import"; `src/projects.test.ts` "an override file is the only thing read and nothing is imported" |
| J10 | SAMPLE SELECT opens the browser with folders | p.36 | **done** | smoke `browser` |
| J11 | ENCODER browses; push opens a folder / loads a file | p.36 | **done** | smoke `browser`; smoke `bigFolder`; smoke `userTree` |
| J12 | -/+ browse the list | p.36 | **done** | smoke `extras` |
| J13 | B1 Back | p.36 | **done** | smoke `folderNav` |
| J14 | B2 switches built-in samples/ and the user tree | p.36 | **approximated**: B2 switches the built-in samples/ tree and a USER tree (project samples, the user sample folder, saved projects) in place of internal/microSD | smoke `userTree`; smoke `folderNav` |
| J15 | B3 auto-preview on/off | p.36 | **done** | smoke `preview` |
| J16 | SHIFT+SAMPLE SELECT saves a sample under a name | p.36 | **done** | `src/sampleedit.test.ts` "saveSample writes a new 24-bit WAV and never replaces a file"; smoke `saveSample` |
| J17 | SHIFT+PAD 8 MIDI Config shows takeover settings | p.60 | **approximated**: only the three Takeover settings and the two resets; the MIDI port, channel, sync and CV rows are left out | smoke `takeover` |
| J18 | Takeover modes Pickup / Scaled / Instant with the guide's defaults | p.61 | **done** | `src/ui/takeover.test.ts` "Scaled: after keys moved the value, the drag closes the gap and meets it at the end of travel"; `src/ui/takeover.test.ts` "Instant: the value jumps to the control"; `src/ui/takeover.test.ts` "takeover modes: fader, parameters, and Knob FX while it is on"; `src/model.test.ts` "defaults follow the guide"; `src/ui/takeover.test.ts` "Scaled on a stepped parameter still moves with small drags"; smoke `takeover`; smoke `scaledTakeover`; smoke `faderTakeover` |
| J19 | Reset Settings with B3 YES / B1 NO | p.61 | **approximated**: resets the takeover settings, the input device and the intro, not a full device reset and restart | `src/ui/controls.test.ts` "MIDI Config: B1 NO keeps the settings"; smoke `resets` |
| J20 | Reset Data with B3 YES / B1 NO | p.61 | **approximated**: deletes only the files the app wrote (projects, takes, the old state.json) and starts a fresh unsaved project; samples/, content/ and the user sample folder are never touched | `src/projects.test.ts` "resetData: the app's files go, everything else stays"; `src/projects.test.ts` "resetData refuses home, the app root, shipped trees and anything holding them"; smoke `resets` |
