// npm run demo: records demos/term-mpc.tape with VHS against the real app,
// puts the sound the engine made in that run under the video, checks that the
// run did what the video shows, and only then replaces demos/term-mpc.mp4 and
// demos/term-mpc.gif. Exits 1 if anything fails.
//
//   npm run demo                      the committed tape
//   npm run demo -- --tape <file>     another tape, same checks, nothing published
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyze, calibrate, checkSync, DEMO, report, ROOT, timing, type Result } from "./check.ts";
import { readCapture, shifted, writeWav } from "./media.ts";

const TAPE = join(ROOT, "demos", "term-mpc.tape");
const VHS_LIMIT_MS = 5 * 60 * 1000;
const GIF_SECONDS = 18;
const GIF_LIMIT = 5 * 1024 * 1024;

function fail(message: string): never {
  console.error(`demo: ${message}`);
  process.exit(1);
}

function run(cmd: string, args: string[]): void {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });
  if (r.status !== 0) fail(`${cmd} ${args.slice(0, 4).join(" ")}…: ${(r.stderr || r.error?.message || "").trim().slice(-600)}`);
}

function seed(): void {
  if (DEMO !== "/tmp/term-mpc-demo") fail("the demo folder moved; the launcher pins /tmp/term-mpc-demo");
  rmSync("/tmp/term-mpc-demo", { recursive: true, force: true });
  for (const dir of ["recordings", "projects", "samples", "cache", "out"]) mkdirSync(join(DEMO, dir), { recursive: true });
  const project = JSON.parse(readFileSync(join(ROOT, "content", "demos", "Starter Beat", "project.json"), "utf8"));
  writeFileSync(join(DEMO, "state.json"), JSON.stringify({ ...project, app: { introSeen: true } }, null, 1));
}

/** Runs VHS, collecting when each frame file was written (VHS deletes them when it is done). */
function record(tape: string): Promise<number> {
  const started = Date.now();
  const times = new Map<string, number>();
  const tmp = process.env.TMPDIR || tmpdir();
  const dirs = new Set<string>();
  const poll = () => {
    for (const name of readdirSync(tmp)) {
      if (!/^vhs\d+$/.test(name)) continue;
      const dir = join(tmp, name);
      try {
        if (statSync(dir).birthtimeMs < started - 1000) continue;
        for (const f of readdirSync(dir)) {
          if (!f.startsWith("frame-text-") || times.has(f)) continue;
          times.set(f, statSync(join(dir, f)).mtimeMs);
          dirs.add(dir);
        }
      } catch {
        /* VHS removed it between the listing and the stat */
      }
    }
  };
  const log = join(DEMO, "vhs.log");
  return new Promise((done) => {
    const child = spawn("vhs", [tape], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const watcher = setInterval(poll, 100);
    const limit = setTimeout(() => {
      console.error(`demo: vhs ran past ${VHS_LIMIT_MS / 1000} s; stopping it`);
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, VHS_LIMIT_MS);
    child.on("close", (code) => {
      clearInterval(watcher);
      clearTimeout(limit);
      writeFileSync(log, out);
      if (dirs.size > 1) fail(`frames from ${dirs.size} VHS runs at once; run the demo alone`);
      const frames = [...times.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, t]) => t);
      writeFileSync(join(DEMO, "frames.json"), JSON.stringify(frames));
      if (code !== 0) console.error(out.trim().split("\n").slice(-8).join("\n"));
      done(code ?? 1);
    });
  });
}

/** The VHS video on the capture times, with the capture under it. */
function build(frames: number[], audioDelay: number, length: number, file: string): void {
  const stills = join(DEMO, "stills");
  mkdirSync(stills, { recursive: true });
  run("ffmpeg", ["-v", "error", "-i", join(DEMO, "video.mp4"), "-fps_mode", "passthrough", join(stills, "%05d.png")]);
  const lines = ["ffconcat version 1.0"];
  frames.forEach((t, i) => {
    const next = frames[i + 1] ?? frames[0] + length * 1000;
    lines.push(`file '${join(stills, String(i + 1).padStart(5, "0"))}.png'`, `duration ${((next - t) / 1000).toFixed(4)}`);
  });
  writeFileSync(join(DEMO, "frames.ffconcat"), lines.join("\n") + "\n");
  const wav = join(DEMO, "aligned.wav");
  writeWav(wav, shifted(readCapture(join(DEMO, "capture.raw")), audioDelay, length));
  run("ffmpeg", [
    "-v", "error", "-y",
    "-f", "concat", "-safe", "0", "-i", join(DEMO, "frames.ffconcat"),
    "-i", wav,
    "-vf", "fps=25,format=yuv420p",
    "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-tune", "animation",
    "-c:a", "aac", "-b:a", "192k",
    "-t", length.toFixed(3), "-movflags", "+faststart",
    file,
  ]);
}

function gif(video: string, from: number, file: string): void {
  const palette = join(DEMO, "palette.png");
  const cut = ["-ss", from.toFixed(2), "-t", String(GIF_SECONDS), "-i", video];
  const scale = "fps=12,scale=760:-1:flags=lanczos";
  run("ffmpeg", ["-v", "error", "-y", ...cut, "-vf", `${scale},palettegen=max_colors=64:stats_mode=diff`, palette]);
  run("ffmpeg", ["-v", "error", "-y", ...cut, "-i", palette, "-lavfi", `${scale}[x];[x][1:v]paletteuse=dither=none:diff_mode=rectangle`, file]);
}

async function main(): Promise<void> {
  const at = process.argv.indexOf("--tape");
  const tape = at >= 0 ? resolve(process.argv[at + 1] ?? fail("--tape needs a file")) : TAPE;
  const publish = tape === TAPE;
  for (const tool of ["vhs", "ttyd", "ffmpeg", "ffprobe", "perl"]) {
    if (spawnSync("which", [tool]).status !== 0) fail(`${tool} is not installed`);
  }
  seed();
  console.log(`recording ${tape.startsWith(ROOT) ? tape.slice(ROOT.length + 1) : "the given tape"} …`);
  const vhsCode = await record(tape);
  const results: Result[] = [
    { name: "VHS ran the tape: every Wait+Screen matched", ok: vhsCode === 0, detail: `vhs exit ${vhsCode}` },
  ];
  const checked = analyze();
  results.push(...checked.results);
  const t = timing();
  results.push(...t.results);
  const out = join(DEMO, "out", "term-mpc.mp4");
  const outGif = join(DEMO, "out", "term-mpc.gif");
  if (t.timing && existsSync(join(DEMO, "capture.raw"))) {
    const cal = calibrate(t.timing, checked.parts);
    results.push(...cal.results);
    const delay = t.timing.audioDelay + cal.offset;
    build(t.timing.frames, delay, t.timing.length, out);
    results.push(...checkSync(out, checked.parts, delay));
    if (checked.parts.length === 3) {
      gif(out, Math.max(0, checked.parts[1][0] + delay - 1), outGif);
      const size = statSync(outGif).size;
      results.push({ name: "the GIF is small enough for a README", ok: size <= GIF_LIMIT, detail: `${(size / 1024 / 1024).toFixed(2)} MB` });
    }
  }
  const ok = report(results);
  if (!ok) process.exit(1);
  if (!publish) {
    console.log(`not the committed tape: left the results in ${join(DEMO, "out")}`);
    return;
  }
  copyFileSync(out, join(ROOT, "demos", "term-mpc.mp4"));
  copyFileSync(outGif, join(ROOT, "demos", "term-mpc.gif"));
  const mb = (f: string) => (statSync(f).size / 1024 / 1024).toFixed(2);
  console.log(`wrote demos/term-mpc.mp4 (${mb(out)} MB) and demos/term-mpc.gif (${mb(outGif)} MB)`);
}

await main();
