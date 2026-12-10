// Screen state of the effects screens and MIDI Config.

/** Where the pointer last left a knob or the fader, and the value it set there. */
export interface Touch {
  pos: number;
  val: number;
  /** The control holds the parameter (it follows the pointer). */
  synced: boolean;
  /** Scaled: the value the last move asked for, before a stepped parameter snapped it. */
  virt?: number;
}

export interface FxUi {
  /** Pad FX last touched (0-15): K1-K3 edit its parameters. */
  padSel: number;
  /** Pad FX pads held down (0-15 -> key base or "mouse"). */
  held: Map<number, string>;
  /** FX Select list cursor. */
  listCursor: number;
  /** The screen KNOB FX returns to when it is turned off. */
  back: string | null;
  midiRow: number;
  /** MIDI Config: the row's value is selected for the encoder to adjust (push again confirms). */
  midiEdit: boolean;
  /** A reset waiting for B3 YES / B1 NO. */
  confirm: "settings" | "data" | null;
  /** Takeover: per control id (k1-k3, fader). */
  touch: Record<string, Touch>;
}

export function newFxUi(): FxUi {
  return { padSel: 0, held: new Map(), listCursor: 0, back: null, midiRow: 0, midiEdit: false, confirm: null, touch: {} };
}
