/**
 * Demo: the compiler. Sign definitions become a
 * WebAssembly module; running its exports gives the
 * same values as the interpreter. Every export returns
 * (value, present): present 0 is `!_`. A closure's
 * value is its delay record's address: `$` lifts a
 * function together with the arguments it has already
 * been given, and `@` forces it with the coproduct
 * added behind — captured first, then added. A
 * function input is a delay's address too, and `@f`
 * reads its record back to force it. What is
 * outside the slice is listed as skipped, with its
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
  "`WASM へのコンパイル：値と関数と分岐と遅延と合成とブロック本体と列と構造体と既定値と番地と書き込みがモジュールになる`",
  "a : 3",
  "b : a + 4",
  "inc : x ? x + 1",
  "dbl : x ? x * 2",
  "add : m n ? m + n",
  "go : x ? add (inc x) 10",
  "g5 : go 5",
  "sum : n ? (n < 1 & 0) | n + (sum (n - 1))",
  "s5 : sum 5",
  "plus1 : add 1",
  "u : plus1 5",
  "p : $add",
  "q : $[add 10]",
  "r : @q 5",
  "r2 : @p [3 4]",
  "use : f x ? @f x",
  "ua : use $inc 41",
  "ub : use $[add 10] 5",
  "comp : inc dbl",
  "cv : comp 5",
  "comp2 : [add 10] dbl",
  "cv2 : comp2 5",
  "uc : use $[inc dbl] 5",
  "abs : x ?",
  "  x < 0 : -x",
  "  x",
  "av : abs -7",
  "bsum : n ?",
  "  n < 1 : 0",
  "  n + bsum (n - 1)",
  "bs : bsum 5",
  "v : [10 20 30]",
  "v0 : v ' 0",
  "vl : v ' -1",
  "total : xs ? [+] xs",
  "sv : total v",
  "fst : [a b] ? a",
  "fv : fst [7 8]",
  "pt :",
  "  x : 3",
  "  y : 4",
  "px : pt ' x",
  "py : pt ' y",
  "gq :",
  "\t\tx",
  "\t\ty : x + 1",
  "\t? x + y",
  "qa : gq 5",
  "ad : 0x10 + 0x8",
  "wp : 08x8000 # 4660",
  "wr : 08x8000 ' 0",
  "lp : 08x8100 # 11",
  "lq : 08x8100 ' 1~ # 22",
  "lr2 : 08x8100 ' 2~ # 33",
  "lr : 08x8100 ' 2",
  "z : 2 < 1",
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

const { wasm, compiled, arities, closures, sequences, structures, skipped } = compileProgram(program);
const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
console.log(`wasm module: ${wasm.length} bytes`);
const samples: readonly bigint[] = [5n, 3n, 4n];
for (const name of compiled) {
  const fn = instance.exports[name] as (...args: bigint[]) => [bigint, number];
  if (closures.includes(name)) {
    const [at, present] = fn();
    console.log(
      `wasm export ${name} : () => ${present === 1 ? `delay at ${at}` : "!_"}`,
    );
    continue;
  }
  if (sequences.includes(name)) {
    const [at, present] = fn();
    console.log(
      `wasm export ${name} : () => ${present === 1 ? `sequence at ${at}` : "!_"}`,
    );
    continue;
  }
  if (structures.includes(name)) {
    const [at, present] = fn();
    console.log(
      `wasm export ${name} : () => ${present === 1 ? `structure at ${at}` : "!_"}`,
    );
    continue;
  }
  if (name === "total" || name === "fst" || name === "gq") {
    // A sequence mouth holds a record's address, and
    // a defaulted function takes (value, flag) pairs;
    // calling either with plain numbers would read a
    // record that is not there. Exercised through
    // sv, fv and qa.
    console.log(`wasm export ${name} : (… ) => … — see ${name === "total" ? "sv" : name === "fst" ? "fv" : "qa"}`);
    continue;
  }
  if (name === "use") {
    // A function input is an address; calling `use`
    // with numbers would read a record that is not
    // there. It is exercised through ua and ub instead.
    console.log("wasm export use : (delay, x) => forced — see ua and ub");
    continue;
  }
  const arity = arities[name] as number;
  const args = samples.slice(0, arity);
  const [value, present] = fn(...args);
  console.log(
    `wasm export ${name} : (${args.join(" ")}) => ${present === 1 ? value.toString() : "!_"}`,
  );
}
for (const s of skipped) {
  console.log(`wasm skipped ${s.name} : ${s.reason}`);
}
