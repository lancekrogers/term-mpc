# Term-MPC

Terminal MPC-style sample device — a TUI sampler/sequencer with 16 pads, waveform view, sample and sequence record, FX knobs, and bank switching.

## Features

- 16-pad grid (4x4 or 16 pads) with per-pad labels and colors.
- Live waveform and spectrum visualizer with loop markers.
- Sample recording/playback (one-press play, hold to mute/trim).
- Sequence/arranger (linear song layout, chord grid).
- FX knobs K1-K3 controlling trim, tune, filter.
- Pad FX, Flex Beat, Knob FX, Compressor modes.
- Bank switching (Shift+Bank A/B/C).
- Undo/redo history.
- Tap tempo metronome.

## Reference Documents

- Per-device feature breakdown: `workflow/explore/explore-vercel-tui-library/SAMPLER-RESEARCH.md`
- Unified feature matrix and prioritized feature list: `workflow/explore/explore-vercel-tui-library/RESEARCH.md`

## Notes

This is a minimal scaffold. The audio backend (sample triggering) is the main unknown; a 4-pad one-shot player spike is planned first.
