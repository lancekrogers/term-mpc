import { paint, text, type Frame, type Rect } from "tui";
import { drawChassis, type ChassisModel } from "./chassis.ts";
import { drawCompact } from "./compact.ts";
import { knobFor } from "./controls.ts";
import { link, rt } from "./ctx.ts";
import { faderView } from "./edit.ts";
import { drawGuidePanel } from "./guide.ts";
import { drawLessonMenu } from "./lesson.ts";
import { drawHelp, legendLine } from "./legend.ts";
import { drawExplain } from "./explain.ts";
import { liveSet } from "./live.ts";
import { armed, tickMods } from "./modifiers.ts";
import { drawIntro, drawPicker } from "./overlays.ts";
import { currentScreen } from "./screens/index.ts";
import { BLINK_MS, padsPlaySamples, tempoText } from "./screens/seqtools.ts";
import { C, PADS, type State, padAt, sixteenOn } from "./state.ts";
import { padViews } from "./padview.ts";
import { releaseHeld, setNoteRepeat, syncTransport } from "./transport.ts";
import { takeoverArrow } from "./takeover.ts";
import { drawTabs } from "./tabs.ts";
import { projectBadge } from "./session.ts";
import { takeActive } from "./screens/sample-record.ts";

/** The input meters replace the output meters while sampling. */
export function inputShown(state: State): boolean {
  return state.mode === "record" || state.mode === "inputconfig" || takeActive(state);
}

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
  on("samplerecord", mode === "record" || takeActive(state));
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

function transportText(state: State): [string, string] {
  const pos = state.playing && state.step >= 0 ? `${Math.floor(state.step / 4) + 1}.${(state.step % 4) + 1}` : "--.--";
  const queued = link.status && link.status.queued >= 0 ? `→${link.status.queued + 1}` : "";
  const flags = [state.seqRecord ? "● REC" : "", state.project.metronome !== "off" ? "MET" : "", link.fallback ? rt.backend.player.toUpperCase() : ""].filter(Boolean).join(" ");
  return [`${state.playing ? "▶" : "■"} ${pos}  SEQ ${state.curSeq + 1}${queued}  ${tempoText(state)} BPM`, flags];
}

export function buildChassisModel(state: State): ChassisModel {
  const shift = armed(state, "shift");
  const { pads, cursor } = padViews(state);
  const knobs = [0, 1, 2].map((i) => {
    const k = knobFor(state, i, shift);
    const arrow = k?.set ? takeoverArrow(state, `k${i + 1}`, k.meter) : "";
    return k ? { label: k.label, display: `${arrow}${k.display}`, value: k.meter, active: i === state.knobSel } : { label: "", display: "", value: 0, active: false };
  });
  const screen = currentScreen(state);
  return {
    pads,
    cursor,
    knobs,
    fader: (() => {
      const f = faderView(state);
      const arrow = screen.fader ? "" : takeoverArrow(state, "fader", f.value);
      return { ...f, display: `${arrow}${f.display}` };
    })(),
    mainVolume: state.project.mainVolume,
    bank: state.bank,
    meters: { ...state.meters, showInput: inputShown(state) },
    lit: litControls(state),
    live: liveSet(state),
    power: !link.fallback && !state.audioError,
    shift,
    encoder: screen.encoder?.label ?? (screen.push ? `⏎ ${screen.push.label}` : "—"),
    transport: transportText(state),
    project: `PRJ ${projectBadge(state)}`,
    dragging: state.dragId,
    status: link.fallback ? `[${rt.backend.player}] ${state.status}` : state.status,
    legend: legendLine(state),
    audioError: state.audioError,
    guide: state.guide.open,
  };
}

/** The display: the B1-B3 tabs across the top, the current screen under them. */
function drawDisplay(state: State, frame: Frame, rect: Rect): void {
  state.displayRect = rect;
  if (rect.rows < 4) return;
  if (rect.rows < 5) currentScreen(state).draw(state, frame, rect);
  else {
    drawTabs(state, frame, { ...rect, rows: 1 });
    currentScreen(state).draw(state, frame, { ...rect, y: rect.y + 1, rows: rect.rows - 1 });
  }
  if (armed(state, "shift")) {
    // The hardware's Shift indicator: on while SHIFT is held or armed.
    const tag = " ⇧ SHIFT ";
    text(frame, rect.x + rect.columns - tag.length, rect.y, tag, { fg: 231, bg: 160, bold: true });
  }
  drawExplain(state, frame, rect);
}

let blinkTimer: ReturnType<typeof setTimeout> | null = null;

/** The current sequence's pad flashes while stopped: one redraw per phase, only while it shows. */
function wakeForBlink(state: State): void {
  if (blinkTimer || state.playing || state.mode !== "seq" || padsPlaySamples(state)) return;
  const wait = BLINK_MS - (state.clock() % BLINK_MS) + 5;
  blinkTimer = setTimeout(() => {
    blinkTimer = null;
    rt.appRef?.redraw();
  }, wait);
  blinkTimer.unref?.();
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
  if (takeActive(state)) frame.animate();
  for (let i = 0; i < PADS; i++) state.flash[i]?.update(frame);

  wakeForBlink(state);
  const drawn = drawChassis(frame, rect, buildChassisModel(state));
  if (drawn) {
    state.hits = drawn.controls;
    paint(frame, drawn.lcd, { bg: "#05070b" });
    drawDisplay(state, frame, drawn.lcd);
    if (state.guide.open) drawGuidePanel(state, frame, drawn.side);
  } else {
    drawCompact(state, frame, litControls(state), (main) => drawDisplay(state, frame, main));
  }

  if (state.help) drawHelp(state, frame);
  if (state.guide.menu.open) drawLessonMenu(state, frame);
  if (state.picking) drawPicker(state, frame);
  if (state.intro) drawIntro(state, frame);
}
