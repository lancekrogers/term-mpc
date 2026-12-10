// UI state of the Sequence, Step Edit, Time Correct and Song screens. Kept
// apart from state.ts so those screens own it; State carries one `seqUi`.

/** A B1 Cancel / B3 Do It prompt. */
export interface Confirm {
  title: string;
  run: () => void;
}

export interface SeqUi {
  /** Sample/Seq mode: the Sequence display stays while the pads play samples. */
  sampleSeq: boolean;
  /** B1 BPM window open (the encoder sets the tempo). */
  bpmWindow: boolean;
  /** The BPM window's encoder moves the decimals. */
  bpmFine: boolean;
  /** Step Edit cursor: the tick its step starts at (a Q change keeps the place). */
  stepTick: number;
  /** Step Edit: index of the selected event in the sequence, -1 for none. */
  sel: number;
  confirm: Confirm | null;
  /** Time Correct: the pads chosen (global), or every pad. */
  tcPads: number[];
  tcAll: boolean;
  /** Time Correct Shift, in ticks. */
  tcShift: number;
  /** Song export: B1 opens the menu (B2 audio asks for a name, B3 makes a sequence). */
  exportStage: "none" | "menu";
  /** Song audio export progress 0..1 while it renders. */
  progress: number | null;
}

export function newSeqUi(): SeqUi {
  return {
    sampleSeq: false,
    bpmWindow: false,
    bpmFine: false,
    stepTick: 0,
    sel: -1,
    confirm: null,
    tcPads: [],
    tcAll: false,
    tcShift: 0,
    exportStage: "none",
    progress: null,
  };
}
