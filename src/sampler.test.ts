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
