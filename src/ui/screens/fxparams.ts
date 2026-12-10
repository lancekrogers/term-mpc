// Effect pages drawn from the parameter metadata in engine/fx: one knob
// builder and one parameter table serve every effect.
import { drawBox, text, type Frame, type Rect } from "tui";
import { choiceIndex, formatParam, KNOBS, type EffectSpec, type ParamSpec } from "../../engine/fx/index.ts";
import { C, type State, clamp } from "../state.ts";
import type { KnobDef } from "./types.ts";

/** Fine step of a continuous parameter per key press or wheel notch. */
const STEP = 0.01;

/** How many detents a parameter has right now (synced lists included); 0 = continuous. */
function detents(spec: ParamSpec, all: readonly number[]): number {
  if (spec.sync && (all[spec.sync.param] ?? 0) >= 0.5) return spec.sync.choices.length;
  return spec.choices?.length ?? 0;
}

function snap(spec: ParamSpec, all: readonly number[], v: number): number {
  const n = detents(spec, all);
  return n > 1 ? choiceIndex(clamp(v, 0, 1), n) / (n - 1) : clamp(v, 0, 1);
}

/**
 * A knob for one effect parameter. `all` is the effect's normalised values
 * (for Sync-dependent ranges); `put` stores and sends a new value.
 */
export function paramKnob(state: State, spec: ParamSpec, all: readonly number[], index: number, put: (v: number) => void): KnobDef {
  const norm = all[index] ?? spec.default;
  const show = (v: number) => {
    const next = all.slice();
    next[index] = v;
    state.status = `${spec.label} ${formatParam(spec, v, next)}`;
  };
  return {
    label: spec.label,
    display: formatParam(spec, norm, all),
    meter: norm,
    apply: (dir) => {
      const n = detents(spec, all);
      const v = n > 1 ? clamp(choiceIndex(norm, n) + dir, 0, n - 1) / (n - 1) : clamp(norm + dir * STEP, 0, 1);
      put(v);
      show(v);
    },
    set: (v) => {
      const s = snap(spec, all, v);
      put(s);
      show(s);
    },
  };
}

/** K1-K3 (or SHIFT+K1-K3 with `shift`) of an effect; null where the effect has no parameter. */
export function effectKnobs(state: State, spec: EffectSpec, all: readonly number[], shift: boolean, put: (index: number, v: number) => void): (KnobDef | null)[] {
  return [0, 1, 2].map((k) => {
    const index = shift ? k + 3 : k;
    const p = spec.params[index];
    return p ? paramKnob(state, p, all, index, (v) => put(index, v)) : null;
  });
}

export function fxBox(frame: Frame, rect: Rect, title: string): Rect {
  return drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style({ fg: C.line }),
    title: ` ${title} `,
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
}

/** A bar of `width` cells filled to `v` (0..1). */
export function bar(v: number, width: number): string {
  const n = Math.round(clamp(v, 0, 1) * width);
  return "█".repeat(n) + "░".repeat(Math.max(0, width - n));
}

/**
 * The effect's parameters, one per line ("K1  Rate  0.40 Hz  ███░░"), from
 * row `y`. Two columns when there is room for six. Returns the next free row.
 */
export function drawParams(frame: Frame, inside: Rect, y: number, spec: EffectSpec, all: readonly number[], selected = -1): number {
  const rows = spec.params.map((p, i) => (p ? { i, p } : null)).filter((r): r is { i: number; p: ParamSpec } => r !== null);
  const twoCols = rows.length > 3 && inside.columns >= 64 && inside.y + inside.rows - y < rows.length;
  const colW = twoCols ? Math.floor((inside.columns - 2) / 2) : inside.columns - 2;
  const barW = Math.max(0, Math.min(10, colW - 36));
  let maxY = y;
  rows.forEach((r, n) => {
    const col = twoCols ? (r.i >= 3 ? 1 : 0) : 0;
    const row = twoCols ? y + (r.i % 3) : y + n;
    if (row >= inside.y + inside.rows) return;
    const x = inside.x + 1 + col * colW;
    const knob = KNOBS[r.i].padEnd(9);
    const value = formatParam(r.p, all[r.i] ?? r.p.default, all);
    const line = `${knob}${r.p.label.padEnd(13)}${value.padEnd(12)}`;
    const on = r.i === selected;
    text(frame, x, row, line, { fg: on ? C.selected : C.text, bold: on }, { x, y: row, columns: colW, rows: 1 });
    if (barW > 2) text(frame, x + line.length, row, bar(all[r.i] ?? 0, barW), { fg: C.muted }, { x, y: row, columns: colW, rows: 1 });
    maxY = Math.max(maxY, row + 1);
  });
  return maxY;
}
