# Audio

One resident engine renders every voice, effect and the sequencer itself, so
a hit never starts a process. This page covers how sound gets out, and the
variables that change it.

## The engine

It runs at 44.1 kHz in a worker thread and renders:

- every voice, with its envelopes, filter and time-stretch
- the sequencer, the metronome and Note Repeat
- Pad FX, Flex Beat, Knob FX and the compressor
- a master limiter: transparent up to 0 dBFS, an over is pulled down to
  −1 dBFS at once and the gain recovers over about 80 ms. It acts live and on
  the song mixdown.

The engine also records samples and does offline rendering (Resample, song
export). The main thread only posts hits and edits to it.

## Where the sound goes

Output goes to the first sink that works. The help page (`?`) names the sink
in use.

| | macOS | Linux (not yet heard on real hardware) |
| --- | --- | --- |
| 1 | the native CoreAudio helper (`native/sink.c`, built with `cc` on first use) | `pw-cat` (PipeWire), raw s16le 44.1 kHz stereo with a 30 ms latency request |
| 2 | `ffmpeg`'s audiotoolbox output | `pacat`, then `paplay`, with `--latency-msec=30` |
| 3 | a null sink that discards audio | `ffmpeg`'s pulse output, then its alsa output (`default`) |
| 4 | | `aplay` |
| 5 | | a null sink |

A helper named by `TERM_MPC_SINK_BIN` is still tried first on Linux. The
Linux sinks report no consumed-frame count, so the engine paces them by the
clock, as it does the ffmpeg sink on macOS.

**Fallback.** If the engine cannot start, or no real sink opens, each hit
runs its own player process: `afplay` on macOS; on Linux an
`afplay`-compatible command on `PATH`, else `pw-cat`, `paplay` or `aplay`.
That plays plain one-shots without effects or live tone controls (`aplay`
without level either). With no player at all, the status line names what to
install. The help page says when the fallback is in use.

## No stray processes

Every child process is tracked in `src/proc.ts`: at most 64 at a time,
wedged ones are killed, and quit, a crash or any termination signal kills the
rest. SIGKILL runs nothing in the app, so the helpers watch for it
themselves: both exit when their stdin closes. `npm run test:pty` checks that
SIGTERM, `ctrl+c` and SIGKILL leave no sink behind; `just test input` checks
the same for the capture helper. A fallback `afplay` voice is not killed by
SIGKILL; it plays to the end of its sample and exits.

## Variables

| Variable | Default | Effect |
| --- | --- | --- |
| `TERM_MPC_SINK` (`audio.sink`) | `auto` | `native`, `ffmpeg` or `null` to force a sink (on Linux also `pw-cat`, `pacat`, `paplay`, `ffmpeg-pulse`, `ffmpeg-alsa`, `aplay`; there `ffmpeg` means pulse then alsa); `file:<path>` writes the stream to a file (s16le, 44.1 kHz stereo, paced by the clock) with its start time in `<path>.json` |
| `TERM_MPC_SINK_BIN` | | an already-built helper to use instead of compiling one |
| `TERM_MPC_CACHE_DIR` (`cacheDir`) | `~/Library/Caches/term-mpc`; Linux `$XDG_CACHE_HOME/term-mpc` or `~/.cache/term-mpc` | where the compiled helpers are kept |
| `TERM_MPC_SINK_LATENCY_MS` (`audio.latencyMs`) | `30` | the buffer the Linux players are asked for |
| `TERM_MPC_LEAD_FRAMES` (`audio.leadFrames`) | `1024` | frames queued ahead of the device (latency vs dropouts) |
| `TERM_MPC_PACTL` | on `PATH` | the `pactl` that lists Linux input sources |
| `TERM_MPC_PLATFORM` | | `darwin` or `linux` to take that side's audio choices (for tests) |
| `TERM_MPC_ENGINE` | worker | `inline` runs the engine on the main thread |
| `TERM_MPC_FFMPEG` / `TERM_MPC_AFPLAY` | on `PATH` | the tools to run |
| `TERM_MPC_INPUT` (`audio.input`) | | choose the input at launch: a device name, `default`, or an index (`:3`; on Linux a `pactl` source index) |
| `TERM_MPC_CAPTURE` / `TERM_MPC_CAPTURE_BIN` | | `ffmpeg` captures through ffmpeg instead of the macOS helper; `_BIN` names an already-built helper |
| `TERM_MPC_CAPTURE_MAX_SEC` | | stops an input stream after this many seconds (for tests) |
| `TERM_MPC_SINK_FILE_MAX_SEC` | `3600` | a `file:` sink stops writing after this much audio (the clock keeps running) |
| `TERM_MPC_MAX_REC_SEC` | `30` | the Free recording cap |
| `TERM_MPC_MAX_PROCS`, `TERM_MPC_STUCK_MS` | `64`, `3000` | child-process cap and the wedge watchdog (ms past a child's expected end) |

## Listening checks

The automated checks use the null sink, synthetic input and a headless
terminal, so what things sound like is unverified until someone listens. The
macOS steps are in [PARITY.md](../PARITY.md#needs-a-listening-check):
latency, effect tone, time-stretch, live input and key release.

Linux has not been heard at all. To check it, run `just doctor`, then
`npm start`:

- The help page (`?`) names the sink: expect `pw-cat sink`. Pads sound, and a
  held Note On pad stops on release.
- Latency and drift: play a pattern for ten minutes; the pads should not
  drift late or start crackling. Try `TERM_MPC_SINK_LATENCY_MS` 20 and 60.
- Force each sink in turn with `TERM_MPC_SINK=pacat`, `paplay`,
  `ffmpeg-pulse`, `ffmpeg-alsa`, `aplay` and listen to each.
- Input: SHIFT+SAMPLE lists the `pactl` sources. Record from the microphone,
  and from SYSTEM AUDIO (the default output's monitor) while something plays;
  `ctrl+t` should hear both.
- Quit with `ctrl+c` and check no `pw-cat`, `pacat` or `ffmpeg` is left
  (`pgrep -a pw-cat`).
