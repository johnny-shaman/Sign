/**
 * Demo: the compiler. Sign definitions become a
 * WebAssembly module; running its exports gives the
 * same values as the interpreter. Every export returns
 * (value, present): present 0 is `!_`. What is outside
 * the slice is listed as skipped, with its reason —
 * the compiler's form of not-yet.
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
  "`WASM へのコンパイル：値と関数と分岐がモジュールになる`",
  "a : 3",
  "b : a + 4",
  "c : b * 2 - 1",
  "d : 7 / 2",
  "m : 100 % 30",
  "inc : x ? x + 1",
  "add : m n ? m + n",
  "go : x ? add (inc x) 10",
  "g5 : go 5",
  "sum : n ? (n < 1 & 0) | n + sum (n - 1)",
  "s5 : sum 5",
  "fib : n ? (n < 2 & n) | fib (n - 1) + fib (n - 2)",
  "f10 : fib 10",
  "pick : (3 < 5 & 42) | 7",
  "z : 2 < 1",
  "plus1 : add 1",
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

const { wasm, compiled, arities, skipped } = compileProgram(program);
const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
console.log(`wasm module: ${wasm.length} bytes`);
const samples: readonly bigint[] = [5n, 3n, 4n];
for (const name of compiled) {
  const arity = arities[name] as number;
  const fn = instance.exports[name] as (...args: bigint[]) => [bigint, number];
  const args = samples.slice(0, arity);
  const [value, present] = fn(...args);
  console.log(
    `wasm export ${name} : (${args.join(" ")}) => ${present === 1 ? value.toString() : "!_"}`,
  );
}
for (const s of skipped) {
  console.log(`wasm skipped ${s.name} : ${s.reason}`);
}
