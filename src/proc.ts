// Child-process lifecycle: every process the app starts is tracked here so it
// can neither outlive the app nor pile up. Three rules:
//
//   1. At most MAX_PROCS capped children at once — the oldest is killed to
//      make room for a new one.
//   2. A child still alive past its stuck deadline is presumed wedged in the
//      audio output and force-killed. (Fire-and-forget afplay spawns once
//      accumulated 531 orphans and saturated coreaudiod, hanging every audio
//      app on the machine.)
//   3. Exit and every termination signal reap everything.
//
// The kill is SIGKILL deliberately: some audio drivers block SIGTERM (see
// sampler.ts), and these processes hold no state worth flushing.
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

export function envInt(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : fallback;
}

/** Past its expected life, a child is stuck and force-killed. */
export const STUCK_MS = envInt("TERM_MPC_STUCK_MS", 3000);
/** At most this many capped children at once; the oldest dies for a new one. */
export const MAX_PROCS = envInt("TERM_MPC_MAX_PROCS", 64);

/** Live children in spawn order — the first key is the oldest. */
const children = new Map<ChildProcess, ReturnType<typeof setTimeout>>();

function adopt(child: ChildProcess, stuckMs: number): ChildProcess {
  const timer = setTimeout(() => child.kill("SIGKILL"), stuckMs);
  children.set(child, timer);
  const reap = () => {
    clearTimeout(timer);
    children.delete(child);
  };
  child.once("exit", reap);
  child.once("error", reap);
  return child;
}

/**
 * Spawns a child under the cap: while the cap is full the oldest child is
 * killed to make room, and the new child is force-killed after `stuckMs`.
 * Use for one-shots and renders — the things that can flood.
 */
export function spawnTracked(
  stuckMs: number,
  command: string,
  args: string[],
  options: SpawnOptions = { stdio: "ignore" },
): ChildProcess {
  while (children.size >= MAX_PROCS) {
    const oldest = children.keys().next().value;
    if (oldest === undefined) break;
    const timer = children.get(oldest);
    if (timer) clearTimeout(timer);
    children.delete(oldest);
    oldest.kill("SIGKILL");
  }
  return adopt(spawn(command, args, options), stuckMs);
}

/**
 * Spawns a child outside the cap, for the few long-lived processes (a device
 * probe, a recording) that must never be killed to make room for a one-shot.
 * They still die on their stuck deadline and on shutdown.
 */
export function spawnWatched(
  stuckMs: number,
  command: string,
  args: string[],
  options: SpawnOptions = { stdio: "ignore" },
): ChildProcess {
  return adopt(spawn(command, args, options), stuckMs);
}

/** Kills every tracked child now. Idempotent; safe from exit handlers. */
export function stopAllChildren(): void {
  for (const [child, timer] of children) {
    clearTimeout(timer);
    child.kill("SIGKILL");
  }
  children.clear();
}

// The codes a shell expects when a signal kills a foreground job — the same
// table tui uses when it restores the terminal and exits.
const SIGNALS = [
  ["SIGHUP", 129],
  ["SIGINT", 130],
  ["SIGQUIT", 131],
  ["SIGTERM", 143],
] as const;

let installed = false;
// scriptc's embedded Node typings only know a handful of process events and
// no listenerCount; the runtime accepts every POSIX signal name, so type these
// two calls against a minimal surface instead.
interface SignalProcess {
  on(event: string, listener: () => void): void;
  listenerCount(event: string): number;
}
/** Reaps children however the process ends: exit, crash, or signal. */
function installCleanup(): void {
  if (installed) return;
  installed = true;
  process.on("exit", stopAllChildren);
  const proc = process as unknown as SignalProcess;
  for (const [signal, code] of SIGNALS) {
    proc.on(signal, () => {
      stopAllChildren();
      // tui watches the same signals to restore the terminal and choose the
      // exit code; only take over when nothing else is handling this signal.
      if (proc.listenerCount(signal) <= 1) process.exit(code);
    });
  }
}
installCleanup();