import { matchesShortcut, text, type Key } from "tui";
import { handleBrowseKey, openBrowser } from "./browser.ts";
import { link, rt } from "./ctx.ts";
import { automateChanges, clearPadPattern, clearSequence, cyclePadSample, cyclePatternLen, cycleSwing, doRedo, doUndo, loadState, moveCursor, moveStep, resetPad, saveState, switchBank, switchSeq, syncEngine, tapTempo, toggleMute, toggleNoteOn, toggleReverse, toggleSixteen, toggleStep } from "./edit.ts";
import { adjustKnob, knobPages } from "./knobs.ts";
import { setMode } from "./modes.ts";
import { handleMouse } from "./mouse.ts";
import { computeSlices } from "./screens/chop.ts";
import { handlePickerKey, openPicker, recordTap, seqSeconds, testInput } from "./screens/record.ts";
import { exportSongAudio, exportSongSequence, songInsert, songRemove } from "./screens/song.ts";
import { KEY_VELOCITY, MODES, PAD_KEYS, REGION_COUNTS, SEQS, type State, clampI, globalPad } from "./state.ts";
import { fire, fireSlice, stopTransport, toggleNoteRepeat, togglePlay, toggleSeqRecord } from "./transport.ts";

/** A pad press in the current bank; `heldKey` holds it down for Note On. */
export function tapPad(state: State, local: number, heldKey: string | null = null, vel = KEY_VELOCITY): void {
  if (state.muteMode) {
    state.cursor = local;
    toggleMute(state);
    return;
  }
  if (state.mode === "record") recordTap(state, local);
  else if (state.mode === "chop") fireSlice(state, local, heldKey, vel);
  else fire(state, local, true, heldKey, vel);
}

export function contextEnter(state: State): void {
  switch (state.mode) {
    case "seq":
      toggleStep(state);
      break;
    case "song":
      songInsert(state);
      break;
    case "record":
      recordTap(state, state.cursor);
      break;
    case "chop": {
      computeSlices(state);
      state.status = `chop: ${state.slices.length - 1} slices`;
      break;
    }
    default:
      fire(state, state.cursor, false);
  }
}

export function quitApp(state: State): void {
  if (state.sampling) {
    state.sampling.cancel();
    state.sampling = null;
  }
  saveState(state);
  // Close the engine first so the sink gets EOF rather than SIGKILL.
  link.stopAll();
  void link.close().finally(() => rt.appRef?.exit(0));
}

/** esc: leave the current screen/overlay rather than the app. */
export function goBack(state: State): void {
  if (state.mode !== "sample") {
    setMode(state, "sample");
    state.status = "back to SAMPLE · ctrl+c quits";
  } else {
    state.status = "esc = back · ctrl+c = quit · F1-F5 = modes";
  }
}
export function handleKey(state: State, key: Key): boolean {
  if (matchesShortcut(key, "ctrl+c") || matchesShortcut(key, "ctrl+q")) {
    quitApp(state);
    return true;
  }
  if (state.intro) {
    state.intro = false;
    state.introSeen = true;
    return true;
  }
  if (state.picking) return handlePickerKey(state, key);
  if (state.browsing) return handleBrowseKey(state, key);
  if (state.help) {
    state.help = false;
    return true;
  }
  if (key.name === "escape") {
    goBack(state);
    return true;
  }
  if (key.name === "mouse") return handleMouse(state, key);

  // Modes: F1-F5.
  const modeIdx = MODES.findIndex((m) => m.key === key.name);
  if (modeIdx >= 0 && !key.ctrl && !key.alt) {
    setMode(state, MODES[modeIdx].id);
    return true;
  }

  if (matchesShortcut(key, "ctrl+t")) return (testInput(state), true);
  if (matchesShortcut(key, "ctrl+r")) return (toggleSeqRecord(state), true);
  if (matchesShortcut(key, "ctrl+e"))
    return (
      state.mode === "record" ? recordTap(state, state.cursor) : (setMode(state, "record"), recordTap(state, state.cursor)),
      true
    );
  if (matchesShortcut(key, "ctrl+d")) return (openPicker(state, "choose"), true);
  if (matchesShortcut(key, "ctrl+s")) return (saveState(state), (state.status = "saved state.json"), true);
  if (matchesShortcut(key, "ctrl+o")) return (loadState(state), (state.status = "loaded state.json"), true);
  if (matchesShortcut(key, "ctrl+z")) return (doUndo(state), true);
  if (matchesShortcut(key, "ctrl+y")) return (doRedo(state), true);
  if (state.mode === "song" && matchesShortcut(key, "ctrl+x")) return (exportSongAudio(state), true);
  if (state.mode === "song" && matchesShortcut(key, "ctrl+n")) return (exportSongSequence(state), true);

  // Pads: z x c v (1-4) / a s d f / q w e r / 1 2 3 4 (13-16).
  if (key.name === "char" && !key.ctrl && !key.alt && !key.shift) {
    const ch = key.text.toLowerCase();
    const pad = PAD_KEYS.indexOf(ch);
    if (pad >= 0) {
      tapPad(state, pad, ch);
      return true;
    }
  }

  if (key.name === "space") return (togglePlay(state), true);
  if (key.name === "enter") return (contextEnter(state), true);

  if (key.name === "backspace") {
    if (state.mode === "song") songRemove(state);
    else if (state.mode === "seq") clearPadPattern(state);
    else if (state.mode === "chop") {
      state.chopType = "regions";
      state.regions = 8;
      computeSlices(state);
      state.status = "chop reset to 8 regions";
    } else resetPad(state);
    return true;
  }
  if (key.name === "delete") {
    if (state.mode === "song") {
      state.project.song = [];
      state.songCursor = 0;
      state.status = "song cleared";
    } else if (state.mode === "seq") clearSequence(state);
    return true;
  }

  if (key.name === "up" && state.mode !== "song") return (moveCursor(state, 1, 0), true);
  if (key.name === "down" && state.mode !== "song") return (moveCursor(state, -1, 0), true);
  if (key.name === "left") {
    if (state.mode === "song") state.seqSel = clampI(state.seqSel - 1, SEQS - 1);
    else moveCursor(state, 0, -1);
    return true;
  }
  if (key.name === "right") {
    if (state.mode === "song") state.seqSel = clampI(state.seqSel + 1, SEQS - 1);
    else moveCursor(state, 0, 1);
    return true;
  }
  if (key.name === "up" && state.mode === "song") return (state.seqSel = clampI(state.seqSel - 4, SEQS - 1), true);
  if (key.name === "down" && state.mode === "song") return (state.seqSel = clampI(state.seqSel + 4, SEQS - 1), true);

  if (key.name === "tab") {
    const pages = knobPages(state);
    const page = pages[Math.min(state.knobPage, Math.max(0, pages.length - 1))];
    if (page && page.knobs.length > 0) {
      state.knobSel = (state.knobSel + (key.shift ? page.knobs.length - 1 : 1)) % page.knobs.length;
      state.status = `${page.title} · K${state.knobSel + 1} ${page.knobs[state.knobSel].label}`;
    }
    return true;
  }

  if (key.name === "char" && !key.ctrl && !key.alt && !key.shift) {
    const ch = key.text;
    if (ch === "[") return (adjustKnob(state, -1), true);
    if (ch === "]") return (adjustKnob(state, 1), true);
    if (ch === "p") {
      const pages = knobPages(state);
      if (pages.length > 1) {
        state.knobPage = (state.knobPage + 1) % pages.length;
        state.knobSel = 0;
        state.status = `${pages[state.knobPage].title} knobs`;
      }
      return true;
    }
    if (ch === ",") {
      if (state.mode === "song") state.songCursor = clampI(state.songCursor - 1, Math.max(0, state.project.song.length - 1));
      else if (state.mode === "chop") state.cursor = clampI(state.cursor - 1, Math.max(0, state.slices.length - 2));
      else if (state.mode === "seq") return (moveStep(state, -1), true);
      else return false;
      return true;
    }
    if (ch === ".") {
      if (state.mode === "song") state.songCursor = clampI(state.songCursor + 1, Math.max(0, state.project.song.length - 1));
      else if (state.mode === "chop") state.cursor = clampI(state.cursor + 1, Math.max(0, state.slices.length - 2));
      else if (state.mode === "seq") return (moveStep(state, 1), true);
      else return false;
      return true;
    }
    if (ch === "-") return (switchSeq(state, state.curSeq - 1), true);
    if (ch === "=" || ch === "+") return (switchSeq(state, state.curSeq + 1), true);
    if (ch === "t") return (tapTempo(state), true);
    if (ch === "k") return (deviceControl(state, "padbank"), true);
    if (ch === "n") return (cyclePadSample(state), true);
    if (ch === "o") return (openBrowser(state), true);
    if (ch === "b") return (toggleMute(state), true);
    if (ch === "h") return (toggleNoteOn(state), true);
    if (ch === "u") return (toggleReverse(state), true);
    if (ch === "6") return (toggleSixteen(state), true);
    if (ch === "i") return (openPicker(state, "choose"), true);
    if (ch === "g") return (cycleSwing(state), true);
    if (ch === "m") {
      const p = state.project;
      p.metronome = p.metronome === "off" ? "on" : p.metronome === "on" ? "record" : "off";
      state.status = `metronome ${p.metronome}`;
      return true;
    }
    if (ch === "l") {
      if (state.mode === "record") {
        const rec = state.project.record;
        rec.length = rec.length === "free" ? "seq" : "free";
        state.status = `length: ${rec.length === "seq" ? `SEQ (${seqSeconds(state).toFixed(1)}s)` : "FREE"}`;
      } else if (state.mode === "chop") {
        const i = clampI(REGION_COUNTS.indexOf(state.regions) + 1, REGION_COUNTS.length - 1);
        state.regions = REGION_COUNTS[i === REGION_COUNTS.indexOf(state.regions) ? 0 : i];
        state.chopType = "regions";
        computeSlices(state);
        state.status = `${state.regions} regions`;
      } else cyclePatternLen(state);
      return true;
    }
    if (ch === "?") return (state.help = true, true);
  }

  return false;
}
export function eraseAction(state: State): void {
  if (state.mode === "song") songRemove(state);
  else if (state.mode === "seq") clearPadPattern(state);
  else if (state.mode === "chop") {
    state.chopType = "regions";
    state.regions = 8;
    computeSlices(state);
    state.status = "chop reset to 8 regions";
  } else resetPad(state);
}

export function deviceControl(state: State, id: string): void {
  if (id.startsWith("pad:")) {
    tapPad(state, Number(id.slice(4)));
    return;
  }
  switch (id) {
    case "mode:sample":
      setMode(state, "sample");
      break;
    case "mode:seq":
      setMode(state, "seq");
      break;
    case "mode:padfx":
    case "mode:flexbeat":
    case "mode:fxselect":
      state.status = "Pad FX / Flex Beat / Knob FX are not implemented yet";
      break;
    case "padplay:chop":
      setMode(state, state.mode === "chop" ? "sample" : "chop");
      break;
    case "padplay:mute":
      state.muteMode = !state.muteMode;
      state.status = `mute mode ${state.muteMode ? "on — tap pads to mute them" : "off"}`;
      break;
    case "padplay:noteon":
      toggleNoteOn(state);
      break;
    case "padplay:reverse":
      toggleReverse(state);
      break;
    case "padplay:16levels":
      toggleSixteen(state);
      break;
    case "shift":
      state.shift = !state.shift;
      state.status = `shift ${state.shift ? "on (secondary functions)" : "off"}`;
      break;
    case "padbank":
      switchBank(state, state.shift ? -1 : 1);
      break;
    case "b1":
    case "b2":
    case "b3": {
      const pages = knobPages(state);
      state.knobPage = Math.min(Number(id[1]) - 1, Math.max(0, pages.length - 1));
      state.knobSel = 0;
      state.status = `${pages[state.knobPage]?.title ?? ""} knobs`;
      break;
    }
    case "knob0":
    case "knob1":
    case "knob2":
      state.knobSel = Number(id[4]);
      state.status = `K${state.knobSel + 1} selected — press [ or ] to turn`;
      break;
    case "sampleselect":
      openBrowser(state);
      break;
    case "taptempo":
      tapTempo(state);
      break;
    case "encoder": {
      const pages = knobPages(state);
      if (pages.length > 1) {
        state.knobPage = (state.knobPage + 1) % pages.length;
        state.knobSel = 0;
        state.status = `${pages[state.knobPage].title} knobs`;
      }
      break;
    }
    case "undo":
      doUndo(state);
      break;
    case "redo":
      doRedo(state);
      break;
    case "samplerecord":
      setMode(state, state.mode === "record" ? "sample" : "record");
      break;
    case "seqrecord":
      toggleSeqRecord(state);
      break;
    case "stop":
      stopTransport(state);
      break;
    case "play":
      if (!state.playing) togglePlay(state);
      else state.status = "playing";
      break;
    case "erase":
      eraseAction(state);
      break;
    case "noterepeat":
      toggleNoteRepeat(state);
      break;
    default:
      break;
  }
}
/** Key and mouse handling, then the engine catches up with whatever changed. */
export function onKey(state: State, key: Key): boolean {
  const pad = globalPad(state, state.cursor);
  const project = state.project;
  const before = { ...project.pads[pad] };
  const handled = handleKey(state, key);
  // Undo, redo and reload swap the whole project: those are not knob moves.
  if (state.project === project) automateChanges(state, pad, before);
  syncEngine(state);
  return handled;
}
