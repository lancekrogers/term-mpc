// A name typed with the encoder, as on the hardware: turn for the letter,
// push for the next character, -/+ move, B2 deletes (SHIFT+B2 clears).
import type { NameEntry } from "../sequi.ts";

const LOWER = " abcdefghijklmnopqrstuvwxyz0123456789-_";
const UPPER = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";
const MAX = 32;

export function nameOf(text: string): NameEntry {
  const chars = [...text.slice(0, MAX)];
  return { chars, at: Math.min(chars.length, MAX - 1) };
}

export function nameText(n: NameEntry): string {
  return n.chars.join("").trim();
}

/** ENCODER: the character under the cursor steps through the set (capitals with SHIFT). */
export function turnChar(n: NameEntry, dir: number, upper: boolean): void {
  const set = upper ? UPPER : LOWER;
  const cur = n.chars[n.at] ?? " ";
  const at = Math.max(0, set.indexOf(upper ? cur.toUpperCase() : cur.toLowerCase()));
  n.chars[n.at] = set[(at + dir + set.length) % set.length];
}

/** ENCODER push: on to the next character. */
export function nextChar(n: NameEntry): void {
  if (n.at >= n.chars.length) n.chars.push(" ");
  n.at = Math.min(MAX - 1, n.at + 1);
  if (n.at >= n.chars.length) n.chars.push(" ");
}

export function moveCursor(n: NameEntry, dir: number): void {
  n.at = Math.max(0, Math.min(Math.min(MAX - 1, n.chars.length), n.at + dir));
}

export function deleteChar(n: NameEntry): void {
  n.chars.splice(n.at, 1);
  n.at = Math.min(n.at, n.chars.length);
}

export function clearName(n: NameEntry): void {
  n.chars = [];
  n.at = 0;
}
