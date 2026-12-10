// What each of the 16 pads shows, for the chassis and the compact console
// alike: the sample in the pad, or what the current screen puts there (a
// sequence, an effect, a pick).
import { dbToGain } from "../model.ts";
import type { PadCell } from "./chassis.ts";
import { armed } from "./modifiers.ts";
import { currentScreen } from "./screens/index.ts";
import { PADS, type State, colorOf, globalPad, padAt, padUsed, sampleOf, stepOn } from "./state.ts";

const MUTED = 9;
const UNMUTED = 11;
/** Sample Mode pads glow blue, as on the hardware; Sequence Mode's are green (its pad look). */
const SAMPLE_PAD = 12;
const SLICE_PAD = 14;
const EMPTY = 8;

export interface PadView extends PadCell {
  /** Has an event under the playhead. */
  live: boolean;
}

/** The pads in hardware order (pad 1 first) and the outlined one (-1 for none). */
export function padViews(state: State): { pads: PadView[]; cursor: number } {
  const screen = currentScreen(state);
  // MUTE mode works on any screen: every pad shows its sample, lit red when muted, yellow when not.
  const muting = armed(state, "mute");
  const chop = state.mode === "chop" && !muting;
  const sliceCount = state.slices.length - 1;
  const pads: PadView[] = [];
  let cursor = state.cursor;
  for (let i = 0; i < PADS; i++) {
    const g = globalPad(state, i);
    const look = muting ? null : (screen.padLook?.(state, i) ?? null);
    if (look) {
      const keep = look.tags ? padAt(state, i) : null;
      pads.push({
        name: look.label,
        label: `${i + 1} ${look.label}`,
        color: look.color ?? (look.lit ? colorOf(sampleOf(state, i)) : EMPTY),
        flash: look.hot ? 1 : 0,
        lit: look.lit,
        level: keep ? Math.min(1, dbToGain(keep.volumeDb)) : 1,
        muted: !!keep?.mute,
        used: look.lit,
        slice: false,
        reverse: !!keep?.reverse,
        noteOn: !!keep?.noteOn,
        loop: !!keep?.loop,
        marked: !!look.marked || !!state.copy?.to.includes(g),
        live: false,
      });
      if (look.selected !== undefined) {
        if (look.selected) cursor = i;
        else if (cursor === i) cursor = -1;
      }
      continue;
    }
    const sample = sampleOf(state, chop ? state.chopSource : i);
    const pad = padAt(state, i);
    const slice = chop && i < sliceCount;
    const name = chop ? (slice ? "SLICE" : "—") : (sample?.name.replace(/\.[a-z0-9]+$/i, "") ?? "—").toUpperCase();
    const muted = pad.mute && !chop;
    pads.push({
      name,
      label: chop ? `${i + 1}${slice ? " SLC" : ""}` : `${i + 1} ${name.slice(0, 8)}`,
      color: muting ? (muted ? MUTED : UNMUTED) : slice ? SLICE_PAD : sample ? SAMPLE_PAD : EMPTY,
      flash: muting && sample ? 1 : (state.flash[i]?.value ?? 0),
      lit: muting ? !!sample : slice || (!chop && !!sample),
      level: Math.min(1, dbToGain(pad.volumeDb)),
      reverse: pad.reverse,
      noteOn: pad.noteOn,
      loop: pad.loop,
      muted,
      used: !chop && padUsed(state, g),
      slice,
      marked: !!state.copy?.to.includes(g),
      live: state.playing && !muted && !slice && stepOn(state, state.curSeq, g, Math.max(0, state.step)),
    });
  }
  return { pads, cursor };
}
