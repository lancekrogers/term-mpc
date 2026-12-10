// Held buttons. A terminal reports key release only with the kitty keyboard
// protocol, so every modifier also works without one:
//   one-shot (SHIFT, ERASE): press arms, the next pad/knob/button consumes it;
//   latch (MUTE, NOTE REPEAT): press toggles;
//   tap + hold (PAD BANK, SAMPLE, SEQ, TAP TEMPO): the press does its own job
//   at once and counts as held while tui says the key is down (in other
//   terminals, for a moment after the press) or the mouse button stays down.
// Where releases are reported, a modifier used while its key is down turns
// off when the key is let go, as on the hardware.
import type { Frame } from "tui";

export type ModName = "shift" | "erase" | "noteRepeat" | "mute" | "padBank" | "sample" | "seq" | "tapTempo";
export const MOD_NAMES: ModName[] = ["shift", "erase", "noteRepeat", "mute", "padBank", "sample", "seq", "tapTempo"];

export interface ModState {
  on: boolean;
  /** Key base (or "mouse") holding it down, or null when armed by a tap. */
  down: string | null;
  used: boolean;
  /** Clock time of the press, for spotting key repeats and reported releases. */
  at: number;
}

export interface ModHost {
  mods: Record<ModName, ModState>;
  /** The terminal reports key release (seen once a key let go sooner than tui's fallback). */
  releases: boolean;
  clock: () => number;
}

export const MOUSE = "mouse";
const LATCH = new Set<ModName>(["noteRepeat", "mute"]);
const TAP_HOLD = new Set<ModName>(["padBank", "sample", "seq", "tapTempo"]);
/** A second press of the same modifier key sooner than this is a key repeat. */
const REPEAT_MS = 60;
/** tui counts a key as held this long after a press when releases are not reported. */
const FALLBACK_HOLD_MS = 450;

export function newMods(): Record<ModName, ModState> {
  const mods = {} as Record<ModName, ModState>;
  for (const name of MOD_NAMES) mods[name] = { on: false, down: null, used: false, at: -1e9 };
  return mods;
}

export function armed(h: ModHost, name: ModName): boolean {
  return h.mods[name].on;
}

/** True when this press is the terminal repeating a held modifier key. */
export function isRepeat(h: ModHost, name: ModName, by: string | null): boolean {
  const m = h.mods[name];
  return by !== null && m.down === by && h.clock() - m.at < REPEAT_MS;
}

/** A modifier button was pressed. Returns whether it is on afterwards. */
export function pressMod(h: ModHost, name: ModName, by: string | null): boolean {
  const m = h.mods[name];
  const now = h.clock();
  if (TAP_HOLD.has(name)) {
    Object.assign(m, { on: by !== null, down: by, used: false, at: now });
    return m.on;
  }
  if (m.on && !(m.down !== null && m.down === by)) {
    Object.assign(m, { on: false, down: null, used: false });
    return false;
  }
  Object.assign(m, { on: true, down: by, used: false, at: now });
  return true;
}

/** Something used the modifier. A sticky one-shot turns off; a held one waits for its release. */
export function consume(h: ModHost, name: ModName): void {
  const m = h.mods[name];
  if (!m.on) return;
  if (m.down !== null && (h.releases || m.down === MOUSE)) {
    m.used = true;
    return;
  }
  if (LATCH.has(name)) return;
  if (TAP_HOLD.has(name) && m.down !== null) {
    m.used = true;
    return;
  }
  Object.assign(m, { on: false, down: null, used: false });
}

export function clearMods(h: ModHost): ModName[] {
  const off: ModName[] = [];
  for (const name of MOD_NAMES) {
    const m = h.mods[name];
    if (m.on && !LATCH.has(name)) {
      Object.assign(m, { on: false, down: null, used: false });
      off.push(name);
    }
  }
  return off;
}

/**
 * Called every frame: ends holds whose key was let go. Returns the modifiers
 * that turned off, so their owners can follow (NOTE REPEAT stops the engine's
 * repeat). Asks for another frame while a hold is in progress.
 */
export function tickMods(h: ModHost, frame: Frame): ModName[] {
  const off: ModName[] = [];
  for (const name of MOD_NAMES) {
    const m = h.mods[name];
    if (m.down === null || m.down === MOUSE) continue;
    if (frame.held(m.down)) {
      frame.animate();
      continue;
    }
    if (h.clock() - m.at < FALLBACK_HOLD_MS) h.releases = true;
    m.down = null;
    const ends = TAP_HOLD.has(name) || (m.used && h.releases);
    if (ends && m.on) {
      Object.assign(m, { on: false, used: false });
      off.push(name);
    }
  }
  return off;
}

/** The mouse button was let go: ends what it was holding down. */
export function releaseMouseMods(h: ModHost): ModName[] {
  const off: ModName[] = [];
  for (const name of MOD_NAMES) {
    const m = h.mods[name];
    if (m.down !== MOUSE) continue;
    m.down = null;
    if (m.on && (TAP_HOLD.has(name) || m.used)) {
      Object.assign(m, { on: false, used: false });
      off.push(name);
    }
  }
  return off;
}
