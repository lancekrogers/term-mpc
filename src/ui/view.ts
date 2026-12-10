import { paint, text, type Frame } from "tui";
import { dbToGain } from "../model.ts";
import { drawChassis, type ChassisModel, type PadCell } from "./chassis.ts";
import { drawCompact } from "./compact.ts";
import { buttonFor, knobFor } from "./controls.ts";
import { link } from "./ctx.ts";
import { faderView } from "./edit.ts";
import { drawHelp, legendLine } from "./legend.ts";
import { armed, tickMods } from "./modifiers.ts";
import { drawIntro, drawPicker } from "./overlays.ts";
import { currentScreen } from "./screens/index.ts";
import { padsPlaySamples, tempoText } from "./screens/seqtools.ts";
import { BANK_NAMES, C, PADS, type State, colorOf, globalPad, padAt, padUsed, sampleOf, sixteenOn } from "./state.ts";
import { releaseHeld, setNoteRepeat, syncTransport } from "./transport.ts";
import { takeoverArrow } from "./takeover.ts";

/** Panel buttons lit now. */
export function litControls(state: State): Set<string> {
  const lit = new Set<string>();
  const on = (id: string, yes: boolean) => yes && lit.add(id);
  const mode = state.mode;
  on("sample", mode === "sample" || armed(state, "sample") || (mode === "seq" && padsPlaySamples(state)));
  on("seq", mode === "seq" || mode === "stepedit" || armed(state, "seq"));
  on("padfx", mode === "padfx" || mode === "flexbeat");
  on("knobfx", mode === "knobfx" || mode === "fxselect" || state.project.knobFx.on);
  on("chop", mode === "chop");
  on("loop", padAt(state, state.cursor).loop);
  on("mute", armed(state, "mute"));
  on("16levels", sixteenOn(state));
  on("samplerecord", mode === "record" || !!state.sampling);
  on("seqrecord", state.seqRecord);
  on("play", state.playing);
  on("erase", armed(state, "erase") || !!state.copy);
  on("noterepeat", state.noteRepeat);
  on("padbank", armed(state, "padBank"));
  on("sampleselect", state.browsing);
  on("taptempo", armed(state, "tapTempo"));
  on("shift", armed(state, "shift"));
  return lit;
}

function transportText(state: State): string {
  const pos = state.playing && state.step >= 0 ? `${Math.floor(state.step / 4) + 1}.${(state.step % 4) + 1}` : "--.--";
  const queued = link.status && link.status.queued >= 0 ? `→${link.status.queued + 1}` : "";
  const flags = [state.seqRecord ? "● REC" : "", state.project.metronome !== "off" ? "MET" : "", link.fallback ? "AFPLAY" : ""].filter(Boolean).join(" ");
  return `${state.playing ? "▶" : "■"} ${pos}  SEQ ${state.curSeq + 1}${queued}  ${tempoText(state)} BPM ${flags}`.trim();
}

export function buildChassisModel(state: State): ChassisModel {
  const chop = state.mode === "chop";
  const sliceCount = state.slices.length - 1;
  const shift = armed(state, "shift");
  const pads: PadCell[] = [];
  for (let i = 0; i < PADS; i++) {
    const sample = sampleOf(state, chop ? state.chopSource : i);
    const name = (sample?.name.replace(/\.[a-z0-9]+$/i, "") ?? "—").toUpperCase().slice(0, 8);
    const pad = padAt(state, i);
    const g = globalPad(state, i);
    pads.push({
      label: chop ? `${i + 1}${i < sliceCount ? " SLC" : ""}` : `${i + 1} ${name}`,
      color: colorOf(sample),
      flash: state.flash[i]?.value ?? 0,
      level: Math.min(1, dbToGain(pad.volumeDb)),
      reverse: pad.reverse,
      noteOn: pad.noteOn,
      loop: pad.loop,
      muted: pad.mute && !chop,
      used: !chop && padUsed(state, g),
      slice: chop && i < sliceCount,
      marked: !!state.copy?.to.includes(g),
    });
    const face = currentScreen(state).padFace?.(state, i);
    if (face) Object.assign(pads[i], { label: `${i + 1} ${face.label}`, flash: face.lit ? 1 : 0, color: face.color ?? pads[i].color, used: false, slice: false });
    if (face?.bare) Object.assign(pads[i], { muted: false, loop: false, reverse: false, noteOn: false, level: 1 });
  }
  const cursor = screenPads(state, pads);
  const knobs = [0, 1, 2].map((i) => {
    const k = knobFor(state, i, shift);
    return k ? { label: k.label, display: `${takeoverArrow(state, `k${i + 1}`, k.meter)}${k.display}`, value: k.meter, active: i === state.knobSel } : { label: "", display: "", value: 0, active: false };
  });
  const bLabels = [0, 1, 2].map((i) => {
    const def = buttonFor(state, i, shift);
    return { label: def?.label ?? "", active: !!def?.active };
  });
  const screen = currentScreen(state);
  return {
    title: screen.title,
    pads,
    cursor,
    knobs,
    bLabels,
    fader: (() => {
      const f = faderView(state);
      return { ...f, display: `${takeoverArrow(state, "fader", f.value)}${f.display}` };
    })(),
    mainVolume: state.project.mainVolume,
    bank: BANK_NAMES[state.bank],
    meters: { ...state.meters, showInput: state.mode === "record" || !!state.sampling },
    lit: litControls(state),
    shift,
    encoder: screen.encoder?.label ?? (screen.push ? `⏎ ${screen.push.label}` : "—"),
    transport: transportText(state),
    dragging: state.dragId,
    status: link.fallback ? `[afplay] ${state.status}` : state.status,
    legend: legendLine(state),
    audioError: state.audioError,
  };
}

/** A screen showing its own things on the pads (sequences, a pad selection). Returns the outlined pad. */
function screenPads(state: State, pads: PadCell[]): number {
  const look = currentScreen(state).padLook;
  if (!look) return state.cursor;
  let cursor = state.cursor;
  pads.forEach((cell, i) => {
    const l = look(state, i);
    if (!l) return;
    if (i === cursor && !l.selected) cursor = -1;
    if (l.selected) cursor = i;
    pads[i] = { ...cell, label: l.label, used: l.lit, flash: l.hot ? 1 : 0, marked: !!l.marked, muted: false, loop: false, reverse: false, noteOn: false, level: 1, color: l.color ?? (l.lit ? cell.color : 8) };
  });
  return cursor;
}

export function view(state: State, frame: Frame): void {
  const rect = frame.rect;
  // Note On and held ERASE: release a held pad as soon as its key is let go.
  for (const [pad, by] of [...state.held]) {
    if (by === "mouse") continue;
    if (frame.held(by)) frame.animate();
    else releaseHeld(state, pad);
  }
  for (const name of tickMods(state, frame)) {
    if (name === "noteRepeat") setNoteRepeat(state, false);
  }
  if (rect.columns < 60 || rect.rows < 21) {
    text(frame, 1, 1, `term-mpc needs at least 60x21 (now ${rect.columns}x${rect.rows})`, { fg: C.muted });
    return;
  }

  paint(frame, rect, { bg: C.bg });
  syncTransport(state, frame);
  if (state.sampling) frame.animate();
  for (let i = 0; i < PADS; i++) state.flash[i]?.update(frame);

  const screen = currentScreen(state);
  const drawn = drawChassis(frame, rect, buildChassisModel(state));
  if (drawn) {
    state.hits = drawn.controls;
    paint(frame, drawn.lcd, { bg: "#05070b" });
    if (drawn.lcd.rows >= 4) screen.draw(state, frame, drawn.lcd);
  } else {
    drawCompact(state, frame, litControls(state), (main) => {
      if (main.rows >= 4) screen.draw(state, frame, main);
    });
  }

  if (state.help) drawHelp(state, frame);
  if (state.picking) drawPicker(state, frame);
  if (state.intro) drawIntro(state, frame);
}
