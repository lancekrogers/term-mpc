// Checks a first-song run in /tmp/term-mpc-demo-song against what
// demos/song.tape does by following the in-app guide. Every check fails
// closed: a missing file or measurement is a failure.
//
//   node --experimental-strip-types demos/song-check.ts   re-checks the last run
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { join } from "node:path";
import { readWav } from "../src/audiofile.ts";
import { loadWav } from "../src/wav.ts";
import { report, ROOT, type Result } from "./check.ts";

export const SONG_DEMO = "/tmp/term-mpc-demo-song";

/** What the tape does, as the checks expect to find it. */
export const SONG_TAPE = {
  /** Two launches: the run, then a relaunch that must reopen the saved project. */
  launches: 2,
  project: "First Song",
  wav: "first-song.wav",
  /** The guide's steps, as its panel titles them, in order. */
  steps: ["Sounds on the pads", "A beat in SEQ 1", "Record a sample", "A second sequence", "Chain them in SONG", "Export a mixdown", "Save the project"],
  /** Pads (0-based) the tape taps into SEQ 1 and SEQ 2. */
  pads: [
    [0, 1, 2],
    [0, 3, 15],
  ],
  /** The pad (0-based) the tape resamples SEQ 1 onto. */
  resampled: 15,
  minNotes: 8,
  song: [0, 1],
  /** Seconds the mixdown may run past the song's bars, beyond the longest sample it plays (release tails). */
  tail: 2,
};

const read = (name: string) => readFileSync(join(SONG_DEMO, name), "utf8");
const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-9));

function rmsOf(l: Float32Array, r: Float32Array, from: number, to: number): number {
  let e = 0;
  for (let i = from; i < to; i++) e += (l[i] * l[i] + r[i] * r[i]) / 2;
  return to > from ? Math.sqrt(e / (to - from)) : 0;
}

/** Every position of `needle` in `text`. */
function positions(text: string, needle: string): number[] {
  const out: number[] = [];
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) out.push(at);
  return out;
}

export function songChecks(vhsCode: number): Result[] {
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push({ name, ok, detail });
  const guard = (name: string, run: () => void) => {
    try {
      run();
    } catch (err) {
      check(name, false, (err as Error).message);
    }
  };
  check("VHS ran the tape: every Wait+Screen matched", vhsCode === 0, `vhs exit ${vhsCode}`);

  // ---- both launches of the app ----
  for (let n = 1; n <= SONG_TAPE.launches; n++) {
    guard(`launch ${n} exited 0 with nothing on stderr`, () => {
      const code = read(`run${n}.exit`).trim();
      const err = read(`run${n}.stderr`).trim();
      check(`launch ${n} exited 0 with nothing on stderr`, code === "0" && err === "", `exit ${code}; stderr ${err.slice(0, 200) || "empty"}`);
    });
    guard(`launch ${n} left no process`, () => {
      const pid = Number(read(`run${n}.pid`).trim());
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      check(`launch ${n} left no process`, Number.isInteger(pid) && pid > 0 && !alive, alive ? `pid ${pid} still running` : `pid ${pid} gone`);
    });
  }
  check("no third launch", !existsSync(join(SONG_DEMO, `run${SONG_TAPE.launches + 1}.pid`)), "the tape launches the app exactly twice");
  const left = (spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout ?? "").split("\n").filter((l) => l.includes(`${SONG_DEMO}/`));
  check("nothing runs from the demo folder", left.length === 0, left.join("; ") || "none");
  check(
    "no input device or file conversion was attempted",
    !existsSync(join(SONG_DEMO, "ffmpeg-calls.log")),
    existsSync(join(SONG_DEMO, "ffmpeg-calls.log")) ? read("ffmpeg-calls.log").slice(0, 200) : "the ffmpeg stub was never called",
  );

  // ---- what the guide showed ----
  let screen = "";
  guard("the guide showed each step, then marked it done, in order", () => {
    screen = read("song.txt");
    const rows: string[] = [];
    let last = -1;
    let ok = true;
    SONG_TAPE.steps.forEach((title, i) => {
      const shown = positions(screen, `▸ ${title}`);
      const done = positions(screen, `✓ ${title}`);
      const firstShown = shown[0] ?? -1;
      const firstDone = done.find((p) => p > firstShown) ?? -1;
      const step = firstShown > last && firstDone > firstShown && screen.includes(`FIRST SONG ${i + 1}/${SONG_TAPE.steps.length}`);
      ok &&= step;
      rows.push(`${i + 1} ${title}: ${step ? "shown, then done" : firstShown < 0 ? "never shown" : firstDone < 0 ? "never done" : "out of order"}`);
      if (firstShown >= 0) last = firstDone >= 0 ? firstDone : firstShown;
    });
    check("the guide showed each step, then marked it done, in order", ok, rows.join("; "));
    check("the guide ended with every step done", screen.includes("FIRST SONG  done") && screen.includes("Your first song is done."), screen.includes("FIRST SONG  done") ? "done shown" : "never reached done");
  });

  // ---- the saved project ----
  let wavSeconds = NaN;
  let longest = NaN;
  guard("the saved project has the two recorded sequences and the song", () => {
    const saved = JSON.parse(read(join("projects", SONG_TAPE.project, "project.json")));
    const settings = JSON.parse(read(join("projects", "settings.json")));
    const seqs = saved.sequences as { bars: number; bpm: number; events: { pad: number; tick: number }[] }[];
    const detail: string[] = [];
    let ok = true;
    SONG_TAPE.pads.forEach((pads, i) => {
      const events = seqs[i].events;
      const used = [...new Set(events.map((e) => e.pad))].sort((a, b) => a - b);
      const right = events.length >= SONG_TAPE.minNotes && JSON.stringify(used) === JSON.stringify(pads);
      ok &&= right;
      detail.push(`SEQ ${i + 1}: ${events.length} events on pads ${used.map((p) => p + 1).join(",")}`);
    });
    const others = seqs.slice(2).filter((s) => s.events.length > 0).length;
    check("the saved project has events in two sequences, from the pads the tape tapped", ok && others === 0, `${detail.join("; ")}; ${others} other sequences with events`);
    check("the saved song chains SEQ 1 then SEQ 2", JSON.stringify(saved.song) === JSON.stringify(SONG_TAPE.song), `song ${JSON.stringify(saved.song)}`);
    check("the app reopens the saved project next time", settings.last === SONG_TAPE.project && saved.name === SONG_TAPE.project, `settings.last ${settings.last}, name ${saved.name}`);
    const counts = [...screen.matchAll(/(\d+) notes? recorded into SEQ (\d+) \((\d+) in it\)/g)];
    const finalFor = (seq: number) => counts.filter((m) => Number(m[2]) === seq).pop();
    const told = [1, 2].map((s) => Number(finalFor(s)?.[3] ?? NaN));
    check(
      "the status line's note counts match what was saved",
      told.every((n, i) => n === seqs[i].events.length),
      `status said ${told.join(" and ")}; saved ${seqs[0].events.length} and ${seqs[1].events.length}`,
    );
    const lib = (saved.library as { id: string; path: string }[]).find((e) => e.id === saved.pads[SONG_TAPE.resampled].sample);
    const file = lib ? join(SONG_DEMO, "projects", SONG_TAPE.project, lib.path) : "";
    const take = file && existsSync(file) ? readWav(file) : null;
    const level = take ? db(rmsOf(take.l, take.r, 0, take.frames)) : -Infinity;
    check(
      "pad 16 holds SEQ 1 resampled, saved inside the project and not silent",
      !!lib && /^\.\/samples\/resample-seq1[^/]*\.wav$/.test(lib.path) && level > -40,
      lib ? `${lib.path}: ${take ? `${(take.frames / 44100).toFixed(2)} s, RMS ${level.toFixed(1)} dBFS` : "missing"}` : "pad 16 has no sample",
    );
    const beat = (s: (typeof seqs)[number]) => (s.bars * 4 * 60) / (saved.bpmMode === "seq" ? s.bpm : saved.bpm);
    const played = new Set((saved.song as number[]).flatMap((i) => seqs[i].events.map((e) => e.pad)));
    const where = (path: string) => (path.startsWith("./") ? join(SONG_DEMO, "projects", SONG_TAPE.project, path) : join(ROOT, path));
    longest = Math.max(
      ...[...played].map((pad) => {
        const entry = (saved.library as { id: string; path: string }[]).find((e) => e.id === saved.pads[pad].sample);
        return entry ? (loadWav(where(entry.path))?.duration ?? NaN) : NaN;
      }),
    );
    wavSeconds = (saved.song as number[]).reduce((t, i) => t + beat(seqs[i]), 0);
  });

  // ---- the exported mixdown ----
  guard("the exported WAV is the song, with sound in both sequences", () => {
    const path = join(SONG_DEMO, "recordings", SONG_TAPE.wav);
    const info = loadWav(path);
    const audio = readWav(path);
    if (!info || !audio) throw new Error(`${SONG_TAPE.wav} is missing or not a WAV`);
    const secs = audio.frames / info.sampleRate;
    check(
      "the exported WAV lasts as long as the song",
      Number.isFinite(wavSeconds) && Number.isFinite(longest) && secs >= wavSeconds - 0.05 && secs <= wavSeconds + longest + SONG_TAPE.tail,
      `${secs.toFixed(2)} s for ${wavSeconds.toFixed(2)} s of bars; the longest sample it plays is ${longest.toFixed(2)} s, so it may ring to ${(wavSeconds + longest + SONG_TAPE.tail).toFixed(2)} s`,
    );
    const half = Math.floor((wavSeconds / 2) * info.sampleRate);
    const first = db(rmsOf(audio.l, audio.r, 0, half));
    const second = db(rmsOf(audio.l, audio.r, half, Math.min(audio.frames, 2 * half)));
    check("the exported WAV has sound in both halves", first > -40 && second > -40, `RMS ${first.toFixed(1)} dBFS (SEQ 1), ${second.toFixed(1)} dBFS (SEQ 2); ${info.bits}-bit ${info.sampleRate} Hz`);
  });

  // ---- the relaunch ----
  guard("the relaunch shows the saved project", () => {
    const saved = screen.lastIndexOf(`saved project ${SONG_TAPE.project}`);
    const loaded = screen.indexOf(`loaded ${SONG_TAPE.project}`, Math.max(0, saved));
    check("the relaunch shows the saved project", saved >= 0 && loaded > saved, saved < 0 ? "the save never showed" : loaded < 0 ? `no "loaded ${SONG_TAPE.project}" after the save` : `"loaded ${SONG_TAPE.project}" on screen after the relaunch`);
  });

  guard("nothing private on screen", () => {
    const all = screen;
    const needles = ["/Users/", homedir(), userInfo().username, hostname().split(".")[0], ROOT].filter((n) => n.length >= 4);
    const found = needles.filter((n) => all.includes(n));
    check("nothing private on screen", found.length === 0 && all.includes("MPC SAMPLE"), found.length ? `found ${found.length} private string(s)` : `${all.length} chars of screen text, no home path, user or host name`);
  });
  return results;
}

if (import.meta.main) process.exit(report(songChecks(Number(process.argv[2] ?? 0))) ? 0 : 1);
