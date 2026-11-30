/**
 * Demo: the compiler seed. The Int-valued definitions of
 * a Sign program become a WebAssembly module; running its
 * exports gives the same values as the interpreter. What
 * is outside the slice is listed as skipped, with its
 * reason — the compiler's form of not-yet.
 *
 * Run:  node dist/examples/demo-wasm.js
 */

import { compileProgram } from "../src/compile.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";

/** The WebAssembly global, declared locally (the
 *  project's lib set does not carry it; Node has it). */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, unknown> };
};

const program = [
  "`WASM へのコンパイル：Int の定義だけがモジュールになる`",
  "a : 3",
  "b : a + 4",
  "c : b * 2 - 1",
  "d : 7 / 2",
  "m : 100 % 30",
  "inc : x ? x + 1",
  "g : inc 5",
  "rng : 1 ~ 5",
].join("\n");

console.log("--- program ---");
console.log(program);
console.log("--- values (値の段) ---");

const { values, notices } = evaluateProgram(program);
for (const v of values) {
  console.log(
    v.notYet !== undefined
      ? `line ${v.line}: ${v.text} => not-yet: ${v.notYet}`
      : `line ${v.line}: ${v.text} => ${v.value !== undefined ? printValue(v.value) : "!_"}`,
  );
}
for (const n of notices) {
  console.log(`information: line ${n.line}: ${n.reason}`);
}

const { wasm, compiled, skipped } = compileProgram(program);
const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
console.log(`wasm module: ${wasm.length} bytes`);
for (const name of compiled) {
  const fn = instance.exports[name] as () => bigint;
  console.log(`wasm export ${name} : () => ${fn().toString()}`);
}
for (const s of skipped) {
  console.log(`wasm skipped ${s.name} : ${s.reason}`);
}
