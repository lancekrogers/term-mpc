// The streaming capture path without a device: byte parsing, rate measurement
// and resampling are fed synthetic chunks.
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  defaultMonitorFirst,
  deviceInput,
  InputConverter,
  inputSources,
  listAudioDevices,
  parsePactlSources,
  RateMeter,
  StereoDecoder,
  StreamResampler,
  systemAudioDevice,
} from "./sampler.ts";

function f32Stereo(l: number[], r: number[]): Buffer {
  const out = Buffer.alloc(l.length * 8);
  l.forEach((v, i) => {
    out.writeFloatLE(v, i * 8);
    out.writeFloatLE(r[i], i * 8 + 4);
  });
  return out;
}

function sine(hz: number, rate: number, n: number, offset = 0): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = 0.5 * Math.sin((2 * Math.PI * hz * (i + offset)) / rate);
  return out;
}

describe("streaming input", () => {
  test("StereoDecoder carries partial frames across chunks", () => {
    const bytes = f32Stereo([0.1, 0.2, 0.3], [-0.1, -0.2, -0.3]);
    const d = new StereoDecoder();
    const a = d.push(bytes.subarray(0, 11));
    const b = d.push(bytes.subarray(11, 20));
    const c = d.push(bytes.subarray(20));
    const l = [...a.l, ...b.l, ...c.l];
    const r = [...a.r, ...b.r, ...c.r];
    assert.deepEqual(l.map((v) => Math.round(v * 10)), [1, 2, 3]);
    assert.deepEqual(r.map((v) => Math.round(v * 10)), [-1, -2, -3]);
  });

  test("a silent right channel (mono device) mirrors the left", () => {
    const d = new StereoDecoder();
    const out = d.push(f32Stereo([0.5, -0.25], [0, 0]));
    assert.deepEqual(Array.from(out.r), Array.from(out.l));
  });

  test("RateMeter snaps a measured rate and ignores the first chunk's frames", () => {
    const m = new RateMeter();
    assert.equal(m.add(4096, 0), null);
    let t = 0;
    for (let k = 0; k < 20; k++) {
      t += 1000 * (4800 / 48000) * (1 + (k % 2 ? 0.02 : -0.02));
      m.add(4800, t);
    }
    assert.equal(m.rate, 48000);
  });

  test("StreamResampler keeps pitch and length across chunk boundaries", () => {
    const rs = new StreamResampler();
    const input = sine(1000, 48000, 48000);
    const parts: Float32Array[] = [];
    for (let at = 0; at < input.length; at += 1777) {
      const l = input.subarray(at, at + 1777);
      parts.push(rs.process(l, l, 48000).l);
    }
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    assert.ok(Math.abs(out.length - 44100) <= 3, `length ${out.length}`);
    const ref = sine(1000, 44100, out.length);
    let err = 0;
    for (let i = 0; i < out.length; i++) err = Math.max(err, Math.abs(out[i] - ref[i]));
    assert.ok(err < 0.01, `max error ${err}`);
  });

  test("44.1 kHz input passes through unchanged", () => {
    const rs = new StreamResampler();
    const l = sine(440, 44100, 512);
    assert.equal(rs.process(l, l, 44100).l, l);
  });

  test("InputConverter measures first, then streams without the measuring backlog", () => {
    const conv = new InputConverter();
    const chunk = 960;
    let t = 0;
    let first = -1;
    const sizes: number[] = [];
    for (let k = 0; k < 60; k++) {
      const l = Array.from(sine(500, 48000, chunk, k * chunk));
      const out = conv.push(f32Stereo(l, l), t);
      if (out.length > 0 && first < 0) first = k;
      if (first >= 0) sizes.push(out.reduce((n, a) => n + a.l.length, 0));
      t += 20;
    }
    assert.equal(conv.rate, 48000);
    assert.ok(first > 30, "nothing until about 750 ms were measured");
    assert.ok(sizes.every((n) => n <= Math.ceil((chunk * 44100) / 48000)), `no burst: ${sizes.slice(0, 3)}`);
    const total = sizes.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(total - ((60 - first) * chunk * 44100) / 48000) < 4, `frames ${total}`);
  });

  test("sources: inputs, the system-audio shortcut and Resample", () => {
    const devices = [
      { index: 0, name: "MacBook Pro Microphone" },
      { index: 1, name: "BlackHole 16ch" },
    ];
    assert.equal(systemAudioDevice(devices)?.index, 1);
    const sources = inputSources(devices);
    assert.deepEqual(
      sources.map((s) => [s.kind, s.source, s.index]),
      [
        ["system", "BlackHole 16ch", 1],
        ["device", "MacBook Pro Microphone", 0],
        ["device", "BlackHole 16ch", 1],
        ["resample", "resample", -1],
      ],
    );
    assert.deepEqual(inputSources([]).map((s) => s.kind), ["resample"]);
  });
});

// `pactl list short sources` on a PipeWire laptop with a Bluetooth headset as
// the default output: index, name, driver, sample spec, state.
const PACTL_SOURCES = [
  "47\talsa_output.pci-0000_c4_00.6.analog-stereo.monitor\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED",
  "48\talsa_input.pci-0000_c4_00.6.analog-stereo\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED",
  "92\tbluez_output.AA_BB_CC_DD_EE_FF.1.monitor\tPipeWire\ts16le 2ch 48000Hz\tRUNNING",
  "",
].join("\n");

describe("Linux input (pulse)", () => {
  test("pactl short sources parse to index and name; junk lines are skipped", () => {
    assert.deepEqual(parsePactlSources(PACTL_SOURCES + "Connection failure: Connection refused\n"), [
      { index: 47, name: "alsa_output.pci-0000_c4_00.6.analog-stereo.monitor" },
      { index: 48, name: "alsa_input.pci-0000_c4_00.6.analog-stereo" },
      { index: 92, name: "bluez_output.AA_BB_CC_DD_EE_FF.1.monitor" },
    ]);
    assert.deepEqual(parsePactlSources(""), []);
  });

  test("the default sink's monitor goes first, so it is the system-audio source", () => {
    const devices = defaultMonitorFirst(parsePactlSources(PACTL_SOURCES), "bluez_output.AA_BB_CC_DD_EE_FF.1\n");
    assert.deepEqual(devices.map((d) => d.index), [92, 47, 48]);
    assert.equal(systemAudioDevice(devices)?.index, 92);
    assert.deepEqual(defaultMonitorFirst(parsePactlSources(PACTL_SOURCES), "").map((d) => d.index), [47, 48, 92]);
    const sources = inputSources(devices);
    assert.deepEqual(sources[0], { label: "SYSTEM AUDIO (bluez_output.AA_BB_CC_DD_EE_FF.1.monitor)", source: "bluez_output.AA_BB_CC_DD_EE_FF.1.monitor", index: 92, kind: "system" });
    assert.equal(sources.at(-1)?.kind, "resample");
  });

  test("listing runs pactl; capture then opens the source by name; an unlisted index fails clearly", async () => {
    assert.match(deviceInput(48, "linux") as string, /not a listed source/);
    const dir = mkdtempSync(join(tmpdir(), "term-mpc-pactl-"));
    const fake = join(dir, "pactl");
    writeFileSync(join(dir, "sources.txt"), PACTL_SOURCES);
    writeFileSync(
      fake,
      `#!/bin/sh\ncase "$*" in\n  "list short sources") /bin/cat "${join(dir, "sources.txt")}" ;;\n  get-default-sink) echo alsa_output.pci-0000_c4_00.6.analog-stereo ;;\n  *) exit 1 ;;\nesac\n`,
    );
    chmodSync(fake, 0o755);
    process.env.TERM_MPC_PACTL = fake;
    try {
      const devices = await listAudioDevices("linux");
      assert.deepEqual(devices.map((d) => d.index), [47, 48, 92]);
      assert.deepEqual(deviceInput(48, "linux"), ["-f", "pulse", "-i", "alsa_input.pci-0000_c4_00.6.analog-stereo"]);
      assert.deepEqual(deviceInput(3, "mac"), ["-f", "avfoundation", "-i", ":3"]);
    } finally {
      delete process.env.TERM_MPC_PACTL;
    }
    process.env.TERM_MPC_PACTL = join(dir, "missing-pactl");
    try {
      assert.deepEqual(await listAudioDevices("linux"), [], "no pactl: no devices, no throw");
    } finally {
      delete process.env.TERM_MPC_PACTL;
    }
  });

  test("streaming or recording an unlisted Linux index reports why and starts nothing", async () => {
    // Both read the platform themselves, so they run as Linux in a child.
    const script = [
      `const s = await import(${JSON.stringify(new URL("./sampler.ts", import.meta.url).href)});`,
      `const err = await new Promise((r) => s.streamInput(5, () => {}, r));`,
      `const rec = await s.startRecording("/nonexistent/x.wav", 5).stop();`,
      `console.log(JSON.stringify({ err, rec }));`,
    ].join("\n");
    const out = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, TERM_MPC_PLATFORM: "linux" }, encoding: "utf8" });
    const { err, rec } = JSON.parse(out.stdout);
    assert.match(err, /input 5 is not a listed source/);
    assert.deepEqual(rec, { ok: false, error: "input 5 is not a listed source (pactl list short sources)" });
  });
});

// A stand-in capture helper and ffmpeg: nothing here opens a device.
const FAKE_CAPTURE = `#!/usr/bin/env python3
import os, struct, sys, time, math
open(os.environ["FAKE_PIDS"], "a").write(f"{os.getpid()} {' '.join(sys.argv[1:])}\\n")
mode = os.environ["FAKE_MODE"]
if sys.argv[1] == "--default":
    print("Fake Mic")
    sys.exit(0)
if mode == "missing":
    sys.stderr.write(f'capture: no input device named "{sys.argv[1]}"\\n')
    sys.exit(1)
sys.stderr.write("ready 48000 2\\n")
sys.stderr.flush()
if mode == "empty":
    sys.exit(0)
if mode == "wait":
    time.sleep(30)
    sys.exit(0)
block = b"".join(struct.pack("<ff", 0.5 * math.sin(2 * math.pi * 1000 * i / 48000), 0.5 * math.sin(2 * math.pi * 1000 * i / 48000)) for i in range(4800))
while True:
    sys.stdout.buffer.write(block)
`;

const FAKE_FFMPEG = `#!/bin/sh
echo "$*" >> "$FAKE_FFMPEG_LOG"
case "$*" in
  *list_devices*) printf 'AVFoundation audio devices:\\n[AVFoundation indev @ 0x1] [0] Fake Mic\\n[AVFoundation indev @ 0x1] [1] Other Mic\\n' >&2; exit 1 ;;
esac
exit 1
`;

describe("macOS capture failure paths (stand-in helper)", () => {
  test("missing device, helper that cannot start, zero-length capture, stop before audio, the frame cap, default input", () => {
    const dir = mkdtempSync(join(tmpdir(), "term-mpc-capture-"));
    const capture = join(dir, "capture");
    const ffmpeg = join(dir, "ffmpeg");
    writeFileSync(capture, FAKE_CAPTURE);
    writeFileSync(ffmpeg, FAKE_FFMPEG);
    chmodSync(capture, 0o755);
    chmodSync(ffmpeg, 0o755);
    const script = `
      import { existsSync, readFileSync, writeFileSync } from "node:fs";
      const s = await import(${JSON.stringify(new URL("./sampler.ts", import.meta.url).href)});
      const dir = ${JSON.stringify(dir)};
      const out = {};
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const take = async (mode, index, name, ms, seconds = 5) => {
        process.env.FAKE_MODE = mode;
        const path = dir + "/" + mode + "-" + index + ".wav";
        const rec = s.startRecording(path, index, seconds, name);
        await wait(ms);
        const res = await rec.stop();
        return { ...res, file: existsSync(path) };
      };
      out.missing = await take("missing", 1, "Missing Device", 800);
      out.missingStream = await new Promise((r) => s.streamInput(1, () => {}, r, "Missing Device"));
      out.empty = await take("empty", 0, "Fake Mic", 800);
      out.early = await take("wait", 0, "Fake Mic", 300);
      out.capped = await take("tone", 0, "Fake Mic", 2500, 1);
      out.defaultName = await s.defaultInputName("mac");
      out.findDefault = await s.findInput("default", "mac");
      out.findMissing = await s.findInput("Nope", "mac");
      process.env.TERM_MPC_CAPTURE_BIN = dir + "/no-such-helper";
      out.noHelperOther = await take("tone", 1, "Fake Mic", 800);
      out.noHelperSame = await take("tone", 0, "Fake Mic", 800);
      await wait(300);
      out.pids = readFileSync(process.env.FAKE_PIDS, "utf8").trim().split("\\n").map((l) => l.split(" "));
      out.ffmpeg = existsSync(process.env.FAKE_FFMPEG_LOG) ? readFileSync(process.env.FAKE_FFMPEG_LOG, "utf8").trim().split("\\n") : [];
      console.log(JSON.stringify(out));
      process.exit(0);
    `;
    const env = {
      ...process.env,
      TERM_MPC_PLATFORM: "darwin",
      TERM_MPC_CAPTURE_BIN: capture,
      TERM_MPC_FFMPEG: ffmpeg,
      FAKE_PIDS: join(dir, "pids"),
      FAKE_FFMPEG_LOG: join(dir, "ffmpeg.log"),
    };
    delete env.TERM_MPC_CAPTURE;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8", timeout: 30000 });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);

    assert.equal(out.missing.ok, false);
    assert.match(out.missing.error, /^no audio: capture: no input device named "Missing Device"/);
    assert.equal(out.missing.file, false);
    assert.match(out.missingStream, /no input device named "Missing Device"/);
    const opened = out.ffmpeg.filter((l: string) => !l.includes("list_devices"));
    assert.deepEqual(
      opened,
      ["-hide_banner -loglevel error -nostdin -f avfoundation -i :0 -af pan=stereo|c0=c0|c1=c1 -t 5 -f f32le -"],
      "ffmpeg opened only index 0, where the listing still names Fake Mic; never index 1",
    );

    assert.deepEqual(out.empty, { ok: false, error: "no audio: capture exit 0", file: false });
    assert.deepEqual(out.early, { ok: false, error: "no audio", file: false });

    assert.equal(out.capped.ok, true);
    assert.equal(out.capped.rate, 48000);
    assert.equal(out.capped.bytes, 48000 * 2, "a 1 s take holds exactly 1 s at the reported rate");
    assert.ok(out.pids.some((p: string[]) => p.slice(1).join(" ") === "Fake Mic 1"), "the helper is told the cap too");

    assert.equal(out.defaultName, "Fake Mic");
    assert.deepEqual(out.findDefault, { index: 0, name: "Fake Mic" });
    assert.equal(out.findMissing, null);

    assert.equal(out.noHelperOther.ok, false, "index 1 is not Fake Mic: no fallback");
    assert.match(out.noHelperOther.error, /ENOENT/);
    assert.equal(out.noHelperSame.ok, false);
    assert.match(out.noHelperSame.error, /^no audio: ffmpeg exit 1/, "index 0 is Fake Mic: ffmpeg was tried");

    for (const [pid] of out.pids) {
      let alive = true;
      try {
        process.kill(Number(pid), 0);
      } catch {
        alive = false;
      }
      assert.equal(alive, false, `helper ${pid} still running`);
    }
  });
});
