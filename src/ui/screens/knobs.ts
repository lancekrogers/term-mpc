// Knob definitions shared by several screens.
import { type Pad } from "../../model.ts";
import { type State, clamp, cutoffText, dbFromMeter, dbMeter, dbText, semiText, stepDb } from "../state.ts";
import type { KnobDef } from "./types.ts";

export function volumeKnob(state: State, pad: Pad): KnobDef {
  return {
    label: "LEVEL",
    display: dbText(pad.volumeDb),
    meter: dbMeter(pad.volumeDb),
    apply: (d) => {
      pad.volumeDb = stepDb(pad.volumeDb, d);
      state.status = `level ${dbText(pad.volumeDb)}`;
    },
    set: (v) => {
      pad.volumeDb = dbFromMeter(v);
    },
  };
}

export function tuneKnob(state: State, pad: Pad): KnobDef {
  return {
    label: "TUNE",
    display: semiText(pad),
    meter: (pad.semi + 24) / 48,
    apply: (d) => {
      pad.semi = clamp(pad.semi + d, -24, 24);
      state.status = `tune ${semiText(pad)}`;
    },
    set: (v) => {
      pad.semi = Math.round(clamp(v, 0, 1) * 48 - 24);
    },
  };
}

export function filterKnob(state: State, p: Pad): KnobDef {
  return {
    label: "FILTER",
    display: cutoffText(p),
    meter: p.filterType === "off" ? 1 : p.cutoff / 127,
    apply: (d) => {
      const from = p.filterType === "off" ? 127 : p.cutoff;
      setFilter(p, from + d * 4);
      state.status = `filter ${p.filterType === "off" ? "open" : `${cutoffText(p)}Hz`}`;
    },
    set: (v) => setFilter(p, v * 127),
  };
}

export function swingKnob(state: State): KnobDef {
  const proj = state.project;
  return {
    label: "SWING",
    display: `${proj.rtSwing}%`,
    meter: (proj.rtSwing - 50) / 25,
    apply: (d) => {
      proj.rtSwing = clamp(proj.rtSwing + d * 5, 50, 75);
      state.status = `swing ${proj.rtSwing}%`;
    },
    set: (v) => {
      proj.rtSwing = Math.round(50 + clamp(v, 0, 1) * 25);
    },
  };
}

/** The FX page's single low-pass knob: fully open turns the filter off. */
export function setFilter(pad: Pad, cutoff: number): void {
  const c = Math.round(clamp(cutoff, 0, 127));
  if (c >= 127) {
    pad.cutoff = 127;
    if (pad.filterType === "lpf2") pad.filterType = "off";
    return;
  }
  pad.cutoff = c;
  if (pad.filterType === "off") pad.filterType = "lpf2";
}
