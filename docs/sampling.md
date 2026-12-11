# Sampling

Record from a microphone, an audio interface, system audio or term-mpc's own
output, straight onto a pad. Lesson 4, [Sample a sound](lessons/04-sampling.md), walks it.

## Record a take

Open SAMPLE RECORD (`f9`). **Tap a pad to start recording into it, tap it
again to stop.**

- STOP also stops, and keeps you in Sample Record.
- SAMPLE RECORD stops and returns to Sample Mode with the take selected.
- Tapping other pads while recording drops chop points.

The engine does the recording, so a take lines up with what you hear. Each
take is saved as a 24-bit WAV in the project's `samples/` folder.

| Control | What it sets |
| --- | --- |
| K1 Source | an input device, the system-audio shortcut, or **Resample** (the engine's own output) |
| K2 Rec Length | `FREE` (up to 30 s) or `SEQ` (one pass of the current sequence; waits for the loop's end if playing) |
| K3 Threshold | −96 to 0 dB. Recording starts when the input crosses it; the corner icon lights while above. −96 starts at once |
| B1 Monitor | Off, Auto or On |
| SHIFT+SAMPLE REC (Recall) | puts the last 25 s of the source on the next free pad |

Recall only has audio from a device while it is being listened to: with
Sample Record or Input Config open, Monitor On, or a take running.

**No microphone?** SHIFT+pad 11 (`E`) is Resample: it renders the current
sequence offline onto the pad you choose.

## Choose the input

Nothing is recorded until an input is chosen. The choice is saved with the
app settings.

- `ctrl+d` lists the inputs (`[index] name`): arrows move, `enter` chooses.
- Turning K1 also chooses, but it opens each device it passes.
- `TERM_MPC_INPUT` (or `audio.input` in the [config file](configuration.md))
  chooses at launch: a device name (`TERM_MPC_INPUT='BlackHole 16ch'`),
  `default` for the system's default input, or an index (`:3`). A name that
  is not listed is reported on the status line and nothing is opened.

If the chosen device is gone, nothing else is opened in its place, even if
another device now has its index. Sample Record says `input … is not
connected` and `ctrl+t` says `no input device named …`.

## Test the input

`ctrl+t` plays a sound and listens on the chosen device, then reports the
level: `input test OK … heard it` or `SILENT …`. Use it before recording.

## How each platform captures

- **macOS:** the CoreAudio helper (`native/capture.c`, built on first use)
  opens the device by name at its native rate and uses channels 1 and 2 (a
  mono device plays on both sides). If the helper cannot be built or fails to
  start, `ffmpeg` takes over, but only if a fresh listing still shows the
  same name at the same index. macOS asks for microphone permission the
  first time.
- **Linux:** the inputs are the pulse sources (`pactl list short sources`;
  PipeWire's pulse server works), captured through `ffmpeg`. The system-audio
  shortcut is the monitor of the default output (`<sink>.monitor`), so no
  loopback driver is needed. Not yet tried on real hardware.

## Recording system audio on macOS

If your output goes straight to your speakers, no loopback device carries any
audio, so recording BlackHole, eqMac or Background Music gives silence. Route
the output through the loopback first:

- in **Audio MIDI Setup**, create a **Multi-Output Device** (BlackHole 16ch
  plus your speakers) and select it, or
- run **eqMac** or **Background Music**.

Then pick that device; `ctrl+t` should hear it.

Tip: pick a real audio interface over a display or voice mic. Those are
processed and tend to sound dull.

The automated check of the capture path, `just test input`, is described in
[development](development.md#the-input-test).
