// The binding table, the actions and the screen registry agree: every row
// dispatches, every screen the code opens exists, and every screen draws
// (chassis and compact) with a legend and help built from the table.
import "./testenv.ts";
import assert from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createKeyReader, createTestApp } from "tui";

const { BINDINGS, KEY_INDEX } = await import("./bindings.ts");
const { ACTIONS } = await import("./actions.ts");
const { screens } = await import("./screens/index.ts");
const { lookupKey } = await import("./keys.ts");
const { pressControl, turnControl } = await import("./controls.ts");
const { helpRows, legendLine } = await import("./legend.ts");
const { makeState } = await import("./state.ts");
const { view } = await import("./view.ts");

const UI = import.meta.dirname;
const sources = [...readdirSync(UI).map((f) => join(UI, f)), ...readdirSync(join(UI, "screens")).map((f) => join(UI, "screens", f))].filter(
  (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
);

test("every binding names an action that exists", () => {
  for (const b of BINDINGS) {
    for (const name of [b.action, b.shiftAction, b.turnAction]) {
      if (name) assert.strictEqual(typeof ACTIONS[name], "function", `${b.id}: ${name}`);
    }
    assert.ok(b.action || b.turnAction || b.modifier, `${b.id} does nothing`);
  }
});

test("every key reaches its control through the key handler", () => {
  for (const [spec, hit] of KEY_INDEX) {
    const named = spec === "+" ? ["+"] : spec.split("+");
    const name = named.pop()!;
    const key = name.length === 1 && !named.includes("ctrl")
      ? { name: "char", text: name, base: name, ctrl: false, alt: false, shift: false }
      : { name: name.length === 1 ? "char" : name, text: name, base: name, ctrl: named.includes("ctrl"), alt: false, shift: named.includes("shift") };
    const found = lookupKey(key as Parameters<typeof lookupKey>[0]);
    assert.strictEqual(found?.binding.id, hit.binding.id, spec);
    assert.strictEqual(found?.variant, hit.variant, spec);
  }
});

test("bytes from a plain terminal reach the right control", () => {
  // What a terminal without the kitty protocol (Terminal.app, xterm.js) sends.
  const expect: [string, string][] = [
    [" ", "playstop"],
    ["\x01", "sample"],
    ["\x17", "seq"],
    ["\x10", "padfx"],
    ["\x0b", "knobfx"],
    ["\x05", "samplerecord"],
    ["\x12", "seqrecord"],
    ["\t", "shift"],
  ];
  const reader = createKeyReader();
  for (const [bytes, id] of expect) {
    const [key] = reader.read(bytes);
    assert.strictEqual(lookupKey(key)?.binding.id, id, JSON.stringify(bytes));
  }
});

test("every screen the code opens is registered under its own id", () => {
  const registry = screens();
  for (const [id, screen] of Object.entries(registry)) assert.strictEqual(screen.id, id);
  const opened = new Set<string>();
  for (const file of sources) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/(?:setScreen\(\w+, |open\(|openFrom\(\w+, |\b(?:state|s)\.mode [!=]== )"([a-z]+)"/g)) opened.add(m[1]);
  }
  assert.ok(opened.size > 10);
  for (const id of opened) assert.ok(id in registry, `"${id}" has no screen`);
});

test("every screen draws on the chassis and the compact console, with a legend from the table", () => {
  for (const [cols, rows] of [[100, 40], [123, 36], [80, 24]]) {
    for (const id of Object.keys(screens())) {
      const state = makeState();
      state.mode = id as typeof state.mode;
      const app = createTestApp({ view: (frame) => view(state, frame), columns: cols, rows });
      const shown = app.screen().join("\n");
      assert.ok(shown.includes("term-mpc") || cols >= 88, `${id} at ${cols}x${rows}`);
      const legend = legendLine(state);
      assert.ok(legend.length > 0 && !legend.includes("undefined"), `${id}: ${legend}`);
    }
  }
});

test("help lists every binding, each with a key", () => {
  const rows = helpRows().filter((r): r is Exclude<typeof r, { title: string }> => !("title" in r));
  assert.strictEqual(rows.length, BINDINGS.length);
  for (const r of rows) assert.ok(r.keys.trim().length > 0 || r.label === "FADER" || r.label === "MAIN VOLUME", `${r.label} has no key`);
});

test("the encoder, its push and -/+ work on every screen", () => {
  for (const id of Object.keys(screens())) {
    const state = makeState();
    state.mode = id as typeof state.mode;
    for (const run of [
      () => turnControl(state, "encoder", 1),
      () => turnControl(state, "encoder", -1),
      () => pressControl(state, "minus"),
      () => pressControl(state, "plus"),
      () => pressControl(state, "encoder"),
    ]) {
      assert.doesNotThrow(run, `${id}`);
      if (state.mode !== id) state.mode = id as typeof state.mode;
    }
  }
});

const shown = (k: string) => "`" + k.replace(/\bleft\b/, "←").replace(/\bright\b/, "→").replace(/^up$/, "↑").replace(/^down$/, "↓").replace(/^escape$/, "esc") + "`";
const specOf = (k: string) => ({ "←": "left", "→": "right", "↑": "up", "↓": "down", esc: "escape" })[k] ?? k;
const ROOT = join(UI, "..", "..");
/** The text of a markdown file from one heading up to the next heading of the same level. */
function section(file: string, heading: string): string {
  const text = readFileSync(join(ROOT, file), "utf8");
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `${file} has no "${heading}"`);
  const level = heading.split(" ")[0];
  const end = text.indexOf(`\n${level} `, start + heading.length + 2);
  return text.slice(start, end < 0 ? undefined : end);
}

test("the key tables in docs/keys.md match the binding table", () => {
  const tables = ["## Panel controls", "## Pads", "## The app's own keys"].map((h) => section("docs/keys.md", h)).join("\n");
  const rows = tables.split("\n").filter((l) => l.startsWith("|"));
  for (const b of BINDINGS) {
    const all = [...b.keys, ...(b.shiftKeys ?? []), ...Object.values(b.turn ?? {}).flat()];
    const names = [b.label, b.shiftLabel].filter((n): n is string => !!n);
    const row = rows.find((r) => names.some((n) => r.includes(n)) && all.every((k) => r.includes(shown(k))));
    assert.ok(row, `${b.id}: no docs/keys.md row names ${names.join("/")} with ${all.map(shown).join(" ")}`);
  }
});

test("the README's first keys reach the controls they name, and its pad grid matches the pads", () => {
  const text = section("README.md", "## Your first five minutes");
  const rows = text.split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| ---") && !l.startsWith("| Control"));
  assert.ok(rows.length >= 8, `${rows.length} key rows`);
  for (const row of rows) {
    const [name, keys] = row.split("|").slice(1, 3);
    const tokens = [...keys.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    assert.ok(tokens.length > 0, `no keys in ${row}`);
    for (const t of tokens) {
      const hit = KEY_INDEX.get(specOf(t));
      assert.ok(hit, `README key ${t} is bound to nothing`);
      const label = hit.variant === "shift" ? hit.binding.shiftLabel : hit.binding.label;
      assert.ok(label && name.includes(label), `README: ${t} is ${label ?? hit.binding.id}, not ${name.trim()}`);
    }
  }
  const grid = [...text.matchAll(/^(\S) (\S) (\S) (\S) +(\d+) +(\d+) +(\d+) +(\d+)$/gm)];
  assert.strictEqual(grid.length, 4, "the pad grid has four rows");
  for (const m of grid) {
    for (let i = 0; i < 4; i++) assert.strictEqual(KEY_INDEX.get(m[1 + i])?.binding.id, `pad${m[5 + i]}`, `README grid: ${m[1 + i]} is not pad ${m[5 + i]}`);
  }
});

test("BACK (esc) from every screen lands on a registered screen and never throws", () => {
  const registry = screens();
  for (const id of Object.keys(registry)) {
    const state = makeState();
    state.mode = id as typeof state.mode;
    assert.doesNotThrow(() => pressControl(state, "back"), id);
    assert.ok(state.mode in registry, `${id} -> ${state.mode}`);
  }
});
