/**
 * Demo: the two ways to use a package.
 *
 * `@~` spreads the whole file here — its marked
 * definitions land in this file's namespace. Or the
 * package is held as one value: `Name@` is the
 * package as a structure of its marked definitions,
 * to keep whole in an identifier (`lib: Foo@`) or to
 * pull one function out of (`foo: foo @ Foo@`). The
 * name is an identifier — a same-folder file, or a
 * library the package manager provides, needs no
 * string and no path.
 *
 * Held this way, the package's definitions stand
 * under hidden names: nothing leaks into the file's
 * namespace, and a private name is not a field, so
 * it cannot be pulled out either.
 *
 * Run:  node dist/examples/demo-package2.js
 */

import { compileProgram } from "../src/compile.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { readProgram } from "../src/syntax.js";

/** The WebAssembly global, declared locally (the
 *  project's lib set does not carry it; Node has it). */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (
    module: object,
    imports: Record<string, never>,
  ) => { readonly exports: Record<string, unknown> };
};

type Exported = (...args: bigint[]) => [bigint, number];

const lib = [
  "`Foo — 顔は # の付いた定義だけ`",
  "#foo: x? x + 1",
  "base: 40",
  "#answer: base + 2",
  "secret: 99",
].join("\n");

const program = [
  "`demo55 — パッケージの二つの使い方`",
  "`撒く形: Foo@~ でファイル全体`",
  "Foo@~",
  "foo 41",
  "answer",
  "`単体で持つ形: 識別子の中に構造体として`",
  "bar: foo @ Foo@",
  "bar 100",
  "lib: Foo@",
  "lib ' answer",
].join("\n");

console.log("--- program ---");
console.log("--- Foo ---");
console.log(lib);
console.log("--- main.sn ---");
console.log(program);

const imports = new Map([["Foo", lib]]);
const read = readProgram(program, undefined, { imports });
console.log("--- values ---");
console.log(`取り込み: ${read.imports.map((i) => `${i.name} (${i.resolved ? "解決" : "未解決"})`).join(", ")}`);
console.log(
  `このファイルの名前: ${[...read.definitions.keys()].filter((n) => !n.startsWith("$pkg$")).join(", ")} — 単体で持った分の定義は隠し名の下`,
);
const values = evaluateProgram(program, { imports });
for (const v of values.values) {
  if (v.text.includes(":")) continue;
  console.log(`値の段: ${v.text} => ${v.value !== undefined ? printValue(v.value) : "!_"}`);
}

const { wasm, skipped } = compileProgram(program, undefined, { imports });
console.log(`WASM: ${wasm.length} バイト, skipped: ${skipped.length}`);
// The same calls, as definitions the module exports.
const check = compileProgram(`${program}\nr: bar 100\nr2: lib ' answer\n`, undefined, { imports });
const instance = new WebAssembly.Instance(new WebAssembly.Module(check.wasm), {});
const exportsRec = instance.exports as Record<string, Exported | undefined>;
const val = (p: [bigint, number]): bigint | undefined => (p[1] === 1 ? p[0] : undefined);
console.log(`WASM: bar 100 => ${val((exportsRec["r"] as Exported)())}, lib ' answer => ${val((exportsRec["r2"] as Exported)())}`);
