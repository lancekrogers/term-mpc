// npm run demo:song: records demos/song.tape with VHS against the real app,
// starting from an empty project and following only the in-app first-song
// guide, then checks the run (demos/song-check.ts). Only when every check
// passes does it replace demos/first-song.gif. Exits 1 if anything fails.
//
//   npm run demo:song                      the committed tape
//   npm run demo:song -- --tape <file>     another tape, same checks, nothing published
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { newProject } from "../src/model.ts";
import { report, ROOT } from "./check.ts";
import { SONG_DEMO, songChecks } from "./song-check.ts";

const TAPE = join(ROOT, "demos", "song.tape");
const VHS_LIMIT_MS = 6 * 60 * 1000;
const GIF = join(ROOT, "demos", "first-song.gif");
const GIF_LIMIT = 6 * 1024 * 1024;

function fail(message: string): never {
  console.error(`demo:song: ${message}`);
  process.exit(1);
}

/** An empty project waiting in the working slot, and an app that has never shown its intro. */
function seed(): void {
  if (SONG_DEMO !== "/tmp/term-mpc-demo-song") fail("the demo folder moved; the launcher pins /tmp/term-mpc-demo-song");
  rmSync("/tmp/term-mpc-demo-song", { recursive: true, force: true });
  for (const dir of ["recordings", "projects/.working", "samples", "cache"]) mkdirSync(join(SONG_DEMO, dir), { recursive: true });
  writeFileSync(join(SONG_DEMO, "projects", ".working", "project.json"), JSON.stringify(newProject("Untitled"), null, 1));
  writeFileSync(join(SONG_DEMO, "projects", "settings.json"), JSON.stringify({ last: ".working", app: { introSeen: false } }, null, 2));
}

function record(tape: string): Promise<number> {
  return new Promise((done) => {
    const child = spawn("vhs", [tape], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const limit = setTimeout(() => {
      console.error(`demo:song: vhs ran past ${VHS_LIMIT_MS / 1000} s; stopping it`);
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, VHS_LIMIT_MS);
    child.on("close", (code) => {
      clearTimeout(limit);
      writeFileSync(join(SONG_DEMO, "vhs.log"), out);
      if (code !== 0) console.error(out.trim().split("\n").slice(-6).join("\n"));
      done(code ?? 1);
    });
  });
}

/** The whole run at three times speed: short enough to watch, small enough for the README. */
function gif(video: string, file: string): void {
  const palette = join(SONG_DEMO, "palette.png");
  const filter = "setpts=PTS/3,fps=8,scale=760:-1:flags=lanczos";
  const run = (args: string[]) => {
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8" });
    if (r.status !== 0) fail(`ffmpeg: ${r.stderr.trim().slice(-400)}`);
  };
  run(["-i", video, "-vf", `${filter},palettegen=max_colors=48:stats_mode=diff`, palette]);
  run(["-i", video, "-i", palette, "-lavfi", `${filter}[x];[x][1:v]paletteuse=dither=none:diff_mode=rectangle`, file]);
}

async function main(): Promise<void> {
  const at = process.argv.indexOf("--tape");
  const tape = at >= 0 ? resolve(process.argv[at + 1] ?? fail("--tape needs a file")) : TAPE;
  const publish = tape === TAPE;
  for (const tool of ["vhs", "ttyd", "ffmpeg"]) {
    if (spawnSync("which", [tool]).status !== 0) fail(`${tool} is not installed`);
  }
  seed();
  console.log(`recording ${tape.startsWith(ROOT) ? tape.slice(ROOT.length + 1) : "the given tape"} …`);
  const results = songChecks(await record(tape));
  let out = "";
  if (publish && results.every((r) => r.ok)) {
    out = join(SONG_DEMO, "first-song.gif");
    gif(join(SONG_DEMO, "song.mp4"), out);
    const size = statSync(out).size;
    results.push({ name: "the GIF is small enough for a README", ok: size <= GIF_LIMIT, detail: `${(size / 1024 / 1024).toFixed(2)} MB` });
  }
  if (!report(results)) process.exit(1);
  if (!publish) {
    console.log(`not the committed tape: left the run in ${SONG_DEMO}`);
    return;
  }
  copyFileSync(out, GIF);
  console.log(`wrote demos/first-song.gif (${(statSync(GIF).size / 1024 / 1024).toFixed(2)} MB)`);
}

await main();
