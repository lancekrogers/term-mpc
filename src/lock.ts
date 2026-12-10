// One running term-mpc per project: a small file in the project folder names
// the process that has it open. A file left by a process that is gone is taken
// over; one from another machine (a shared folder) counts as held.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

export const LOCK_FILE = ".term-mpc.lock";

export interface Holder {
  pid: number;
  host: string;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function read(dir: string): Holder | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, LOCK_FILE), "utf8")) as Partial<Holder>;
    return typeof raw.pid === "number" && typeof raw.host === "string" ? { pid: raw.pid, host: raw.host } : null;
  } catch {
    return null;
  }
}

/** Another running term-mpc that has the project in `dir` open, or null. */
export function heldBy(dir: string): Holder | null {
  const h = read(dir);
  if (!h) return null;
  if (h.host !== hostname()) return h;
  if (h.pid === process.pid || !alive(h.pid)) return null;
  return h;
}

/** Takes the project in `dir` for this process. Returns the other holder instead when there is one. */
export function acquire(dir: string): Holder | null {
  const other = heldBy(dir);
  if (other) return other;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ pid: process.pid, host: hostname() }));
  } catch {
    /* a folder that cannot be written cannot be saved into either; saving reports that */
  }
  return null;
}

export function release(dir: string): void {
  const h = read(dir);
  if (h && h.pid === process.pid && h.host === hostname()) {
    try {
      unlinkSync(join(dir, LOCK_FILE));
    } catch {
      /* already gone */
    }
  }
}

export function describe(h: Holder): string {
  return h.host === hostname() ? `another term-mpc (pid ${h.pid})` : `term-mpc on ${h.host} (pid ${h.pid})`;
}

/** cpSync filter: copies never take a lock along. */
export const notLock = (src: string): boolean => !src.endsWith(`/${LOCK_FILE}`);
