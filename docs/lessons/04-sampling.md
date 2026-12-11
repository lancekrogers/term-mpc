# Lesson 4: Sample a sound

**You will learn:** SAMPLE REC, the input, threshold, trim, save.

Record a sound of your own onto a pad (a clap, your voice, a tap on the desk), cut the silence off it and save it as a WAV file under a name you choose.

You need an input: the Mac's built-in microphone, a USB microphone, or an audio interface with a microphone or instrument plugged in. macOS asks for microphone permission the first time. No input at hand? The recording step can be skipped with `ctrl+n`, or done with the RESAMPLE source, which records term-mpc's own sound while you tap pads. To trim and save without a take, load any sound onto the pad with `;` first.

In the app: `ctrl+g`, pick **4 Sample a sound** and press `enter`. The panel shows one step at a time and moves on when the app shows you did it. `ctrl+n` skips a step, `ctrl+b` goes back one.

## Steps

### 1. Open SAMPLE REC (SAMPLE REC)

Sampling means recording a sound onto a pad. SAMPLE REC is the screen for it.

Keys: `^E (or F9) opens SAMPLE REC`

### 2. Pick the input (SAMPLE REC)

The source is where sound comes from: a microphone, an audio interface, system audio or RESAMPLE (this app).

Keys: `y/h K1 picks the SOURCE · ^D lists inputs · ^T tests it`

### 3. Set the threshold (SAMPLE REC)

Recording waits until the sound is louder than the threshold, so the take starts right on your sound. Try −40 dB.

Keys: `i/k K3 sets the THRESHOLD: about −40 dB (−96 starts at once)`

### 4. Record a take (SAMPLE REC)

Tap a pad to arm it, make your sound, tap it again to stop. The recording (a take) lands on that pad.

Keys: `z arms pad 1 · make your sound · z stops · no input? ^N skips`

### 5. Trim the take (SAMPLE)

Trimming cuts silence or noise off the ends. In SAMPLE, on the take's pad, K1 moves the start and K2 the end.

Keys: `^A SAMPLE · z selects the take · y/h START · u/j END`

### 6. Name and save it (SAMPLE)

SAVE SAMPLE writes the trimmed sound to a WAV file with a name you type, ready to load in any project.

Keys: `: SAVE SAMPLE (SHIFT+SAMPLE SELECT) · type a name · ⏎`

## When it is done

Your own sound is on a pad and saved as a WAV under your name.

Previous: [Chop a loop](03-chop.md) · [All lessons](README.md) · Next: [Shape a sound](05-shape.md)
