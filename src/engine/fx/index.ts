// Installs the four effect engines into an Engine and translates effect
// commands into calls on them. Every handler ignores malformed payloads.
import { PAD_COUNT, type Project } from "../../model.ts";
import type { Engine, EngineCommand } from "../engine.ts";
import { Compressor } from "./compressor.ts";
import { FlexBeat } from "./flexbeat.ts";
import { KnobFx } from "./knobfx/index.ts";
import { PadFx } from "./padfx.ts";

export { COMPRESSOR } from "./compressor.ts";
export { FLEX_BEAT, FLEX_EFFECTS, FLEX_PADS } from "./flexbeat.ts";
export { KNOB_FX, KNOB_FX_NAMES, KNOB_PARAMS, knobFxDefaults } from "./knobfx/index.ts";
export { MAX_ACTIVE, PAD_FX, padFxDefaults } from "./padfx.ts";
export { choiceIndex, defaultParams, formatParam, KNOBS, paramNorm, paramValue } from "./params.ts";
export type { EffectSpec, Knob, ParamSpec } from "./params.ts";

export interface Fx {
  padFx: PadFx;
  compressor: Compressor;
  knobFx: KnobFx;
  /** A second Knob FX that follows the first, for printing Rec Input Effects into a take. */
  inputFx: KnobFx;
  flexBeat: FlexBeat;
  /** Pads (0..127) whose voices feed the Knob FX bus. */
  knobPads: boolean[];
  /** Restores every effect setting from a project; releases held and latched effects. */
  setProject(p: Project): void;
  handle(cmd: EngineCommand): boolean;
}

type Cmd = Record<string, unknown>;

function padIndex(v: unknown, count: number): number {
  return Number.isInteger(v) && (v as number) >= 0 && (v as number) < count ? (v as number) : -1;
}

export function createFx(engine: Pick<Engine, "emit" | "apply">): Fx {
  const padFx = new PadFx();
  const compressor = new Compressor();
  const knobFx = new KnobFx();
  const inputFx = new KnobFx();
  const follow = () => {
    if (inputFx.type !== knobFx.type) inputFx.load(knobFx.type, knobFx.params);
    else for (let i = 0; i < knobFx.params.length; i++) if (inputFx.params[i] !== knobFx.params[i]) inputFx.setParam(i, knobFx.params[i]);
    inputFx.setState(knobFx.on, knobFx.bypass);
  };
  const flexBeat = new FlexBeat();
  flexBeat.onChange = (pad) => engine.emit({ type: "flexBeat", pad });
  const knobPads: boolean[] = new Array(PAD_COUNT).fill(false);
  padFx.onChange = (state) => engine.emit({ type: "padFx", ...state });
  const route = () => engine.apply({ type: "knobFxPads", on: knobFx.active, pads: knobPads.slice() });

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
      case "knobFx.load":
        if (typeof c.name === "string" && knobFx.load(c.name)) {
          follow();
          engine.emit({ type: "knobFx", name: knobFx.type, params: knobFx.params.slice() });
        }
        return true;
      case "knobFx.param":
        if (typeof c.value === "number" && knobFx.setParam(c.index as number, c.value)) follow();
        return true;
      case "knobFx.on":
        if (typeof c.on === "boolean") {
          knobFx.setState(c.on, knobFx.bypass);
          follow();
          route();
        }
        return true;
      case "knobFx.bypass":
        if (typeof c.bypass === "boolean") {
          knobFx.setState(knobFx.on, c.bypass);
          follow();
          route();
        }
        return true;
      case "knobFx.pad": {
        const pad = padIndex(c.pad, PAD_COUNT);
        if (pad >= 0) {
          knobPads[pad] = typeof c.on === "boolean" ? c.on : !knobPads[pad];
          route();
        }
        return true;
      }
      case "knobFx.all":
        knobPads.fill(c.on !== false);
        route();
        return true;
      case "flex.pad": {
        const pad = padIndex(c.pad, 16);
        if (pad >= 0) flexBeat.trigger(pad);
        return true;
      }
      case "flex.release":
        // Pads select; an effect runs until it ends (One Shot) or another pad is chosen (Loop).
        return true;
      case "flex.mode":
        if (c.mode === "oneshot" || c.mode === "loop") flexBeat.mode = c.mode;
        return true;
      case "flex.quantize":
        if (typeof c.on === "boolean") flexBeat.quantize = c.on;
        return true;
      case "flex.mix":
        if (typeof c.value === "number" && Number.isFinite(c.value)) flexBeat.setMix(c.value);
        return true;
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
    knobFx,
    inputFx,
    flexBeat,
    knobPads,
    setProject(p: Project) {
      const k = p.knobFx;
      if (k) {
        if (!(typeof k.type === "string" && knobFx.load(k.type, k.params))) knobFx.load("Delay", k.type === "Delay" ? k.params : undefined);
        knobFx.setState(k.on === true, k.bypass === true);
        knobFx.reset();
        follow();
        inputFx.reset();
        for (let i = 0; i < PAD_COUNT; i++) knobPads[i] = k.pads?.[i] === true;
      }
      if (p.padFx) padFx.load(Array.isArray(p.padFx.params) ? p.padFx.params : [], p.padFx.latch === true);
      if (p.flexBeat) {
        flexBeat.reset();
        flexBeat.mode = p.flexBeat.mode === "loop" ? "loop" : "oneshot";
        flexBeat.quantize = p.flexBeat.quantize !== false;
        flexBeat.setMix(typeof p.flexBeat.mix === "number" && Number.isFinite(p.flexBeat.mix) ? p.flexBeat.mix : 1);
      }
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
  engine.setSlot("knobFx", fx.knobFx);
  engine.setSlot("flexBeat", fx.flexBeat);
  engine.addCommandHandler(fx.handle);
  return fx;
}
