# The recorded demo: drives the app under VHS and checks the result.

set working-directory := '..'

# Record, mux the captured sound, run the checks
[private]
default: record

# Show available demo commands
help:
    @just --list --unsorted --justfile {{source_file()}}

# Record demos/term-mpc.mp4 and .gif (needs vhs, ffmpeg, JetBrainsMono Nerd Font)
record:
    npm run demo

# Record a first song from an empty project by following the in-app guide, and check it
song:
    npm run demo:song

# Open the last recording
open:
    open demos/term-mpc.mp4
