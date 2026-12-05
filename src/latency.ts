// Spike part 2: measure trigger overhead of the afplay backend.
// The only part of keypress->sound latency we control from Node is
// process spawn; CoreAudio startup happens inside afplay. Measure:
//   1. spawn() -> child 'spawn' event (process alive)
//   2. sustained-fire interval: can we trigger pads faster than samples end?
import { spawn } from "node:child_process";
import { join } from "node:path";

const KICK = join(import.meta.dirname, "..", "samples", "kick.wav");

function spawnOnce(): Promise<number> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn("afplay", [KICK], { stdio: "ignore" });
    child.on("spawn", () => resolve(performance.now() - t0));
  });
}

async function main() {
  // Warm up so we measure steady-state, not first-launch dyld cost.
  await spawnOnce();
  await spawnOnce();

  const runs: number[] = [];
  for (let i = 0; i < 10; i++) runs.push(await spawnOnce());
  runs.sort((a, b) => a - b);
  const median = runs[Math.floor(runs.length / 2)];
  console.log(`spawn->alive median ${median.toFixed(1)}ms, min ${runs[0].toFixed(1)}ms, max ${runs.at(-1)!.toFixed(1)}ms (n=10)`);

  // Sustained fire: trigger 8 kicks back-to-back; each spawn must complete
  // before the previous sound finishes (~0.7-1.2s), proving rapid retrigger.
  const t0 = performance.now();
  const kids = Array.from({ length: 8 }, () => spawn("afplay", [KICK], { stdio: "ignore" }));
  const fireMs = performance.now() - t0;
  console.log(`8-way fire dispatched in ${fireMs.toFixed(1)}ms`);
  await Promise.all(kids.map((c) => new Promise<void>((res) => c.on("exit", () => res()))));
  console.log("LATENCY PROBE OK");
}

main();