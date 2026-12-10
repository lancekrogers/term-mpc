// Offline time-stretch (WSOLA): overlap-adds Hann-windowed grains read at a
// different hop than they are written, nudging each grain within a small
// window to the position that best continues the previous one. Pitch is kept.
const GRAIN = 2048;
const HOP = GRAIN / 4;
const SEARCH = 384;

let hann: Float32Array | null = null;
function window(): Float32Array {
  if (!hann) {
    hann = new Float32Array(GRAIN);
    for (let i = 0; i < GRAIN; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / GRAIN);
  }
  return hann;
}

/**
 * Stretches `l`/`r` (same length) to `factor` times their length.
 * factor > 1 is longer (slower), < 1 shorter.
 */
export function timeStretch(l: Float32Array, r: Float32Array, factor: number): { l: Float32Array; r: Float32Array } {
  const inLen = l.length;
  const outLen = Math.max(1, Math.round(inLen * factor));
  const outL = new Float32Array(outLen);
  const outR = new Float32Array(outLen);
  if (inLen === 0) return { l: outL, r: outR };
  if (Math.abs(factor - 1) < 1e-4) {
    outL.set(l.subarray(0, outLen));
    outR.set(r.subarray(0, outLen));
    return { l: outL, r: outR };
  }
  const win = window();
  const norm = new Float32Array(outLen + GRAIN);
  const accL = new Float32Array(outLen + GRAIN);
  const accR = new Float32Array(outLen + GRAIN);
  const at = (buf: Float32Array, i: number) => (i >= 0 && i < inLen ? buf[i] : 0);
  const mono = (i: number) => at(l, i) + at(r, i);
  const analysisHop = HOP / factor;

  let prev = 0;
  for (let k = 0; k * HOP < outLen; k++) {
    const nominal = Math.round(k * analysisHop);
    let best = nominal;
    if (k > 0) {
      // The grain that would naturally follow the previous one.
      const target = prev + HOP;
      let bestScore = -Infinity;
      for (let d = -SEARCH; d <= SEARCH; d += 2) {
        const cand = nominal + d;
        if (cand < 0) continue;
        let score = 0;
        for (let i = 0; i < GRAIN / 2; i += 4) score += mono(cand + i) * mono(target + i);
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
    }
    prev = best;
    const outPos = k * HOP;
    for (let i = 0; i < GRAIN; i++) {
      // The first grain is flat on its leading half so the opening transient
      // is not faded in.
      const w = k === 0 && i < GRAIN / 2 ? 1 : win[i];
      accL[outPos + i] += at(l, best + i) * w;
      accR[outPos + i] += at(r, best + i) * w;
      norm[outPos + i] += w;
    }
  }
  for (let i = 0; i < outLen; i++) {
    const n = norm[i] > 0.1 ? norm[i] : 1;
    outL[i] = accL[i] / n;
    outR[i] = accR[i] / n;
  }
  return { l: outL, r: outR };
}
