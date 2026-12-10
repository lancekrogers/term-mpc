// The capture sink: the engine's output stream written to a file, paced by
// the wall clock, with a start stamp beside it. No device is opened.
import assert from "node:assert";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sharedAudio } from "../audiofile.ts";
import { EngineHost } from "./host.ts";
import { openSink, type FileStamp } from "./sink.ts";

const dir = mkdtempSync(join(tmpdir(), "term-mpc-filesink-"));
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stampOf = (path: string): FileStamp => JSON.parse(readFileSync(`${path}.json`, "utf8"));

async function until(check: () => boolean, ms: number, label: string): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${label}`);
    await delay(10);
  }
}

test("file sink: consumption follows the clock but never passes what was written", async () => {
  const path = join(dir, "direct.raw");
  const before = Date.now();
  const sink = await openSink(`file:${path}`, 512);
  assert.equal(sink.kind, "file");
  assert.equal(sink.pid, null);
  const stamp = stampOf(path);
  assert.ok(stamp.startEpochMs >= before && stamp.startEpochMs <= Date.now());
  assert.deepEqual([stamp.format, stamp.sampleRate, stamp.channels, stamp.leadFrames, stamp.worker], ["s16le", 44100, 2, 512, false]);
  assert.equal(stamp.frames, undefined);

  assert.equal(sink.consumed(), 0, "nothing written, nothing consumed");
  sink.write(Buffer.alloc(441 * 4));
  await delay(50);
  assert.equal(sink.consumed(), 441, "capped at the frames written");
  sink.write(Buffer.alloc(44100 * 4));
  const c = sink.consumed();
  assert.ok(c > 441 && c < 44100, `${c} follows the clock`);

  await sink.close();
  assert.equal(statSync(path).size, (441 + 44100) * 4);
  const closed = stampOf(path);
  assert.equal(closed.frames, 441 + 44100);
  assert.ok((closed.endEpochMs ?? 0) >= closed.startEpochMs);
  sink.write(Buffer.alloc(16));
  assert.equal(statSync(path).size, (441 + 44100) * 4, "nothing after close");
});

test("file sink that cannot open is a silent none sink with the reason", async () => {
  const sink = await openSink(`file:${join(dir, "missing-dir", "x.raw")}`);
  assert.equal(sink.kind, "none");
  assert.match(sink.error ?? "", /file sink/);
});

test("worker engine renders a hit into the capture in real time", async () => {
  const path = join(dir, "worker.raw");
  const host = await EngineHost.start({ mode: "worker", sink: `file:${path}`, lead: 1024 });
  assert.equal(host.mode, "worker");
  assert.equal(host.sinkKind, "file");
  const t0 = Date.now();
  await delay(300);
  const a = sharedAudio(4410);
  for (let i = 0; i < a.frames; i++) a.l[i] = a.r[i] = 0.5 * Math.sin((2 * Math.PI * 441 * i) / 44100);
  host.send({ type: "loadSample", id: "t", l: a.l, r: a.r });
  host.send({ type: "setPad", pad: 0, params: { sample: "t" } });
  const hitAt = Date.now();
  host.send({ type: "padDown", pad: 0, vel: 127 });
  await delay(400);
  await host.close();
  const elapsed = (Date.now() - t0) / 1000;

  const pcm = new Int16Array(new Uint8Array(readFileSync(path)).buffer);
  const frames = pcm.length / 2;
  const stamp = stampOf(path);
  assert.equal(stamp.worker, true);
  assert.equal(stamp.frames, frames);
  assert.ok(Math.abs(frames / 44100 - elapsed) < 0.15, `${frames} frames in ${elapsed.toFixed(3)} s`);
  let first = -1;
  for (let i = 0; i < frames; i++) {
    if (Math.abs(pcm[i * 2]) > 1000) {
      first = i;
      break;
    }
  }
  assert.ok(first > 0, "the hit is in the capture");
  const due = ((hitAt - stamp.startEpochMs) / 1000) * 44100 + stamp.leadFrames;
  assert.ok(Math.abs(first - due) < 0.06 * 44100, `onset at frame ${first}, expected near ${Math.round(due)}`);
});

test("SIGTERM leaves a complete capture behind", async () => {
  const path = join(dir, "term.raw");
  const probe = join(dir, "probe.mts");
  const hostUrl = new URL("./host.ts", import.meta.url).href;
  writeFileSync(
    probe,
    `const { EngineHost } = await import(${JSON.stringify(hostUrl)});\n` +
      `const host = await EngineHost.start({ mode: "worker", sink: ${JSON.stringify(`file:${path}`)} });\n` +
      `console.log("READY " + host.sinkKind);\n` +
      `setInterval(() => {}, 1000);\n`,
  );
  const child = spawn(process.execPath, [probe], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout?.on("data", (d) => (out += String(d)));
  await until(() => out.includes("READY"), 5000, "probe ready");
  assert.ok(out.includes("READY file"), out);
  await delay(500);
  child.kill("SIGTERM");
  const code = await new Promise<number | null>((r) => child.once("exit", (c) => r(c)));
  assert.equal(code, 143);
  assert.ok(existsSync(`${path}.json`));
  const size = statSync(path).size;
  assert.equal(size % 4, 0, "whole frames only");
  assert.ok(size / 4 / 44100 > 0.4, `${size / 4} frames captured before the signal`);
});

test("file sink: past TERM_MPC_SINK_FILE_MAX_SEC nothing more reaches the disk, but frames still count", async () => {
  const path = join(dir, "capped.raw");
  process.env.TERM_MPC_SINK_FILE_MAX_SEC = "1";
  try {
    const sink = await openSink(`file:${path}`);
    const second = Buffer.alloc(44100 * 4, 1);
    sink.write(second.subarray(0, 30000 * 4));
    sink.write(second);
    sink.write(second);
    await sink.close();
    assert.equal(statSync(path).size, 44100 * 4);
    assert.equal(stampOf(path).frames, 30000 + 2 * 44100);
  } finally {
    delete process.env.TERM_MPC_SINK_FILE_MAX_SEC;
  }
});
