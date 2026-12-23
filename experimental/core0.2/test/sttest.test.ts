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
