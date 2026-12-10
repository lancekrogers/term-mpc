// COMPRESSOR (SHIFT+PAD 5): the master bus compressor. The page shows the
// output level the engine reports; the engine reports no gain reduction.
import { text, type Frame, type Rect } from "tui";
import { COMPRESSOR } from "../../engine/fx/index.ts";
import type { Project } from "../../model.ts";
import { link } from "../ctx.ts";
import { C, type State } from "../state.ts";
import { bar, drawParams, effectKnobs, fxBox } from "./fxparams.ts";
import type { Screen } from "./types.ts";

type Field = "attack" | "release" | "amount" | "inBoost";
/** Parameter slots of COMPRESSOR (K1, K2, K3, SHIFT+K3) and where each is stored. */
const FIELDS: Record<number, Field> = { 0: "attack", 1: "release", 2: "amount", 5: "inBoost" };

function values(p: Project): number[] {
  const c = p.compressor;
  return [c.attack, c.release, c.amount, 0, 0, c.inBoost];
}

function knobs(state: State, shift: boolean) {
  const project = state.project;
  return effectKnobs(state, COMPRESSOR, values(project), shift, (i, v) => {
    const field = FIELDS[i];
    if (field) link.compSet(project, { [field]: v });
  });
}

function toggle(state: State, key: "color" | "bypass"): void {
  const on = !state.project.compressor[key];
  link.compSet(state.project, { [key]: on });
  state.status = key === "color" ? `COLOR ${on ? "on" : "off"}` : on ? "compressor bypassed" : "compressor engaged";
}

function draw(state: State, frame: Frame, rect: Rect): void {
  const inside = fxBox(frame, rect, "COMPRESSOR");
  const c = state.project.compressor;
  const clip = (y: number): Rect => ({ x: inside.x + 1, y, columns: inside.columns - 2, rows: 1 });
  let y = inside.y;
  const flags = `${c.bypass ? "BYPASSED" : "ON"}  COLOR ${c.color ? "ON" : "off"}`;
  text(frame, inside.x + 1, y, flags, { fg: c.bypass ? C.muted : 10, bold: true }, clip(y));
  y = drawParams(frame, inside, y + 1, COMPRESSOR, values(state.project), state.knobSel);
  if (y < inside.y + inside.rows) {
    const peak = Math.max(state.meters.l, state.meters.r);
    const db = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
    const width = Math.max(4, Math.min(30, inside.columns - 22));
    text(frame, inside.x + 1, y, `OUT ${bar(Math.max(0, 1 + db / 60), width)} ${db === -Infinity ? "-inf" : db.toFixed(1)} dB`, { fg: C.muted }, clip(y));
  }
  if (y + 1 < inside.y + inside.rows) text(frame, inside.x + 1, y + 1, "make-up gain follows the input and Amount", { fg: C.faint }, clip(y + 1));
}

export const compressorScreen: Screen = {
  id: "compressor",
  title: "COMPRESSOR",
  draw,
  knobs: (state) => knobs(state, false),
  shiftKnobs: (state) => knobs(state, true),
  buttons: (state) => [
    { label: "COLOR", press: () => toggle(state, "color"), active: state.project.compressor.color },
    null,
    { label: "BYPASS", press: () => toggle(state, "bypass"), active: state.project.compressor.bypass },
  ],
  enter: (state) => {
    state.status = `COMPRESSOR ${state.project.compressor.bypass ? "bypassed (B3 engages)" : "on"} · K1 attack · K2 release · K3 amount · SHIFT+K3 in boost`;
  },
};
