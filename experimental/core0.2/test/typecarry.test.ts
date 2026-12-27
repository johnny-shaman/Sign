import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { compileProgram } from "../src/compile.js";
import { runStTest } from "../src/sttest.js";
import {
  headerFromPins, parseKind, parsePinLibrary, printKind, serializePinLibrary,
} from "../src/typecarry.js";

// bin/metasign.mjs is the option.ms reader, imported the
// way metasign.test.ts imports it.
const { parseMetasign, readMetasign } =
  await import(join(process.cwd(), "bin/metasign.mjs"));

declare const WebAssembly: {
  instantiate(bytes: Uint8Array, imports: object): Promise<{ instance: { exports: Record<string, unknown> } }>;
};

const PATTERN_SN = [
  "f : [x ~xs] ?",
  "\txs ' 0: x + (f xs)",
  "\tx",
  "cells : [[1 2 3] [4 5]]",
  "pick : i ? f (cells ' i)",
  "main : pick 1",
].join("\n");

async function mainValue(wasm: Uint8Array): Promise<unknown> {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  return (instance.exports["main"] as () => unknown)();
}

test("typecarry: observed pin round-trips through the pin library", () => {
  const r = runStTest(PATTERN_SN, "f [1 2 3] == 6\nf [4] == 4");
  assert.equal(r.pins.length, 1);
  const pin = r.pins[0];
  assert.equal(pin?.name, "f");
  assert.equal(pin?.seat, "[Int ~Int]@>=1 -> Int");
  assert.deepEqual(pin?.tests, ["f [1 2 3] == 6", "f [4] == 4"]);
  assert.equal(pin?.asserted, true);
  const text = serializePinLibrary(r.pins);
  assert.deepEqual(parsePinLibrary(text), r.pins);
  // Mouth kind spelling round-trips, shapes included.
  for (const kind of [
    { t: "scalar" },
    { t: "record", elem: { t: "scalar" } },
    { t: "shapes", alts: [{ len: 2, pos: [{ t: "scalar" }, { t: "record", elem: { t: "unknown" } }] }], tail: { t: "scalar" } },
  ] as const) {
    assert.deepEqual(parseKind(printKind(kind)), kind);
  }
  assert.throws(() => parseKind("record(scalar"), /unreadable mouth kind/);
  assert.throws(() => parsePinLibrary(text.replace("seat:", "seats:")), /unknown pin field/);
});

test("typecarry: option.ms enable/scope manage what AOT consumes", async () => {
  const r = runStTest(PATTERN_SN, "f [1 2 3] == 6\nf [4] == 4");
  const pins = parsePinLibrary(serializePinLibrary(r.pins));
  const unpinned = r.seats.filter((s) => s.observed === undefined).map((s) => s.name);
  const plain = compileProgram(PATTERN_SN);

  // Enabled, in scope: the carried pin is consumed, wasm
  // shrinks exactly as the direct aotHeader wiring did.
  const on = headerFromPins(pins, { library: "pins.ms", enable: true, scope: ["f"] }, unpinned);
  const wired = compileProgram(PATTERN_SN, on.header);
  assert.ok(wired.wasm.length < plain.wasm.length, `${wired.wasm.length} < ${plain.wasm.length}`);
  assert.deepEqual(await mainValue(wired.wasm), [9n, 1]);
  assert.ok(on.ledger.some((l) => l.startsWith("pick: no test pinned")));

  // Disabled: nothing asserts, named; generation is plain.
  const off = headerFromPins(pins, { enable: false });
  assert.equal(off.header.size, 0);
  assert.ok(off.ledger.some((l) => l.includes("f: type carry disabled in option.ms")));
  assert.equal(compileProgram(PATTERN_SN, off.header).wasm.length, plain.wasm.length);

  // Out of scope: named, carried untyped.
  const scoped = headerFromPins(pins, { scope: ["pick"] });
  assert.equal(scoped.header.size, 0);
  assert.ok(scoped.ledger.some((l) => l.includes("f: outside option.ms types scope")));
});

test("typecarry: open and conflicting pins assert nothing, named", () => {
  // Conflicting seats: sequence pin and scalar pin for f.
  const conflict = runStTest(PATTERN_SN, "f [1 2 3] == 6\nf 4 == 4");
  const pin = conflict.pins.find((p) => p.name === "f");
  assert.equal(pin?.conflicted, true);
  assert.equal(pin?.asserted, false);
  const carried = headerFromPins(parsePinLibrary(serializePinLibrary(conflict.pins)), { enable: true });
  assert.equal(carried.header.size, 0);
  assert.ok(carried.ledger.some((l) => l.includes("f: open pin asserts nothing")));
  assert.ok(carried.ledger.some((l) => l.includes("conflicting")));

  // A failing test leaves the proposition open: no assert
  // even with enable and scope naming the pin.
  const failing = runStTest(PATTERN_SN, "f [1 2 3] == 6\nf [4] == 5");
  const fpin = failing.pins.find((p) => p.name === "f");
  assert.equal(fpin?.failingTest, true);
  assert.equal(fpin?.asserted, false);
  assert.equal(headerFromPins(failing.pins, { enable: true, scope: ["f"] }).header.size, 0);
});

test("typecarry: option.ms types field parses, merges child-wins, refuses unknown", () => {
  const ms = [
    "#option:",
    "\tentry: `main`",
    "\tmodules: [`a`]",
    "\texports: [`x`]",
    "\ttypes:",
    "\t\tlibrary: `pins.ms`",
    "\t\tenable: true",
    "\t\tscope: [`f` `g`]",
    "",
  ].join("\n");
  assert.deepEqual(parseMetasign(ms).types, { library: "pins.ms", enable: true, scope: ["f", "g"] });
  assert.throws(() => parseMetasign(ms.replace("enable: true", "trust: true")), /unknown field types\.trust/);
  assert.throws(() => parseMetasign(ms.replace("scope: [`f` `g`]", "scope: [f]")), /string literals/);

  // Hierarchy: parent declares the library, child narrows
  // scope and wins per key; library inherits.
  const root = mkdtempSync(join(tmpdir(), "typecarry-"));
  writeFileSync(join(root, "option.ms"),
    "#option:\n\ttypes:\n\t\tlibrary: `pins.ms`\n\t\tenable: true\n\t\tscope: [`f` `g`]\n");
  const child = join(root, "child");
  mkdirSync(child);
  writeFileSync(join(child, "option.ms"), "#option:\n\ttypes:\n\t\tscope: [`f`]\n");
  assert.deepEqual(readMetasign(child).types, { library: "pins.ms", enable: true, scope: ["f"] });
});

test("typecarry: stale pin asserts nothing, named; fresh pin rides", async () => {
  const st = "f [1 2 3] == 6\nf [4] == 4";
  const r = runStTest(PATTERN_SN, st);
  const pins = parsePinLibrary(serializePinLibrary(r.pins));
  const { sourceHashOf } = await import("../src/sttest.js");
  const fresh = headerFromPins(pins, { enable: true }, [], sourceHashOf(PATTERN_SN, st));
  assert.equal(fresh.header.size, 1);
  const stale = headerFromPins(pins, { enable: true }, [], sourceHashOf(PATTERN_SN + "\n", st));
  assert.equal(stale.header.size, 0);
  assert.ok(stale.ledger.some((l) => l.includes("f: stale pin")));
  // Driver mirror agrees on hash and st lines.
  const drv = await import(join(process.cwd(), "bin/typecarry.mjs"));
  assert.equal(drv.sourceHashOf(PATTERN_SN, st), sourceHashOf(PATTERN_SN, st));
  const carried = drv.carriedStLines(drv.parsePinLibrary(serializePinLibrary(r.pins)),
    { enable: true, scope: ["f"] }, drv.sourceHashOf(PATTERN_SN, st));
  assert.deepEqual(carried.stLines, ["f : [Int ~Int] -> Int"]);
  const staleDrv = drv.carriedStLines(drv.parsePinLibrary(serializePinLibrary(r.pins)),
    { enable: true }, drv.sourceHashOf(PATTERN_SN, st + "\n"));
  assert.deepEqual(staleDrv.stLines, []);
  assert.ok(staleDrv.ledger.some((l: string) => l.includes("stale pin")));
});
