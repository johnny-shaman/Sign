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
  assert.deepEqual(compiled, []);
  assert.deepEqual(
    skipped.map((s) => s.name),
    ["inc", "s", "g", "pt"],
  );
});

test("compiler seed: a definition using a skipped name is skipped with it", () => {
  const { compiled, skipped } = compileProgram(["f : x ? x", "h : f + 1", "ok : 2"].join("\n"));
  assert.deepEqual(compiled, ["ok"]);
  assert.deepEqual(
    skipped.map((s) => s.name),
    ["f", "h"],
  );
});
