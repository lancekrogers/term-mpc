import { stepBars, type Pad } from "../model.ts";
import { setBpm, setLength } from "./edit.ts";
import { computeSlices } from "./screens/chop.ts";
import { seqSeconds } from "./screens/record.ts";
import { REGION_COUNTS, type State, clamp, clampI, curSequence, cutoffText, dbFromMeter, dbMeter, dbText, padAt, pct, semiText, sixteenOn, stepDb } from "./state.ts";

export function adjustKnob(state: State, dir: number): void {
  const pages = knobPages(state);
  const page = pages[Math.min(state.knobPage, pages.length - 1)];
  if (!page || page.knobs.length === 0) return;
  const knob = page.knobs[Math.min(state.knobSel, page.knobs.length - 1)];
  knob.apply(dir);
}

// ---------------------------------------------------------------------------
// Knob pages (K1-K3 are page-dependent, like the hardware's function pages)
// ---------------------------------------------------------------------------

export interface KnobDef {
  label: string;
  display: string;
  /** 0..1 for the slider position. */
  meter: number;
  apply: (dir: number) => void;
  /** Set from a 0..1 slider drag, when the value is continuous. */
  set?: (v: number) => void;
}
export interface KnobPage {
  title: string;
  knobs: KnobDef[];
}

export function knobPages(state: State): KnobPage[] {
  const p = padAt(state, state.cursor);
  const proj = state.project;
  const volumeKnob = (pad: Pad): KnobDef => ({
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
  });
  const tuneKnob = (pad: Pad): KnobDef => ({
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
  });
  if (sixteenOn(state)) {
    const six = proj.sixteenLevels;
    const src = proj.pads[six.pad];
    return [
      {
        title: "16 LEVELS",
        knobs: [
          {
            label: "TYPE",
            display: six.type.toUpperCase(),
            meter: six.type === "velocity" ? 0 : six.type === "filter" ? 0.5 : 1,
            apply: (d) => {
              const order = ["velocity", "filter", "tune"] as const;
              six.type = order[clampI(order.indexOf(six.type) + (d > 0 ? 1 : -1), order.length - 1)];
              state.status = `16 levels type: ${six.type}`;
            },
          },
          volumeKnob(src),
          tuneKnob(src),
        ],
      },
    ];
  }
  if (state.mode === "chop") {
    if (state.slices.length < 2) computeSlices(state);
    const src = padAt(state, state.chopSource);
    return [
      {
        title: "CHOP",
        knobs: [
          {
            label: "TYPE",
            display: state.chopType === "regions" ? "REGIONS" : "THRESH",
            meter: state.chopType === "regions" ? 0.5 : 0.8,
            apply: () => {
              state.chopType = state.chopType === "regions" ? "threshold" : "regions";
              computeSlices(state);
              state.status = `chop type: ${state.chopType}`;
            },
          },
          {
            label: state.chopType === "regions" ? "AMOUNT" : "THRSH",
            display: state.chopType === "regions" ? `${state.regions} slices` : `${Math.round(state.threshold * 100)}%`,
            meter:
              state.chopType === "regions"
                ? REGION_COUNTS.indexOf(state.regions) / Math.max(1, REGION_COUNTS.length - 1)
                : state.threshold,
            apply: (d) => {
              if (state.chopType === "regions") {
                const i = clampI(REGION_COUNTS.indexOf(state.regions) + (d > 0 ? 1 : -1), REGION_COUNTS.length - 1);
                state.regions = REGION_COUNTS[i];
              } else {
                state.threshold = clamp(state.threshold + d * 0.1, 0.05, 0.95);
              }
              computeSlices(state);
              state.status = `chop: ${state.slices.length - 1} slices`;
            },
          },
          tuneKnob(src),
        ],
      },
    ];
  }
  if (state.mode === "seq") {
    return [
      {
        title: "SEQ",
        knobs: [
          {
            label: "BPM",
            display: proj.bpm.toFixed(0),
            meter: clamp((proj.bpm - 40) / 200, 0, 1),
            apply: (d) => {
              setBpm(state, proj.bpm + d);
              state.status = `BPM ${proj.bpm}`;
            },
            set: (v) => setBpm(state, 40 + v * 200),
          },
          {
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
          },
          {
            label: "LENGTH",
            display: `${curSequence(state).bars} bar${curSequence(state).bars === 1 ? "" : "s"}`,
            meter: Math.log2(curSequence(state).bars) / 7,
            apply: (d) => setLength(state, stepBars(curSequence(state).bars, d)),
          },
        ],
      },
    ];
  }
  if (state.mode === "record") {
    const rec = proj.record;
    return [
      {
        title: "RECORD",
        knobs: [
          {
            label: "LENGTH",
            display: rec.length === "free" ? "FREE" : "SEQ",
            meter: rec.length === "free" ? 0.5 : 1,
            apply: () => {
              rec.length = rec.length === "free" ? "seq" : "free";
              state.status = `length: ${rec.length === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE"}`;
            },
          },
        ],
      },
    ];
  }
  if (state.mode === "song") return [];
  // SAMPLE mode: trim page + fx page
  return [
    {
      title: "TRIM",
      knobs: [
        {
          label: "START",
          display: pct(p.start),
          meter: p.start,
          apply: (d) => {
            p.start = clamp(p.start + d * 0.02, 0, p.end - 0.03);
            state.status = `start ${pct(p.start)}`;
          },
          set: (v) => {
            p.start = clamp(v, 0, p.end - 0.03);
          },
        },
        {
          label: "END",
          display: pct(p.end),
          meter: p.end,
          apply: (d) => {
            p.end = clamp(p.end + d * 0.02, p.start + 0.03, 1);
            state.status = `end ${pct(p.end)}`;
          },
          set: (v) => {
            p.end = clamp(v, p.start + 0.03, 1);
          },
        },
        tuneKnob(p),
      ],
    },
    {
      title: "FX",
      knobs: [
        {
          label: "FILTER",
          display: cutoffText(p),
          meter: p.filterType === "off" ? 1 : p.cutoff / 127,
          apply: (d) => {
            const from = p.filterType === "off" ? 127 : p.cutoff;
            setFilter(p, from + d * 4);
            state.status = `filter ${p.filterType === "off" ? "open" : `${cutoffText(p)}Hz`}`;
          },
          set: (v) => setFilter(p, v * 127),
        },
        volumeKnob(p),
        {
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
        },
      ],
    },
  ];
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
