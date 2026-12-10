// The streaming capture path without a device: byte parsing, rate measurement
// and resampling are fed synthetic chunks.
import assert from "node:assert";
import { describe, test } from "node:test";
import { InputConverter, inputSources, RateMeter, StereoDecoder, StreamResampler, systemAudioDevice } from "./sampler.ts";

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
