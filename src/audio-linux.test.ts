// The per-hit fallback as it runs on Linux: the platform is set to linux and
// PATH holds only a fake pw-cat that logs its argv and exits. No sound.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "term-mpc-audio-linux-"));
const bin = join(dir, "bin");
mkdirSync(bin);
const log = join(dir, "argv.log");
writeFileSync(join(bin, "pw-cat"), `#!/bin/sh\nprintf '%s\\n' "pw-cat $*" >> "${log}"\n`);
chmodSync(join(bin, "pw-cat"), 0o755);
writeFileSync(join(bin, "ffmpeg"), "#!/bin/sh\nexit 1\n");
chmodSync(join(bin, "ffmpeg"), 0o755);

// Read on first use, so set before the import.
process.env.TERM_MPC_PLATFORM = "linux";
process.env.PATH = bin;
delete process.env.TERM_MPC_AFPLAY;
delete process.env.TERM_MPC_FFMPEG;

const { audioBackend, defaultSound, playFile, triggerSample } = await import("./audio.ts");
const { stopAllChildren } = await import("./proc.ts");

const sample = { name: "k.wav", path: "/s/k.wav", sampleRate: 44100, channels: 1, bits: 16, duration: 0.5, peaks: new Float32Array(0), gain: 1 };
const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
async function waitLines(n: number): Promise<string[]> {
  for (let i = 0; i < 100 && lines().length < n; i++) await new Promise((r) => setTimeout(r, 20));
  return lines();
}

test("the backend names pw-cat as the fallback player", () => {
  const b = audioBackend();
  assert.equal(b.player, "pw-cat");
  assert.equal(b.afplay, true);
  assert.equal(b.ffmpeg, true);
});

test("a hit and a one-shot play through pw-cat at their level; tune and length are not passed", async () => {
  const child = triggerSample(sample, { ...defaultSound(), level: 0.5, tune: 0.9, end: 0.5 }, () => {});
  assert.ok(child);
  playFile("/s/tick.wav", 0.25);
  const got = await waitLines(2);
  assert.deepEqual(got.sort(), ["pw-cat -p --volume=0.250 /s/tick.wav", "pw-cat -p --volume=0.500 /s/k.wav"]);
});

test("with no player a hit is silent, returns null, and says once what to install", () => {
  const script = [
    `const a = await import(${JSON.stringify(new URL("./audio.ts", import.meta.url).href)});`,
    `const said = [];`,
    `a.setAudioErrorHandler((m) => said.push(m));`,
    `const s = ${JSON.stringify({ ...sample, peaks: undefined })};`,
    `const hits = [a.triggerSample(s, a.defaultSound(), () => {}), a.triggerSample(s, a.defaultSound(), () => {})];`,
    `console.log(JSON.stringify({ hits, said, backend: a.audioBackend() }));`,
  ].join("\n");
  const out = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, PATH: join(dir, "empty") },
    encoding: "utf8",
  });
  const { hits, said, backend } = JSON.parse(out.stdout);
  assert.deepEqual(hits, [null, null]);
  assert.deepEqual(said, ["no sound: no player found (install pipewire, pulseaudio-utils or alsa-utils)"]);
  assert.equal(backend.afplay, false);
});

test("an afplay-compatible command on PATH still takes every hit, with afplay's flags", async () => {
  const shimDir = join(dir, "shim");
  mkdirSync(shimDir);
  const shimLog = join(dir, "shim.log");
  writeFileSync(join(shimDir, "afplay"), `#!/bin/sh\nprintf '%s\\n' "afplay $*" >> "${shimLog}"\n`);
  writeFileSync(join(shimDir, "pw-cat"), "#!/bin/sh\n");
  chmodSync(join(shimDir, "afplay"), 0o755);
  chmodSync(join(shimDir, "pw-cat"), 0o755);
  const script = [
    `const a = await import(${JSON.stringify(new URL("./audio.ts", import.meta.url).href)});`,
    `const s = ${JSON.stringify({ ...sample, peaks: undefined })};`,
    `a.triggerSample(s, { ...a.defaultSound(), level: 0.5, end: 0.5 }, () => {});`,
    `console.log(a.audioBackend().player);`,
    `setTimeout(() => {}, 300);`,
  ].join("\n");
  const out = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, PATH: shimDir }, encoding: "utf8" });
  assert.equal(out.stdout.trim(), "afplay");
  for (let i = 0; i < 100 && !existsSync(shimLog); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(readFileSync(shimLog, "utf8").trim(), "afplay -t 0.250 -v 0.500 /s/k.wav");
});

after(() => stopAllChildren());
