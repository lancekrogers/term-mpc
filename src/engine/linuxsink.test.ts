// Sink selection without a device: every player is a stub on a private PATH
// that logs its argv and then either keeps reading stdin (a working sink) or
// exits at once (a missing daemon). macOS is checked through its plan and a
// fake ffmpeg only; nothing here opens CoreAudio, PipeWire or ALSA.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { stopAllChildren } from "../proc.ts";
import { openSink, pipeCommand, sinkOrder, type Sink } from "./sink.ts";

const root = mkdtempSync(join(tmpdir(), "term-mpc-linuxsink-"));
const NAMES = ["pw-cat", "pacat", "paplay", "ffmpeg", "aplay"];
// A loaded machine can take a while to fork a stub; give failures time to show.
process.env.TERM_MPC_SINK_SETTLE_MS = "1500";
const saved = { PATH: process.env.PATH, TERM_MPC_FFMPEG: process.env.TERM_MPC_FFMPEG, TERM_MPC_SINK_BIN: process.env.TERM_MPC_SINK_BIN };
let n = 0;

/**
 * A PATH folder with every player stubbed: those in `working` stay up reading
 * stdin, the rest exit 1. Each logs "<name> <args…>" to the returned log.
 */
function stubs(working: string[], missing: string[] = []): { bin: string; log: string } {
  const bin = join(root, `bin-${++n}`);
  mkdirSync(bin);
  const log = join(bin, "argv.log");
  for (const name of NAMES) {
    if (missing.includes(name)) continue;
    const tail = working.includes(name) ? "exec /bin/cat > /dev/null" : 'echo "no server" >&2\nexit 1';
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "${log}"\n${tail}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  process.env.PATH = bin;
  process.env.TERM_MPC_FFMPEG = join(bin, "ffmpeg");
  return { bin, log };
}
const read = (log: string): string[] => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
/** The log once it has `count` lines (a stub that stays up may not have written yet). */
async function lines(log: string, count = 1): Promise<string[]> {
  for (let i = 0; i < 200 && read(log).length < count; i++) await new Promise((r) => setTimeout(r, 10));
  return read(log);
}
const first = async (log: string, count: number): Promise<string[]> => (await lines(log, count)).map((l) => l.split(" ")[0]);

const opened: Sink[] = [];
async function open(pref: string, os: "mac" | "linux"): Promise<Sink> {
  const sink = await openSink(pref, 0, os);
  opened.push(sink);
  return sink;
}

const RAW_IN = "-hide_banner -loglevel error -f s16le -ar 44100 -ac 2 -i pipe:0";

describe("Linux sinks", () => {
  test("the exact argv each sink starts with", () => {
    const env = { TERM_MPC_FFMPEG: "ffmpeg" };
    const argv = (name: string) => {
      const c = pipeCommand(name, env)!;
      return `${c.cmd} ${c.args.join(" ")}`;
    };
    assert.equal(argv("pw-cat"), "pw-cat --playback --raw --format=s16 --rate=44100 --channels=2 --latency=30ms -");
    assert.equal(argv("pacat"), "pacat --playback --raw --format=s16le --rate=44100 --channels=2 --latency-msec=30 --client-name=term-mpc");
    assert.equal(argv("paplay"), "paplay --playback --raw --format=s16le --rate=44100 --channels=2 --latency-msec=30 --client-name=term-mpc");
    assert.equal(argv("ffmpeg-pulse"), `ffmpeg ${RAW_IN} -f pulse -buffer_duration 30 term-mpc`);
    assert.equal(argv("ffmpeg-alsa"), `ffmpeg ${RAW_IN} -f alsa default`);
    assert.equal(argv("aplay"), "aplay -q -t raw -f S16_LE -r 44100 -c 2 --buffer-time=30000");
    // About 30 ms of device buffering is reported for latency; ALSA via ffmpeg is a guess at twice that.
    assert.equal(pipeCommand("pw-cat", env)!.deviceFrames, 1323);
    assert.equal(pipeCommand("ffmpeg-alsa", env)!.deviceFrames, 2646);
    assert.equal(pipeCommand("nope", env), null);
  });

  test("names: auto walks the platform's chain, ffmpeg its ffmpeg outputs, a single name only itself", () => {
    assert.deepEqual(sinkOrder("auto", "linux", {}), ["pw-cat", "pacat", "paplay", "ffmpeg-pulse", "ffmpeg-alsa", "aplay"]);
    assert.deepEqual(sinkOrder("ffmpeg", "linux", {}), ["ffmpeg-pulse", "ffmpeg-alsa"]);
    for (const name of ["pw-cat", "pacat", "paplay", "ffmpeg-pulse", "ffmpeg-alsa", "aplay"]) assert.deepEqual(sinkOrder(name, "linux", {}), [name]);
    assert.deepEqual(sinkOrder("auto", "linux", { TERM_MPC_SINK_BIN: "/my/helper" })[0], "native", "a named helper still runs first");
    assert.deepEqual(sinkOrder("auto", "mac", { TERM_MPC_SINK_BIN: "/my/helper" }), ["native", "ffmpeg"]);
  });

  test("auto opens pw-cat first, with that argv, paced by the clock", async () => {
    const { log } = stubs(NAMES);
    const sink = await open("auto", "linux");
    assert.equal(sink.kind, "pw-cat");
    assert.equal(sink.deviceFrames, 1323);
    assert.ok(sink.pid);
    assert.deepEqual(await lines(log), ["pw-cat --playback --raw --format=s16 --rate=44100 --channels=2 --latency=30ms -"]);
    const a = sink.consumed();
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, 100));
    const expected = ((performance.now() - t0) * 44100) / 1000;
    const b = sink.consumed();
    assert.ok(Math.abs(b - a - expected) < 44100 * 0.02, `clock pacing ${b - a} vs ${expected}`);
    sink.write(Buffer.alloc(4096));
    await sink.close();
  });

  test("auto falls through each sink that exits, in order, to the first that stays up", async () => {
    const expect: [string[], string, string[]][] = [
      [["pacat", "paplay", "ffmpeg", "aplay"], "pacat", ["pw-cat", "pacat"]],
      [["paplay", "ffmpeg", "aplay"], "paplay", ["pw-cat", "pacat", "paplay"]],
      [["ffmpeg", "aplay"], "ffmpeg-pulse", ["pw-cat", "pacat", "paplay", "ffmpeg"]],
      [["aplay"], "aplay", ["pw-cat", "pacat", "paplay", "ffmpeg", "ffmpeg", "aplay"]],
    ];
    for (const [working, kind, tried] of expect) {
      const { log } = stubs(working);
      const sink = await open("auto", "linux");
      assert.equal(sink.kind, kind);
      assert.deepEqual(await first(log, tried.length), tried);
      await sink.close();
    }
  });

  test("ffmpeg's pulse output failing leaves its alsa output next", async () => {
    // One stub serves both: pulse fails, alsa stays up.
    const { bin, log } = stubs(["aplay"]);
    writeFileSync(
      join(bin, "ffmpeg"),
      `#!/bin/sh\nprintf '%s\\n' "ffmpeg $*" >> "${log}"\ncase "$*" in *"-f pulse"*) exit 1 ;; esac\nexec /bin/cat > /dev/null\n`,
    );
    const sink = await open("ffmpeg", "linux");
    assert.equal(sink.kind, "ffmpeg-alsa");
    assert.deepEqual(await lines(log, 2), [`ffmpeg ${RAW_IN} -f pulse -buffer_duration 30 term-mpc`, `ffmpeg ${RAW_IN} -f alsa default`]);
    await sink.close();
  });

  test("a sink that dies on its first audio counts as failed, and the next is tried", async () => {
    const { bin, log } = stubs(["aplay"]);
    for (const name of ["pw-cat", "pacat", "paplay", "ffmpeg"]) {
      writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "${log}"\n/usr/bin/head -c 4 > /dev/null\nexit 1\n`);
    }
    const sink = await open("auto", "linux");
    assert.equal(sink.kind, "aplay");
    assert.deepEqual(await first(log, 6), ["pw-cat", "pacat", "paplay", "ffmpeg", "ffmpeg", "aplay"]);
    await sink.close();
  });

  test("nothing works: a silent sink whose error names every attempt; missing tools are not spawned", async () => {
    const { log } = stubs([], ["pw-cat", "paplay"]);
    const sink = await open("auto", "linux");
    assert.equal(sink.kind, "none");
    assert.deepEqual(await first(log, 4), ["pacat", "ffmpeg", "ffmpeg", "aplay"]);
    assert.match(sink.error!, /pw-cat: pw-cat not found/);
    assert.match(sink.error!, /pacat exited \(1\): no server/);
    assert.match(sink.error!, /paplay: paplay not found/);
    assert.match(sink.error!, /ffmpeg-alsa exited/);
    assert.match(sink.error!, /aplay exited/);
  });

  test("an explicit name is tried alone", async () => {
    const { log } = stubs(["aplay"]);
    const sink = await open("pacat", "linux");
    assert.equal(sink.kind, "none");
    assert.deepEqual(await first(log, 1), ["pacat"]);
    const ok = await open("aplay", "linux");
    assert.equal(ok.kind, "aplay");
    await ok.close();
  });

  test("native, null and file: behave the same on Linux; auto never builds the helper there", async () => {
    stubs([]);
    process.env.TERM_MPC_SINK_BIN = join(root, "no-such-helper");
    try {
      const native = await open("native", "linux");
      assert.equal(native.kind, "none");
      assert.match(native.error!, /helper/);
      const withHelper = await open("auto", "linux");
      assert.match(withHelper.error!, /^helper/, "a named helper is tried first");
    } finally {
      delete process.env.TERM_MPC_SINK_BIN;
    }
    const auto = await open("auto", "linux");
    assert.doesNotMatch(auto.error!, /helper|cc failed/, "auto never builds the helper on Linux");
    assert.equal((await open("null", "linux")).kind, "null");
    const file = await open(`file:${join(root, "out.raw")}`, "linux");
    assert.equal(file.kind, "file");
    await file.close();
  });
});

describe("macOS sinks are unchanged", () => {
  test("auto is native then ffmpeg's audiotoolbox output, with the same argv as before", () => {
    assert.deepEqual(sinkOrder("auto", "mac"), ["native", "ffmpeg"]);
    assert.deepEqual(sinkOrder("ffmpeg", "mac"), ["ffmpeg"]);
    const c = pipeCommand("ffmpeg", { TERM_MPC_FFMPEG: "ffmpeg" })!;
    assert.equal(`${c.cmd} ${c.args.join(" ")}`, `ffmpeg ${RAW_IN} -f audiotoolbox -`);
    assert.equal(c.deviceFrames, 0);
  });

  test("ffmpeg opens through a fake ffmpeg; a missing helper falls through to it under auto", async () => {
    const { log } = stubs(["ffmpeg"]);
    const sink = await open("ffmpeg", "mac");
    assert.equal(sink.kind, "ffmpeg");
    assert.deepEqual(await lines(log), [`ffmpeg ${RAW_IN} -f audiotoolbox -`]);
    await sink.close();
    process.env.TERM_MPC_SINK_BIN = join(root, "no-such-helper");
    try {
      const auto = await open("auto", "mac");
      assert.equal(auto.kind, "ffmpeg");
      await auto.close();
    } finally {
      delete process.env.TERM_MPC_SINK_BIN;
    }
  });
});

after(async () => {
  for (const sink of opened) await sink.close();
  stopAllChildren();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
