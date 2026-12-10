# Test recipes. Every one runs on scratch paths with no audio device.

set working-directory := '..'

scratch := env("TERM_MPC_TEST_DIR", "/tmp/term-mpc-test")
# XDG_* keep a real config file out of every run; the cache and afplay are scratch too.
env := "TERM_MPC_STATE=" + scratch + "/state.json TERM_MPC_RECORD_DIR=" + scratch + "/recordings TERM_MPC_PROJECTS_DIR=" + scratch + "/projects TERM_MPC_SAMPLES_DIR=" + scratch + "/samples TERM_MPC_SINK=null XDG_CONFIG_HOME=" + scratch + "/config XDG_DATA_HOME=" + scratch + "/data TERM_MPC_CACHE_DIR=" + scratch + "/cache TERM_MPC_AFPLAY=/usr/bin/true"

# Unit tests, both smoke sizes and the pty lifecycle
[private]
default: all

# Show available test commands
help:
    @just --list --unsorted --justfile {{source_file()}}

# Unit and offline-render tests
unit:
    {{env}} npm test

# Headless run of every screen at a given size
smoke cols="100" rows="40":
    {{env}} TERM_MPC_COLS={{cols}} TERM_MPC_ROWS={{rows}} TERM_MPC_SMOKE=1 node --experimental-strip-types src/app.ts > /dev/null

# Start, signal and quit the real app in a pty
pty:
    {{env}} python3 scripts/lifecycle-pty.py

# Unit, smoke at both layouts, pty
all: unit (smoke "100" "40") (smoke "80" "24") pty
