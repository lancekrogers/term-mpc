#!/bin/sh
ok=0
line() { printf '%-10s %s\n' "$1" "$2"; }
. "$(dirname "$0")/platform.sh"
[ -n "$os" ] || { line platform "$(uname -s) — term-mpc runs on macOS and Linux"; ok=1; }
if command -v node >/dev/null; then
  major="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "$major" -ge 24 ]; then line node "$(node -v)"; else line node "$(node -v) — needs 24 or newer"; ok=1; fi
else line node "missing — needs 24 or newer"; ok=1; fi
if [ "$os" = linux ]; then
  player=""
  for p in $linux_outputs; do command -v "$p" >/dev/null && { player="$p"; break; }; done
  if [ -n "$player" ]; then line output "$player ($(command -v "$player"))"; else line output "missing — install pipewire (pw-cat), pulseaudio-utils (pacat) or alsa-utils (aplay)"; fi
  if command -v pactl >/dev/null; then line pactl "found (lists input sources)"; else line pactl "missing — no input devices listed (pulseaudio-utils)"; fi
elif command -v cc >/dev/null; then line cc "found (builds the audio helper on first run)"; else line cc "missing — sound falls back to ffmpeg, then afplay"; fi
if command -v ffmpeg >/dev/null; then line ffmpeg "found"; else line ffmpeg "missing — no sampling or non-WAV import"; fi
if [ -d node_modules/tui ]; then line deps "installed"; else line deps "missing — run: just setup"; ok=1; fi
if command -v term-mpc >/dev/null; then line command "$(command -v term-mpc)"; else line command "not installed — run: just install"; fi
exit $ok
