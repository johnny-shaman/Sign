import assert from "node:assert/strict";
import { test } from "node:test";

import { runStTest } from "../src/sttest.js";

const SN = [
  "fib : n ? (n < 2 & n) | (fib (n - 1)) + (fib (n - 2))",
  "unused : x ? x * 2",
  "inc : x ? x + 1",
].join("\n");

test("st: comparison propositions pass/fail by present value", () => {
  const r = runStTest(SN, ["fib 10 == 55", "fib 10 == 54", "fib 0 == 0"].join("\n"));
  assert.deepEqual(r.tests.map((t) => t.pass), [true, false, true]);
  assert.deepEqual(r.tests.map((t) => t.value), ["55", "!_", "0"]);
});

test("st: literal births pin seats; unpinned names stay ledger-open", () => {
  const r = runStTest(SN, "fib 10 == 55\ninc 5 == 6");
  const fib = r.seats.find((s) => s.name === "fib");
  assert.equal(fib?.derived, "A -> A");
  assert.equal(fib?.observed, "Int -> Int");
  assert.equal(r.seats.find((s) => s.name === "unused")?.observed, undefined);
  assert.ok(r.ledger.some((l) => l.startsWith("unused: no test pinned")));
});

test("st: coverage names uncovered definitions and open guards", () => {
  const small = runStTest(SN, "fib 1 == 1");
  assert.deepEqual(small.coverage.uncovered, ["unused", "inc"]);
  assert.equal(small.coverage.branchesClosed.length, 0);
  assert.ok(small.coverage.branchesOpen.some((b) => b.includes("fib: guard")));
  const full = runStTest(SN, "fib 10 == 55\nfib 0 == 0\ninc 5 == 6");
  assert.deepEqual(full.coverage.uncovered, ["unused"]);
  assert.ok(full.coverage.branchesClosed.some((b) => b.includes("fib: guard")));
});

test("st: a non-comparison line is a named open form, never a pass", () => {
  const r = runStTest(SN, "fib 3");
  assert.equal(r.tests[0]?.form, "not-a-proposition");
  assert.equal(r.tests[0]?.pass, false);
  assert.ok(r.ledger.some((l) => l.includes("not a comparison")));
});

import { compileProgram } from "../src/compile.js";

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

test("st: pinned pattern mouth is consumed by AOT (asserted header shrinks wasm, value holds)", async () => {
  const r = runStTest(PATTERN_SN, "f [1 2 3] == 6\nf [4] == 4");
  assert.deepEqual(r.tests.map((t) => t.pass), [true, true]);
  assert.equal(r.seats.find((s) => s.name === "f")?.observed, "[Int ~Int]@>=1 -> Int");
  assert.deepEqual(r.aotHeader.get("f")?.assertedMouths, [{ t: "record", elem: { t: "scalar" } }]);
  const plain = compileProgram(PATTERN_SN);
  const wired = compileProgram(PATTERN_SN, r.aotHeader);
  assert.ok(wired.wasm.length < plain.wasm.length, `${wired.wasm.length} < ${plain.wasm.length}`);
  for (const wasm of [plain.wasm, wired.wasm]) {
    const { instance } = await WebAssembly.instantiate(wasm, {});
    assert.deepEqual((instance.exports["main"] as () => unknown)(), [9n, 1]);
  }
  // Unpinned names carry no header entry: untyped into AOT, named.
  assert.equal(r.aotHeader.has("pick"), false);
  assert.ok(r.ledger.some((l) => l.startsWith("pick: no test pinned")));
});

test("st: pinned scalar seat and failing proposition assert nothing", () => {
  const fib = runStTest(SN, "fib 10 == 55\nfib 0 == 0");
  assert.equal(fib.aotHeader.has("fib"), false);
  assert.ok(fib.ledger.some((l) => l.includes("fib: pinned seats, but no pattern mouth to assert on")));
  const failing = runStTest(PATTERN_SN, "f [1 2 3] == 7");
  assert.equal(failing.aotHeader.has("f"), false);
});

test("st: blank2 juxtaposition is a proposition group, each member pins", () => {
  const r = runStTest(SN, "fib 10 = 55  inc 5 = 6");
  assert.equal(r.tests[0]?.form, "comparison");
  assert.equal(r.tests[0]?.pass, true);
  assert.equal(r.seats.find((s) => s.name === "fib")?.observed, "Int -> Int");
  assert.equal(r.seats.find((s) => s.name === "inc")?.observed, "Int -> Int");
  const failing = runStTest(SN, "fib 10 = 54  inc 5 = 6");
  assert.equal(failing.tests[0]?.pass, false);
  assert.equal(failing.seats.find((s) => s.name === "inc")?.observed, undefined);
});

test("st: place slice birth and imported library faces pin by proposition", () => {
  // An open slice of a place literal is born a place: the
  // seat states Addr, not an unpinned ?. The proposition
  // does not read the place, so no device is needed.
  const sliced = runStTest("take : p ? 1", "take (8x10000000 ' 1~) == 1");
  assert.equal(sliced.tests[0]?.pass, true);
  assert.equal(sliced.seats.find((s) => s.name === "take")?.observed,
    "Addr -> Int");
  // A bounded slice (pview) and a word get claim no birth
  // here: the seat stays unpinned, named downstream.
  const bounded = runStTest("take : p ? 1", "take (8x10000000 ' [1 ~ 3]) == 1");
  assert.equal(bounded.seats.find((s) => s.name === "take")?.observed,
    "? -> Int");
  // External libraries cross by the @~ spread with the
  // host handing sources in: propositions run against the
  // real library face, not an inlined copy.
  const io = "#say: x? #x\n#ask: a? @a\n";
  const r = runStTest("io@~\nmain: say 42", "say 42 == 42",
    { imports: new Map([["io", io]]) });
  assert.equal(r.tests[0]?.pass, true);
  assert.equal(r.seats.find((s) => s.name === "say")?.observed,
    "Int -> Int");
});

test("st: vessel births pin the counted length as a bound, joined across propositions", () => {
  // snir-pin-length-seat (区切り4d): the proposition
  // literal's length stands in the pin seat as a lower
  // bound; several propositions join at the smaller
  // bound instead of conflicting, and a vessel factor
  // inside a shape seat joins too. The cap widening
  // (pin-length-bound-cap, 2026-12-28) caps a plain
  // vessel / Str bound at 3 and a sequence claim's
  // outer bound at 2 (pin-length-claim-bound-cap):
  // g's counted 4 and h's counted 4 assert @>=3,
  // q's nested claim asserts its outer @>=2.
  const sn = [
    "f : [x y ~ys] ? x + y",
    "g : xs ? [+] xs",
    "h : s ? s",
    "p : x ? x",
    "q : xs ? xs",
  ].join("\n");
  const r = runStTest(sn, [
    "f [1 2] == 3",
    "f [5 6 7] == 11",
    "g [1 2 3 4] == 10",
    "h `abcd` == `abcd`",
    "p [1 `a`] == [1 `a`]",
    "p [2 `bc`] == [2 `bc`]",
    "q [[1 2] [3 4] [5 6]] == [[1 2] [3 4] [5 6]]",
  ].join("\n"));
  assert.deepEqual(r.tests.map((t) => t.pass),
    [true, true, true, true, true, true, true]);
  assert.equal(r.seats.find((s) => s.name === "f")?.observed,
    "[Int ~Int]@>=2 -> Int");
  assert.equal(r.seats.find((s) => s.name === "g")?.observed,
    "[Int ~Int]@>=3 -> Int");
  assert.equal(r.seats.find((s) => s.name === "h")?.observed,
    "Str@>=3 -> Str@>=3");
  assert.equal(r.seats.find((s) => s.name === "q")?.observed,
    "[[Int ~Int]@>=2 ~[Int ~Int]@>=2]@>=2 -> " +
    "[[Int ~Int]@>=2 ~[Int ~Int]@>=2]@>=2");
  assert.equal(r.seats.find((s) => s.name === "p")?.observed,
    "[Int Str@>=1] -> [Int Str@>=1]");
  assert.ok(!r.ledger.some((l) => l.includes("conflicting")),
    r.ledger.join("; "));
  // A base disagreement still conflicts by name.
  const conflict = runStTest(sn, "f [1 2] == 3\nf [1.5 2.5] == 4.0");
  assert.ok(conflict.ledger.some((l) =>
    l.includes("f: tests pin conflicting seats")),
    conflict.ledger.join("; "));
});
