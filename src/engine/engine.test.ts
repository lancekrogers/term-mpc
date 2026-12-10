// Offline renders: every pad parameter is checked by measuring the output, so
// a parameter the engine ignores fails its test.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { cutoffValue, newProject, type Pad } from "../model.ts";
import { SR } from "./dsp.ts";
import { Engine, type EngineCommand, type FxSlot, type Sequencer, type TriggerSink } from "./engine.ts";

// ---- signals ----

const frames = (sec: number) => Math.round(sec * SR);
function sine(hz: number, sec: number, amp = 0.5): Float32Array {
  const out = new Float32Array(frames(sec));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return out;
}
function mix(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(Math.max(...parts.map((p) => p.length)));
  for (const p of parts) for (let i = 0; i < p.length; i++) out[i] += p[i];
  return out;
}
function impulse(len: number, at: number): Float32Array {
  const out = new Float32Array(len);
  out[at] = 1;
  return out;
}
function concat(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

// ---- measurements ----

function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
}
function crossingsPerSec(x: Float32Array, from: number, to: number): number {
  let n = 0;
  for (let i = from + 1; i < to; i++) if ((x[i - 1] < 0 && x[i] >= 0) || (x[i - 1] >= 0 && x[i] < 0)) n++;
  return (n * SR) / (to - from);
}
function onset(x: Float32Array, threshold = 1e-3): number {
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > threshold) return i;
  return -1;
}
function lastSound(x: Float32Array, threshold = 1e-3): number {
  for (let i = x.length - 1; i >= 0; i--) if (Math.abs(x[i]) > threshold) return i;
  return -1;
}
/** Amplitude of one frequency (Goertzel). */
function tone(x: Float32Array, hz: number, from: number, to: number): number {
  const w = (2 * Math.PI * hz) / SR;
  const c = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < to; i++) {
    const s0 = x[i] + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (2 * Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2))) / (to - from);
}

// ---- engine helpers ----

function engine(samples: Record<string, Float32Array>): Engine {
  const e = new Engine();
  for (const [id, l] of Object.entries(samples)) e.apply({ type: "loadSample", id, l, r: l.slice() });
  return e;
}
function setPad(e: Engine, pad: number, params: Partial<Pad>): void {
  e.apply({ type: "setPad", pad, params });
}
function hit(e: Engine, pad: number, vel = 127, slice?: number): void {
  e.apply({ type: "padDown", pad, vel, ...(slice === undefined ? {} : { slice }) } as EngineCommand);
}
function render(e: Engine, sec: number, block = 256): { l: Float32Array; r: Float32Array } {
  const n = frames(sec);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  const bl = new Float32Array(block);
  const br = new Float32Array(block);
  for (let at = 0; at < n; at += block) {
    const k = Math.min(block, n - at);
    e.process(bl, br, k);
    l.set(bl.subarray(0, k), at);
    r.set(br.subarray(0, k), at);
  }
  return { l, r };
}
/** Renders one hit of a pad configured with `params` on a fresh engine. */
function play(sample: Float32Array, params: Partial<Pad>, sec: number, vel = 127): Float32Array {
  const e = engine({ s: sample });
  setPad(e, 0, { sample: "s", ...params });
  hit(e, 0, vel);
  return render(e, sec).l;
}
const near = (actual: number, expected: number, tolerance: number, label: string) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} not within ${tolerance} of ${expected}`);

const SINE = sine(441, 1);

describe("commands", () => {
  test("load and free a sample", () => {
    const e = engine({ s: SINE });
    setPad(e, 0, { sample: "s" });
    hit(e, 0);
    assert.ok(rms(render(e, 0.05).l) > 0.1);
    e.apply({ type: "freeSample", id: "s" });
    assert.equal(rms(render(e, 0.05).l), 0, "voices of a freed sample stop");
    hit(e, 0);
    assert.equal(rms(render(e, 0.05).l), 0, "a freed sample no longer plays");
  });

  test("setProject loads pads and kit settings", () => {
    const e = engine({ s: SINE });
    const p = newProject();
    p.library.push({ id: "s", path: "x.wav" });
    p.pads[20].sample = "s";
    p.pads[20].volumeDb = -6;
    e.apply({ type: "setProject", project: p });
    hit(e, 20);
    near(rms(render(e, 0.1).l, 2000), (0.5 / Math.SQRT2) * 0.501, 0.01, "pad 21 at -6 dB");
  });

  test("padUp releases only Note On pads; stopAll silences everything", () => {
    const e = engine({ s: SINE });
    setPad(e, 0, { sample: "s" });
    hit(e, 0);
    render(e, 0.05);
    e.apply({ type: "padUp", pad: 0 });
    assert.ok(rms(render(e, 0.05).l) > 0.1, "a one-shot ignores pad up");
    e.apply({ type: "stopAll" });
    const out = render(e, 0.05).l;
    assert.equal(rms(out, frames(0.01)), 0, "silent 10 ms after stop all");
    assert.equal(e.status().voices, 0);
  });

  test("main and kit volume scale the mix", () => {
    const base = rms(play(SINE, {}, 0.1), 2000);
    const e = engine({ s: SINE });
    setPad(e, 0, { sample: "s" });
    e.apply({ type: "mainVolume", value: 0.5 });
    e.apply({ type: "kitVolume", db: -6 });
    render(e, 0.01);
    hit(e, 0);
    near(rms(render(e, 0.1).l, 2000) / base, 0.25 * 0.501, 0.01, "main 0.5 (squared) x kit -6 dB");
  });

  test("16 Levels velocity, tune and filter ramps", () => {
    const six = (kind: "velocity" | "tune" | "filter", pad: number, sample: Float32Array, params: Partial<Pad> = {}) => {
      const e = engine({ s: sample });
      setPad(e, 0, { sample: "s", ...params });
      e.apply({ type: "sixteenLevels", on: true, kind, pad: 0 });
      hit(e, pad, 127);
      return render(e, 0.3).l;
    };
    const quiet = rms(six("velocity", 0, SINE), 2000);
    const loud = rms(six("velocity", 15, SINE), 2000);
    near(loud, 0.5 / Math.SQRT2, 0.01, "pad 16 is velocity 127");
    assert.ok(quiet < loud * 0.05, `pad 1 is the softest (${quiet} vs ${loud})`);
    const base = crossingsPerSec(six("tune", 3, SINE), 0, frames(0.2));
    near(base, 882, 10, "pad 4 is the original pitch");
    near(crossingsPerSec(six("tune", 15, SINE), 0, frames(0.2)) / base, 2, 0.03, "pad 16 is +12 semitones");
    near(crossingsPerSec(six("tune", 0, SINE), 0, frames(0.2)) / base, Math.pow(2, -3 / 12), 0.03, "pad 1 is -3");
    const bright = sine(6000, 1);
    const dark = tone(six("filter", 0, bright, { cutoff: 64 }), 6000, 2000, 10000);
    const mid = tone(six("filter", 7, bright, { cutoff: 64 }), 6000, 2000, 10000);
    const open = tone(six("filter", 15, bright, { cutoff: 64 }), 6000, 2000, 10000);
    const ninth = tone(six("filter", 8, bright, { cutoff: 64 }), 6000, 2000, 10000);
    assert.ok(dark < mid && mid < open, `cutoff rises across the pads (${dark}, ${mid}, ${open})`);
    near(ninth, mid, mid * 0.02, "pads 8 and 9 both sit at the Cutoff");
    assert.ok(dark < 0.001, `pad 1 is at the minimum cutoff (${dark})`);
    near(open, 0.5, 0.05, "pad 16 is fully open");
  });

  test("Full Level plays every hit at velocity 127", () => {
    const e = engine({ s: SINE });
    setPad(e, 0, { sample: "s" });
    e.apply({ type: "fullLevel", on: true });
    hit(e, 0, 10);
    near(rms(render(e, 0.1).l, 2000), 0.5 / Math.SQRT2, 0.01, "soft hit at full level");
  });
});

describe("playback region and modes", () => {
  test("Start and End trim the played region", () => {
    const out = play(SINE, { start: 0.25, end: 0.5 }, 1);
    near(lastSound(out), frames(0.25), 50, "a quarter of a second plays");
  });

  test("Loop with Loop Lock repeats from Start; unlocked from the loop point", () => {
    const sample = concat(sine(441, 0.25), sine(1764, 0.25));
    const locked = play(sample, { loop: true, loopLock: true, loopPoint: 0.5 }, 1);
    near(crossingsPerSec(locked, frames(0.6), frames(0.7)), 882, 20, "locked: back to the start (441 Hz)");
    const free = play(sample, { loop: true, loopLock: false, loopPoint: 0.5 }, 1);
    near(crossingsPerSec(free, frames(0.6), frames(0.7)), 3528, 40, "unlocked: loops the second half");
    assert.ok(rms(free, frames(0.9)) > 0.1, "still looping after the sample's length");
  });

  test("Decay From End loops indefinitely; Decay From Start ends the loop", () => {
    const short = sine(441, 0.2);
    const endLoop = play(short, { loop: true, ampDecay: 64, ampDecayFrom: "end" }, 1);
    assert.ok(rms(endLoop, frames(0.9)) > 0.1, "decay from end: loop keeps playing");
    const startLoop = play(short, { loop: true, ampDecay: 64, ampDecayFrom: "start" }, 1);
    assert.equal(rms(startLoop, frames(0.5)), 0, "decay from start: loop dies with the envelope");
  });

  test("tapping a looping pad again stops it", () => {
    const e = engine({ s: sine(441, 0.2) });
    setPad(e, 0, { sample: "s", loop: true });
    hit(e, 0);
    render(e, 0.5);
    assert.equal(e.status().voices, 1);
    hit(e, 0);
    const out = render(e, 0.1).l;
    assert.equal(rms(out, frames(0.01)), 0);
    assert.equal(e.status().voices, 0);
  });

  test("Reverse plays from End back to Start", () => {
    const len = 4410;
    const fwd = play(impulse(len, 100), {}, 0.2);
    const rev = play(impulse(len, 100), { reverse: true }, 0.2);
    assert.equal(onset(fwd), 100);
    near(onset(rev), len - 1 - 100, 1, "the impulse arrives from the end");
  });

  test("Note On plays while held; Decay becomes Release", () => {
    for (const [decay, silentAt] of [
      [0, 0.01],
      [64, 0.15],
    ] as const) {
      const e = engine({ s: SINE });
      setPad(e, 0, { sample: "s", noteOn: true, ampDecay: decay });
      hit(e, 0);
      render(e, 0.1);
      e.apply({ type: "padUp", pad: 0 });
      const out = render(e, 0.3).l;
      if (decay > 0) assert.ok(rms(out, frames(0.01), frames(0.02)) > 0.05, "release still sounding at 10 ms");
      assert.equal(rms(out, frames(silentAt)), 0, `silent ${silentAt}s after release (decay ${decay})`);
    }
  });

  test("Note On + Loop loops while held", () => {
    const e = engine({ s: sine(441, 0.1) });
    setPad(e, 0, { sample: "s", noteOn: true, loop: true });
    hit(e, 0);
    const held = render(e, 0.5).l;
    assert.ok(rms(held, frames(0.4)) > 0.1);
    e.apply({ type: "padUp", pad: 0 });
    assert.equal(rms(render(e, 0.1).l, frames(0.01)), 0);
  });
});

describe("level, tone and timing", () => {
  test("volume", () => {
    const full = rms(play(SINE, {}, 0.1), 2000);
    near(rms(play(SINE, { volumeDb: -6 }, 0.1), 2000) / full, 0.501, 0.005, "-6 dB");
    near(rms(play(SINE, { volumeDb: 6 }, 0.1), 2000) / full, 1.995, 0.02, "+6 dB");
    assert.equal(rms(play(SINE, { volumeDb: -Infinity }, 0.1)), 0, "-INF");
  });

  test("pan", () => {
    const e = engine({ s: SINE });
    setPad(e, 0, { sample: "s", pan: -50 });
    setPad(e, 1, { sample: "s", pan: 25 });
    hit(e, 0);
    const left = render(e, 0.1);
    assert.ok(rms(left.l, 2000) > 0.4 && rms(left.r, 2000) < 1e-6, "50L is left only");
    e.apply({ type: "stopAll" });
    render(e, 0.05);
    hit(e, 1);
    const right = render(e, 0.1);
    assert.ok(rms(right.r, 2000) > rms(right.l, 2000) * 2, "25R leans right");
    const c = play(SINE, { pan: 0 }, 0.1);
    near(rms(c, 2000), 0.5 / Math.SQRT2, 0.005, "centre is unity");
  });

  test("amp attack", () => {
    const instant = play(SINE, { ampAttack: 0 }, 0.2);
    const slow = play(SINE, { ampAttack: 64 }, 0.2);
    assert.ok(rms(instant, 0, frames(0.005)) > 0.3);
    assert.ok(rms(slow, 0, frames(0.005)) < 0.05, "fades in");
    assert.ok(rms(slow, frames(0.1), frames(0.12)) > 0.3, "reaches full level");
  });

  test("amp decay from Start and from End", () => {
    const fromStart = play(SINE, { ampDecay: 64, ampDecayFrom: "start" }, 0.6);
    assert.ok(rms(fromStart, 0, frames(0.01)) > 0.3);
    assert.equal(rms(fromStart, frames(0.1)), 0, "silent once the 73 ms decay ends");
    const fromEnd = play(SINE, { ampDecay: 64, ampDecayFrom: "end" }, 1.1);
    near(rms(fromEnd, frames(0.5), frames(0.6)), 0.5 / Math.SQRT2, 0.01, "full in the middle");
    assert.ok(rms(fromEnd, frames(0.97), frames(0.99)) < 0.15, "fading into the end");
  });

  test("Vel Sens", () => {
    const soft = rms(play(SINE, { velSens: 127 }, 0.1, 40), 2000);
    const flat = rms(play(SINE, { velSens: 0 }, 0.1, 40), 2000);
    near(flat, 0.5 / Math.SQRT2, 0.005, "Vel Sens 0 always plays full");
    assert.ok(soft < flat * 0.2, "Vel Sens 127 follows a soft hit");
  });

  test("semi and fine tune", () => {
    const base = crossingsPerSec(play(SINE, {}, 0.3), 0, frames(0.2));
    near(crossingsPerSec(play(SINE, { semi: 12 }, 0.3), 0, frames(0.2)) / base, 2, 0.02, "+12");
    near(crossingsPerSec(play(SINE, { semi: -12 }, 0.3), 0, frames(0.2)) / base, 0.5, 0.02, "-12");
    near(crossingsPerSec(play(SINE, { fine: 90 }, 0.3), 0, frames(0.2)) / base, Math.pow(2, 0.9 / 12), 0.01, "+90 cents");
    const up = play(SINE, { semi: 12 }, 1);
    near(lastSound(up), frames(0.5), 100, "an octave up plays in half the time");
  });

  test("Offset delays the trigger by a fraction of a beat", () => {
    const out = play(impulse(1000, 0), { offset: 0.5 }, 0.5);
    near(onset(out), frames(0.25), 1, "half a beat at 120 BPM");
  });
});

describe("filters", () => {
  const LOW = 200;
  const HIGH = 8000;
  const twoTone = mix(sine(LOW, 1, 0.4), sine(HIGH, 1, 0.4));
  const ratio = (params: Partial<Pad>) => {
    const out = play(twoTone, params, 0.4);
    return tone(out, HIGH, frames(0.2), frames(0.4)) / tone(out, LOW, frames(0.2), frames(0.4));
  };
  const lp = Math.round(cutoffValue(1000));
  const hp = Math.round(cutoffValue(1500));

  test("Off passes both tones", () => near(ratio({ filterType: "off", cutoff: lp }), 1, 0.05, "off"));
  test("LPF2 / LPF4 / Classic cut highs, 4-pole more", () => {
    const two = ratio({ filterType: "lpf2", cutoff: lp });
    const four = ratio({ filterType: "lpf4", cutoff: lp });
    const classic = ratio({ filterType: "classic", cutoff: lp });
    assert.ok(two < 0.05, `lpf2 ${two}`);
    assert.ok(four < two / 5, `lpf4 ${four}`);
    assert.ok(classic < 0.05, `classic ${classic}`);
  });
  test("HPF2 / HPF4 cut lows, 4-pole more", () => {
    const two = 1 / ratio({ filterType: "hpf2", cutoff: hp });
    const four = 1 / ratio({ filterType: "hpf4", cutoff: hp });
    assert.ok(two < 0.05, `hpf2 ${two}`);
    assert.ok(four < two / 5, `hpf4 ${four}`);
  });
  test("BPF2 / BPF4 keep the centre and cut both sides", () => {
    const centre = 1265;
    const three = mix(twoTone, sine(centre, 1, 0.4));
    for (const type of ["bpf2", "bpf4"] as const) {
      const out = play(three, { filterType: type, cutoff: Math.round(cutoffValue(centre)) }, 0.4);
      const mid = tone(out, centre, frames(0.2), frames(0.4));
      assert.ok(mid > 0.3, `${type} centre ${mid}`);
      assert.ok(tone(out, LOW, frames(0.2), frames(0.4)) < mid * 0.25, `${type} low`);
      assert.ok(tone(out, HIGH, frames(0.2), frames(0.4)) < mid * 0.25, `${type} high`);
    }
    const two = play(three, { filterType: "bpf2", cutoff: Math.round(cutoffValue(centre)) }, 0.4);
    const four = play(three, { filterType: "bpf4", cutoff: Math.round(cutoffValue(centre)) }, 0.4);
    assert.ok(tone(four, HIGH, frames(0.2), frames(0.4)) < tone(two, HIGH, frames(0.2), frames(0.4)), "bpf4 is steeper");
  });
  test("resonance boosts the cutoff frequency", () => {
    const hz = 1000;
    const at = Math.round(cutoffValue(hz));
    const flat = tone(play(sine(hz, 1, 0.2), { filterType: "lpf2", cutoff: at, reso: 0 }, 0.4), hz, frames(0.2), frames(0.4));
    const peak = tone(play(sine(hz, 1, 0.2), { filterType: "lpf2", cutoff: at, reso: 127 }, 0.4), hz, frames(0.2), frames(0.4));
    assert.ok(peak > flat * 5, `reso ${peak} vs ${flat}`);
  });
  test("filter envelope opens the filter and decays back", () => {
    const bright = sine(6000, 1, 0.5);
    const params: Partial<Pad> = { filterType: "lpf2", cutoff: 20, fenvAttack: 0, fenvDecay: 64, fenvDecayFrom: "start" };
    const withEnv = play(bright, { ...params, fenvDepth: 107 }, 0.5);
    const without = play(bright, { ...params, fenvDepth: 0 }, 0.5);
    const early = tone(withEnv, 6000, 0, frames(0.01));
    assert.ok(early > tone(without, 6000, 0, frames(0.01)) * 10, "open at the start");
    assert.ok(tone(withEnv, 6000, frames(0.3), frames(0.4)) < early * 0.05, "closed after the decay");
  });
  test("filter envelope attack delays the opening", () => {
    const bright = sine(6000, 1, 0.5);
    const out = play(bright, { filterType: "lpf2", cutoff: 20, fenvDepth: 107, fenvAttack: 70 }, 0.4);
    assert.ok(tone(out, 6000, 0, frames(0.005)) < tone(out, 6000, frames(0.2), frames(0.3)) * 0.2);
  });
});

describe("voices", () => {
  test("Mono cuts the previous hit; Poly layers", () => {
    for (const [poly, expected] of [
      ["poly", 3],
      ["mono", 1],
    ] as const) {
      const e = engine({ s: SINE });
      setPad(e, 0, { sample: "s", poly });
      for (let i = 0; i < 3; i++) {
        hit(e, 0);
        render(e, 0.02);
      }
      assert.equal(e.status().voices, expected, poly);
    }
  });

  test("mute group: the last pad played silences the others", () => {
    const e = engine({ s: SINE, z: new Float32Array(SR) });
    setPad(e, 0, { sample: "s", muteGroup: 3 });
    setPad(e, 1, { sample: "z", muteGroup: 3 });
    setPad(e, 2, { sample: "s", muteGroup: 0 });
    hit(e, 0);
    render(e, 0.05);
    hit(e, 1);
    const out = render(e, 0.1).l;
    assert.equal(rms(out, frames(0.01)), 0, "pad 1 silenced by pad 2 in the same group");
    const mask = e.status().activePads[0];
    assert.equal(mask & 1, 0);
    assert.equal(mask & 2, 2);
    hit(e, 2);
    hit(e, 1);
    render(e, 0.05);
    assert.equal(e.status().activePads[0] & 4, 4, "a pad in no group is untouched");
  });

  test("Pad Link triggers the linked pad in the same bank", () => {
    const e = engine({ s: SINE });
    setPad(e, 5, { sample: "s" });
    setPad(e, 6, { sample: "s", padLink: 6 });
    setPad(e, 21, { sample: "s" });
    setPad(e, 22, { sample: "s", padLink: 6 });
    hit(e, 6);
    render(e, 0.01);
    assert.equal(e.status().activePads[0], (1 << 5) | (1 << 6));
    e.apply({ type: "stopAll" });
    render(e, 0.01);
    hit(e, 22);
    render(e, 0.01);
    assert.deepEqual(e.status().activePads, [(1 << 21) | (1 << 22), 0, 0, 0], "bank B links within bank B");
  });

  test("a muted pad does not trigger, and muting cuts it", () => {
    const e = engine({ s: SINE });
    setPad(e, 0, { sample: "s", mute: true });
    hit(e, 0);
    assert.equal(rms(render(e, 0.05).l), 0);
    setPad(e, 0, { mute: false });
    hit(e, 0);
    render(e, 0.02);
    setPad(e, 0, { mute: true });
    assert.equal(rms(render(e, 0.05).l, frames(0.01)), 0);
  });

  test("64 triggers: 32 voices, oldest stolen, no NaN, nothing above 4.0", () => {
    const kick = readKick();
    const e = engine({ k: kick });
    for (let p = 0; p < 64; p++) setPad(e, p, { sample: "k" });
    for (let p = 0; p < 64; p++) hit(e, p);
    const out = render(e, 0.2);
    const s = e.status();
    assert.equal(s.voices, 32);
    assert.equal(s.activePads[0], 0, "pads 1-32, the oldest, were stolen");
    assert.equal(s.activePads[1] >>> 0, 0xffffffff);
    for (const ch of [out.l, out.r]) {
      for (const v of ch) assert.ok(Number.isFinite(v) && Math.abs(v) <= 4, `sample ${v}`);
    }
  });
});

function readKick(): Float32Array {
  const buf = readFileSync(join(import.meta.dirname, "..", "..", "samples", "kick.wav"));
  const data = buf.indexOf("data") + 8;
  const n = (buf.length - data) >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(data + i * 2) / 32768;
  return out;
}

describe("warp", () => {
  const src = sine(441, 0.5);
  test("Off leaves the length alone", () => near(lastSound(play(src, { warp: "off" }, 1)), frames(0.5), 50, "off"));
  test("Stretch changes length, keeps pitch", () => {
    const out = play(src, { warp: 150, warpMode: "stretch" }, 1);
    near(lastSound(out), frames(0.75), frames(0.02), "150 %");
    near(crossingsPerSec(out, frames(0.1), frames(0.6)), 882, 20, "pitch kept");
    near(lastSound(play(src, { warp: 50, warpMode: "stretch" }, 1)), frames(0.25), frames(0.02), "50 %");
  });
  test("Pitch changes length and pitch together, ignoring tune", () => {
    const out = play(src, { warp: 200, warpMode: "pitch", semi: 12 }, 1.2);
    near(lastSound(out), frames(1), 100, "200 %");
    near(crossingsPerSec(out, frames(0.1), frames(0.6)), 441, 10, "an octave down");
  });
  test("Seq locks # Beats to the tempo", () => {
    const e = engine({ s: src });
    setPad(e, 0, { sample: "s", warp: "seq", beats: 2 });
    e.apply({ type: "bpm", bpm: 120 });
    hit(e, 0);
    near(lastSound(render(e, 1.5).l), frames(1), frames(0.02), "2 beats at 120 BPM");
    e.apply({ type: "bpm", bpm: 240 });
    hit(e, 0);
    near(lastSound(render(e, 1.5).l), frames(0.5), frames(0.02), "2 beats at 240 BPM");
  });
});

describe("seams, status and events", () => {
  test("a sequencer's trigger lands on its frame offset", () => {
    const e = engine({ s: impulse(1000, 0) });
    setPad(e, 0, { sample: "s" });
    let first = true;
    const seq: Sequencer = {
      block(_start: number, _frames: number, out: TriggerSink) {
        if (first) out.padDown(100, 0, 127);
        first = false;
      },
      state: () => ({ tick: 42, playing: true, recording: false, countIn: false, sequence: 3, queued: -1, songPos: -1 }),
    };
    e.setSequencer(seq);
    assert.equal(onset(render(e, 0.1).l), 100);
    const s = e.status();
    assert.equal(s.tick, 42);
    assert.equal(s.playing, true);
    assert.equal(s.sequence, 3);
  });

  test("effect slots run in signal-path order; Knob FX only on its pads", () => {
    const e = engine({ s: SINE });
    setPad(e, 0, { sample: "s" });
    setPad(e, 1, { sample: "s" });
    const order: string[] = [];
    const slot = (name: string, silence = false): FxSlot => ({
      process(l, r, n) {
        order.push(name);
        if (silence) {
          l.fill(0, 0, n);
          r.fill(0, 0, n);
        }
      },
    });
    e.setSlot("compressor", slot("compressor"));
    e.setSlot("flexBeat", slot("flexBeat"));
    e.setSlot("padFx", slot("padFx"));
    e.setSlot("knobFx", slot("knobFx", true));
    const pads = new Array(128).fill(false);
    pads[0] = true;
    e.apply({ type: "knobFxPads", on: true, pads });
    hit(e, 0);
    assert.equal(rms(render(e, 0.05).l), 0, "pad 1 goes through the (silencing) Knob FX");
    assert.deepEqual(order.slice(0, 4), ["knobFx", "padFx", "flexBeat", "compressor"]);
    hit(e, 1);
    assert.ok(rms(render(e, 0.05).l) > 0.1, "pad 2 is on the dry bus");
  });

  test("input feed meters, taps and monitors", () => {
    const e = engine({});
    const seen: number[] = [];
    e.addInputTap({ input: (_l, _r, n) => seen.push(n) });
    const input = sine(441, 0.1, 0.25);
    e.feedInput(input, input);
    render(e, 0.01);
    assert.ok(seen.length > 0);
    near(e.status().inputPeak, 0.25, 0.01, "input peak");
    assert.equal(rms(render(e, 0.01).l), 0, "not monitored by default");
    e.apply({ type: "monitor", on: true, fx: false });
    e.feedInput(input, input);
    assert.ok(rms(render(e, 0.05).l) > 0.1, "monitored input reaches the output");
  });

  test("capture tap sees the final output; status peaks and mask; drain", () => {
    const e = engine({ s: SINE });
    setPad(e, 40, { sample: "s", volumeDb: -6 });
    let captured = 0;
    e.addCaptureTap({ capture: (l, _r, n) => (captured = Math.max(captured, ...l.subarray(0, n))) });
    hit(e, 40);
    render(e, 0.05);
    const s = e.status();
    near(captured, 0.25, 0.01, "captured after volume");
    near(s.peakL, 0.25, 0.01, "peak L");
    assert.deepEqual(s.activePads, [0, 1 << 8, 0, 0]);
    assert.equal(s.voices, 1);
    assert.equal(e.status().peakL, 0, "peaks reset per status read");
    assert.deepEqual(e.drain(), []);
    e.emit({ type: "note", seq: 0, tick: 0, pad: 1, vel: 100, dur: 240 });
    assert.equal(e.drain().length, 1);
    assert.deepEqual(e.drain(), []);
  });

  test("unknown commands go to registered handlers", () => {
    const e = new Engine();
    const got: string[] = [];
    e.addCommandHandler((cmd) => (cmd.type === "seq.play" ? (got.push(cmd.type), true) : false));
    e.apply({ type: "seq.play" });
    e.apply({ type: "nobody" });
    assert.deepEqual(got, ["seq.play"]);
  });

  test("rendering is deterministic across block sizes", () => {
    const run = (block: number) => {
      const e = engine({ s: SINE });
      setPad(e, 0, { sample: "s", filterType: "lpf4", cutoff: 60, fenvDepth: 40, fenvDecay: 50, ampDecay: 60, ampDecayFrom: "start" });
      hit(e, 0);
      return render(e, 0.2, block).l;
    };
    const a = run(64);
    const b = run(1000);
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]));
    assert.ok(diff < 1e-6, `block size changed the output by ${diff}`);
  });
});
