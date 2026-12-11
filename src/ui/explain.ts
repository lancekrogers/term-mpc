// Explain mode: while it is on, a control says what it does on this screen
// instead of doing it. The "now" part comes from live.ts, the same answer the
// panel lights and the bottom line use; the rest is a plain description and a
// glossary for sampler words.
import { drawBox, paint, text, type Frame, type Rect } from "tui";
import { BY_ID, keyLabel, type Binding } from "./bindings.ts";
import { keysOf } from "./legend.ts";
import { does, shiftApplies, type How } from "./live.ts";
import { currentScreen } from "./screens/index.ts";
import { C, type State } from "./state.ts";

const ABOUT: Record<string, string> = {
  sample: "Sample Mode: shape the selected pad's sound (trim, tune, filter). Hold it and tap a pad to select that pad silently.",
  seq: "Sequence Mode: the pads pick one of 128 patterns. Record a pattern here, then play it back in a loop.",
  padfx: "Pad FX: each pad becomes a live effect on everything you hear while you hold it.",
  knobfx: "Knob FX: one effect, set with K1-K3, on the pads you choose. Press to switch it on or off.",
  chop: "Chop: cut the selected pad's sample into slices you can play from separate pads.",
  loop: "Loop: the selected pad keeps repeating its sound until you tap it again.",
  mute: "Mute: tap pads to silence or unsilence them. Muted pads keep their recorded notes.",
  "16levels": "16 Levels: spread the selected pad over all 16 pads, each a step louder, brighter or higher.",
  samplerecord: "Sample Record: record sound from an input onto a pad. Tap a pad to start, tap it again to stop.",
  seqrecord: "Sequence Record: arm recording; then PLAY records what you play on the pads into the pattern.",
  play: "Play the current sequence from the start (or the song, on the Song screen).",
  stop: "Stop playback. Press it twice quickly to silence every sound.",
  erase: "Erase: then tap a pad to erase its sound, its notes or a sequence, depending on the screen.",
  noterepeat: "Note Repeat: a held pad plays again and again in time. B1-B3 pick how fast.",
  padbank: "Pad Bank: switch to the next set of 16 pads (8 banks, A-H).",
  sampleselect: "Sample Select: browse sound files and load one onto the selected pad.",
  taptempo: "Tap Tempo: tap it in time to set the speed (BPM). Hold it and turn the encoder for exact BPM.",
  shift: "SHIFT: the next control does its second job, the one printed in red under it.",
  minus: "Minus: lower a value or step back through a list.",
  plus: "Plus: raise a value or step forward through a list.",
  b1: "B1: the button above the display; what it does is shown in the left tab.",
  b2: "B2: the button above the display; what it does is shown in the middle tab.",
  b3: "B3: the button above the display; what it does is shown in the right tab.",
  k1: "K1: a knob for the first value shown on this screen.",
  k2: "K2: a knob for the second value shown on this screen.",
  k3: "K3: a knob for the third value shown on this screen.",
  fader: "Fader: a slider for one setting, pad volume unless SHIFT+PAD 9 picked another.",
  encoder: "Encoder: the big wheel. Turn it to move through lists or values; push it to choose.",
  mainvolume: "Main Volume: how loud everything comes out.",
  playstop: "Play, or stop when playing (keyboard only).",
  help: "Opens the list of every key.",
  guide: "Shows the first-song guide beside the pads.",
  back: "Closes or cancels what is open, or goes back to Sample Mode.",
  quit: "Saves and quits.",
  save: "Saves the project now (it also saves on its own).",
  load: "Reloads the project from disk.",
  inputtest: "Plays a sound and checks the input hears it.",
  inputpick: "Chooses the input to record from.",
  explain: "Explain mode: the next control you press says what it does instead of doing it.",
};

/** Sampler words a beginner meets on the panel. */
export const GLOSSARY: [RegExp, string, string][] = [
  [/\bchop|slice/i, "chop", "cutting one recording into slices, each on its own pad"],
  [/resample/i, "resample", "recording what the sequence plays into a new sample on a pad"],
  [/16 levels/i, "16 levels", "one sound across 16 pads, each a step louder, brighter or higher"],
  [/note repeat|repeat div/i, "note repeat", "a held pad replays at a fixed rate, in time with the tempo"],
  [/time correct|quantize|\bq\b|rec qu|rec qnt/i, "quantize (time correct)", "moving notes onto the nearest beat of a grid (Q)"],
  [/swing/i, "swing", "delaying every second note a little, for a shuffling feel"],
  [/pad bank|bank a-h/i, "pad bank", "one of 8 sets of 16 pads, A to H: 128 pads in all"],
  [/sequence|song|\bseq\b/i, "sequence vs song", "a sequence is one looping pattern; a song plays sequences in order"],
  [/pad fx|knob fx|flex beat|fx select/i, "pad FX vs knob FX", "Pad FX act while a pad is held; Knob FX stay on and K1-K3 set them"],
  [/takeover|midi config/i, "takeover", "how a knob catches up with a value it does not point at yet"],
];

function keysFor(b: Binding, shift: boolean): string {
  if (b.id === "encoder") return shift ? "⇧←/⇧→, ⇧⏎" : "←/→, ⏎ push";
  if (b.turn) return keysOf(b, shift);
  const k = shift ? b.shiftKeys?.[0] : b.keys[0];
  return k ? keyLabel(k) : "";
}

/** One to three lines about control `id` on this screen. */
export function explainLines(state: State, id: string, how: How = "press"): string[] {
  const b = BY_ID.get(id);
  if (!b) return [];
  const title = currentScreen(state).title;
  const turn = b.turn && how === "turn" ? "turn" : "press";
  const now = does(state, id, false, turn) ?? (b.id === "encoder" ? does(state, id, false, "turn") : null);
  const name = b.group === "pad" ? b.label : b.label === "−" ? "−" : b.label;
  const key = keysFor(b, false);
  const head = `${name}${key ? ` (key ${key})` : ""}: ${now ? `now ${now}` : `does nothing on ${title}`}.`;
  const about = b.group === "pad" ? "A pad: plays a sound, or picks something, depending on the screen." : (ABOUT[b.id] ?? b.help ?? "");
  const lines = [head, about];
  const shifted = shiftApplies(b, true) && b.id !== "shift";
  if (shifted) {
    const sNow = does(state, id, true, turn) ?? (b.id === "encoder" ? does(state, id, true, "turn") : null);
    const sKey = keysFor(b, true);
    lines.push(`SHIFT${sKey ? ` (${sKey})` : ""}: ${sNow ?? "nothing here"}.`);
  }
  const words = [now ?? "", b.label, b.shiftLabel ?? "", ABOUT[b.id] ?? ""].join(" ");
  const term = GLOSSARY.find(([re]) => re.test(words));
  if (term) lines[lines.length - 1] += `  ${term[1][0].toUpperCase()}${term[1].slice(1)} = ${term[2]}.`;
  return lines.slice(0, 3);
}

/** Splits lines to a width, keeping at most `max` rows. */
export function wrap(lines: string[], width: number, max: number): string[] {
  const out: string[] = [];
  for (const line of lines) {
    let rest = line;
    while (rest.length > width) {
      const cut = rest.lastIndexOf(" ", width);
      const at = cut > width / 2 ? cut : width;
      out.push(rest.slice(0, at));
      rest = rest.slice(at).trimStart();
    }
    out.push(rest);
  }
  return out.slice(0, max);
}

export function toggleExplain(state: State, on = !state.explain.on): void {
  state.explain = { on, lines: [] };
  state.status = on ? "EXPLAIN: press any control to hear what it does · \\ or esc leaves" : "explain off";
}

/** Shows what `id` does; returns true (the press is used up). */
export function explainControl(state: State, id: string, how: How = "press"): true {
  state.explain.lines = explainLines(state, id, how);
  state.status = `EXPLAIN: ${BY_ID.get(id)?.label ?? id} · another control, or \\ / esc to leave`;
  return true;
}

/** The explanation over the bottom of the display. */
export function drawExplain(state: State, frame: Frame, rect: Rect): void {
  if (!state.explain.on || rect.rows < 3 || rect.columns < 20) return;
  const lines = state.explain.lines.length ? state.explain.lines : ["Press any control (a key, a click or the wheel) to see what it does here.", "Nothing runs while explain mode is on. \\ or esc leaves."];
  const body = wrap(lines, rect.columns - 2, Math.max(1, Math.min(4, rect.rows - 2)));
  const box: Rect = { x: rect.x, y: rect.y + rect.rows - body.length - 2, columns: rect.columns, rows: body.length + 2 };
  paint(frame, box, { bg: C.panel });
  const inner = drawBox(frame.cells, box, {
    border: "rounded",
    style: frame.styles.style({ fg: C.accent }),
    title: " EXPLAIN · \\ or esc leaves ",
    titleStyle: frame.styles.style({ fg: C.accent, bold: true }),
  });
  body.forEach((line, i) => text(frame, inner.x, inner.y + i, line, { fg: i === 0 ? C.selected : C.text, bold: i === 0 }, inner));
}
