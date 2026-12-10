// Parameter metadata shared by every effect. The project stores each
// parameter normalised to 0..1; these specs map that to display units so a
// screen can draw any effect page from the table alone.
import type { FxContext } from "../engine.ts";

export const KNOBS = ["K1", "K2", "K3", "SHIFT+K1", "SHIFT+K2", "SHIFT+K3"] as const;
export type Knob = (typeof KNOBS)[number];

export interface ParamSpec {
  label: string;
  /** Display-unit range; for `choices` this is 0..choices.length-1. */
  min: number;
  max: number;
  /** Normalised 0..1. */
  default: number;
  unit: string;
  curve: "linear" | "exp" | "choice";
  decimals: number;
  choices?: readonly string[];
  /** Normalised 0 means -Infinity (shown as "-Inf"). */
  minInf?: boolean;
  /** Normalised 1 means +Infinity (shown as "+inf"). */
  maxInf?: boolean;
  /** While parameter `param` of the same effect is on (>= 0.5), this one picks from `choices`. */
  sync?: { param: number; choices: readonly string[] };
}

export interface EffectSpec {
  name: string;
  /** Indexed like KNOBS; null where the guide lists no parameter. */
  params: (ParamSpec | null)[];
}

export function lin(label: string, min: number, max: number, unit: string, decimals: number, def: number, extra: Partial<ParamSpec> = {}): ParamSpec {
  return { label, min, max, unit, decimals, default: def, curve: "linear", ...extra };
}
export function exp(label: string, min: number, max: number, unit: string, decimals: number, def: number, extra: Partial<ParamSpec> = {}): ParamSpec {
  return { label, min, max, unit, decimals, default: def, curve: "exp", ...extra };
}
export function pct(label: string, def: number): ParamSpec {
  return lin(label, 0, 100, "%", 0, def);
}
export function choice(label: string, choices: readonly string[], defIndex = 0): ParamSpec {
  const n = choices.length;
  return { label, min: 0, max: n - 1, unit: "", decimals: 0, default: n > 1 ? defIndex / (n - 1) : 0, curve: "choice", choices };
}

export function choiceIndex(norm: number, count: number): number {
  if (!(norm > 0) || count <= 1) return 0;
  return Math.min(count - 1, Math.round(norm * (count - 1)));
}

function clamp01(v: number): number {
  return v > 0 ? (v < 1 ? v : 1) : 0;
}

/** Display value (or choice index) of a normalised parameter. */
export function paramValue(spec: ParamSpec, norm: number): number {
  const n = clamp01(norm);
  if (spec.curve === "choice") return choiceIndex(n, spec.choices?.length ?? 1);
  if (spec.minInf && n <= 0) return -Infinity;
  if (spec.maxInf && n >= 1) return Infinity;
  if (spec.curve === "exp") return spec.min * Math.pow(spec.max / spec.min, n);
  return spec.min + (spec.max - spec.min) * n;
}

/** Inverse of `paramValue`. */
export function paramNorm(spec: ParamSpec, value: number): number {
  if (value === -Infinity) return 0;
  if (value === Infinity) return 1;
  if (spec.curve === "choice") {
    const n = spec.choices?.length ?? 1;
    return n > 1 ? clamp01(Math.round(value) / (n - 1)) : 0;
  }
  if (spec.curve === "exp") return clamp01(Math.log(value / spec.min) / Math.log(spec.max / spec.min));
  return clamp01((value - spec.min) / (spec.max - spec.min));
}

/** Text for a parameter, e.g. "1/8T", "250 ms", "+inf s". `all` is the effect's normalised params, for synced ranges. */
export function formatParam(spec: ParamSpec, norm: number, all?: readonly number[]): string {
  if (spec.sync && all && (all[spec.sync.param] ?? 0) >= 0.5) {
    return spec.sync.choices[choiceIndex(norm, spec.sync.choices.length)];
  }
  if (spec.choices) return spec.choices[choiceIndex(norm, spec.choices.length)];
  const v = paramValue(spec, norm);
  if (v === -Infinity) return "-Inf";
  if (v === Infinity) return spec.unit ? `+inf ${spec.unit}` : "+inf";
  if (spec.unit === "ms" && v >= 1000) return `${(v / 1000).toFixed(2)} s`;
  if (spec.unit === "Hz" && v >= 1000) return `${(v / 1000).toFixed(2)} kHz`;
  const text = v.toFixed(spec.decimals);
  return spec.unit ? `${text}${spec.unit === "%" || spec.unit.startsWith("/") ? "" : " "}${spec.unit}` : text;
}

/** Normalised defaults of an effect (null parameters default to 0). */
export function defaultParams(spec: EffectSpec, count = spec.params.length): number[] {
  return Array.from({ length: count }, (_, i) => spec.params[i]?.default ?? 0);
}

/** Display values of an effect's parameters; synced choices yield the choice index. */
export function resolve(spec: EffectSpec, norm: readonly number[], out: number[]): number[] {
  for (let i = 0; i < spec.params.length; i++) {
    const p = spec.params[i];
    const n = norm[i] ?? p?.default ?? 0;
    if (!p) out[i] = 0;
    else if (p.sync && (norm[p.sync.param] ?? 0) >= 0.5) out[i] = choiceIndex(n, p.sync.choices.length);
    else out[i] = paramValue(p, n);
  }
  return out;
}

/** Finite number in 0..1, or null. */
export function unit01(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? clamp01(v) : null;
}

/** One effect's DSP. `set` receives display values from `resolve`; `process` works in place. */
export interface Unit {
  set(values: readonly number[]): void;
  process(l: Float32Array, r: Float32Array, n: number, ctx: FxContext): void;
  reset(): void;
}
