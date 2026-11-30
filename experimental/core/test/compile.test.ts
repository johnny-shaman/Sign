import assert from "node:assert/strict";
import { test } from "node:test";

import { compileProgram } from "../src/compile.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";

/** The WebAssembly global, declared locally: the project's
 *  lib set (ES2022 only) does not carry it, and the tests
 *  run under Node, where it exists. */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, unknown> };
};

function runWasm(source: string): {
  exports: Record<string, (() => bigint) | undefined>;
  skipped: readonly { name: string }[];
} {
  const { wasm, skipped } = compileProgram(source);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
  return { exports: instance.exports as Record<string, (() => bigint) | undefined>, skipped };
}

test("compiler seed: Int definitions become WASM functions with the interpreter's values", () => {
  const src = [
    "a : 3",
    "b : a + 4",
    "c : b * 2 - 1",
    "d : 7 / 2", // truncating division, as in the value stage
    "e : -7 / 2",
    "m : 7 % 3",
    "big : 9223372036854775807",
  ].join("\n");
  const { exports } = runWasm(src);
  const { values } = evaluateProgram(src);
  const byName = new Map(values.map((v) => [v.text.split(" :")[0] as string, v]));
  for (const name of ["a", "b", "c", "d", "e", "m", "big"]) {
    const fn = exports[name];
    assert.equal(typeof fn, "function");
    const value = byName.get(name)?.value;
    if (value === undefined) throw new Error(`no interpreter value for ${name}`);
    assert.equal((fn as () => bigint)().toString(), printValue(value));
  }
  assert.equal(exports["d"]?.(), 3n);
  assert.equal(exports["e"]?.(), -3n);
});

test("compiler seed: what is outside the slice is listed, never guessed", () => {
  const src = ["inc : x ? x + 1", "s : `hi`", "g : inc 5", "pt :", "\tx : 3"].join("\n");
  const { compiled, skipped } = compileProgram(src);
  assert.deepEqual(compiled, ["inc", "g"]);
  assert.deepEqual(
    skipped.map((s) => s.name),
    ["s", "pt"],
  );
});

test("compiler seed: a definition using a skipped name is skipped with it", () => {
  const { compiled, skipped } = compileProgram(["s : `hi`", "h : s + 1", "ok : 2"].join("\n"));
  assert.deepEqual(compiled, ["ok"]);
  assert.deepEqual(
    skipped.map((s) => s.name),
    ["s", "h"],
  );
});

test("compiler functions: plain lambdas become WASM functions, and values may use them", () => {
  const src = [
    "inc : x ? x + 1",
    "add : m n ? m + n",
    "go : x ? add (inc x) 10",
    "g5 : go 5",
  ].join("\n");
  const { exports } = runWasm(src);
  assert.equal((exports["inc"] as (a: bigint) => bigint)?.(5n), 6n);
  assert.equal((exports["add"] as (a: bigint, b: bigint) => bigint)?.(3n, 4n), 7n);
  assert.equal((exports["go"] as (a: bigint) => bigint)?.(5n), 16n);
  assert.equal((exports["g5"] as () => bigint)?.(), 16n);
  const { arities } = compileProgram(src);
  assert.deepEqual(arities, { inc: 1, add: 2, go: 1, g5: 0 });
});

test("compiler functions: parameters shadow definitions", () => {
  const src = ["a : 100", "f : a ? a + 1", "r : f 1"].join("\n");
  const { exports } = runWasm(src);
  assert.equal((exports["f"] as (a: bigint) => bigint)?.(1n), 2n);
  assert.equal((exports["r"] as () => bigint)?.(), 2n);
});

test("compiler functions: partial application and functions as values wait for the closure piece", () => {
  const src = ["add : m n ? m + n", "plus1 : add 1", "use : plus1 5", "h : add"].join("\n");
  const { compiled, skipped } = compileProgram(src);
  assert.deepEqual(compiled, ["add"]);
  assert.deepEqual(
    skipped.map((s) => s.name),
    ["plus1", "use", "h"],
  );
  assert.match(skipped[0]?.reason ?? "", /partial application/);
  assert.match(skipped[2]?.reason ?? "", /function used as a value/);
});

test("compiler functions: a self-call compiles (whether it returns is the program's business)", () => {
  const { compiled } = compileProgram("sum : n ? sum (n - 1)");
  assert.deepEqual(compiled, ["sum"]);
});
