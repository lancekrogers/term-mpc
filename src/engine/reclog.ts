// Edits the sequencer recorded and reported to the app, kept until the app
// confirms it has applied them, so a sequence the app sends without them does
// not wipe them out.
import type { AutoEvent, NoteEvent, Sequence } from "../model.ts";

export function insertSorted<T extends { tick: number }>(list: T[], item: T): void {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].tick <= item.tick) lo = mid + 1;
    else hi = mid;
  }
  list.splice(lo, 0, item);
}

export type RecordedEdit = { note: NoteEvent } | { auto: AutoEvent } | { erase: { pad: number; ticks: number[] } };
type Entry = { n: number; seq: number; edit: RecordedEdit };

const LIMIT = 4096;

export class RecordLog {
  private serial = 0;
  private entries: Entry[] = [];

  /** Logs an edit to sequence `seq`; returns its serial, reported to the app with it. */
  add(seq: number, edit: RecordedEdit): number {
    this.entries.push({ n: ++this.serial, seq, edit });
    if (this.entries.length > LIMIT) this.entries.splice(0, this.entries.length - LIMIT);
    return this.serial;
  }

  clear(): void {
    this.entries = [];
  }

  /**
   * `seq` as sent by the app for slot `index`, plus the logged edits it had not
   * seen (`seen` is the last serial it applied; without one, `seq` replaces everything).
   */
  merge(index: number, seq: Sequence, seen: unknown): Sequence {
    this.entries = typeof seen === "number" ? this.entries.filter((e) => e.n > seen) : [];
    for (const { seq: s, edit } of this.entries) {
      if (s !== index) continue;
      if ("note" in edit) insertSorted(seq.events, edit.note);
      else if ("auto" in edit) insertSorted(seq.automation, edit.auto);
      else {
        const ticks = new Set(edit.erase.ticks);
        seq.events = seq.events.filter((e) => e.pad !== edit.erase.pad || !ticks.has(e.tick));
      }
    }
    return seq;
  }
}
