// Installs the four effect engines into an Engine and translates effect
// commands into calls on them. Every handler ignores malformed payloads.
import type { Project } from "../../model.ts";
import type { Engine, EngineCommand } from "../engine.ts";
import { Compressor } from "./compressor.ts";
import { PadFx } from "./padfx.ts";

export { COMPRESSOR } from "./compressor.ts";
export { MAX_ACTIVE, PAD_FX, padFxDefaults } from "./padfx.ts";
export { choiceIndex, defaultParams, formatParam, KNOBS, paramNorm, paramValue } from "./params.ts";
export type { EffectSpec, Knob, ParamSpec } from "./params.ts";

export interface Fx {
  padFx: PadFx;
  compressor: Compressor;
  /** Restores every effect setting from a project; releases held and latched effects. */
  setProject(p: Project): void;
  handle(cmd: EngineCommand): boolean;
}

type Cmd = Record<string, unknown>;

function padIndex(v: unknown, count: number): number {
  return Number.isInteger(v) && (v as number) >= 0 && (v as number) < count ? (v as number) : -1;
}

export function createFx(engine: Pick<Engine, "emit">): Fx {
  const padFx = new PadFx();
  const compressor = new Compressor();
  padFx.onChange = (state) => engine.emit({ type: "padFx", ...state });

  const handle = (cmd: EngineCommand): boolean => {
    const c = cmd as Cmd;
    switch (c.type) {
      case "setProject":
        if (c.project && typeof c.project === "object") fx.setProject(c.project as Project);
        return false;
      case "padFx.down": {
        const pad = padIndex(c.pad, 16);
        if (pad >= 0) padFx.down(pad, typeof c.pressure === "number" ? c.pressure : 1);
        return true;
      }
      case "padFx.pressure": {
        const pad = padIndex(c.pad, 16);
        if (pad >= 0 && typeof c.pressure === "number") padFx.pressure(pad, c.pressure);
        return true;
      }
      case "padFx.up": {
        const pad = padIndex(c.pad, 16);
        if (pad >= 0) padFx.up(pad);
        return true;
      }
      case "padFx.param": {
        const pad = padIndex(c.pad, 16);
        if (pad >= 0 && typeof c.value === "number") padFx.setParam(pad, c.index as number, c.value);
        return true;
      }
      case "padFx.latch":
        if (typeof c.on === "boolean") padFx.setLatch(c.on);
        return true;
      case "padFx.unlatch": {
        const pad = padIndex(c.pad, 16);
        if (pad >= 0) padFx.unlatch(pad);
        return true;
      }
      case "comp.set":
        compressor.set(c);
        return true;
      default:
        return false;
    }
  };

  const fx: Fx = {
    padFx,
    compressor,
    setProject(p: Project) {
      if (p.padFx) padFx.load(Array.isArray(p.padFx.params) ? p.padFx.params : [], p.padFx.latch === true);
      if (p.compressor) {
        compressor.set(p.compressor);
        compressor.reset();
      }
    },
    handle,
  };
  return fx;
}

/** Puts the effects into the engine's slots and registers their commands. */
export function installFx(engine: Engine): Fx {
  const fx = createFx(engine);
  engine.setSlot("padFx", fx.padFx);
  engine.setSlot("compressor", fx.compressor);
  engine.addCommandHandler(fx.handle);
  return fx;
}
