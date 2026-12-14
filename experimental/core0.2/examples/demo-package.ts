/**
 * Demo: the package system's egg — prefix `#` and
 * postfix `@`.
 *
 * A definition whose name carries a leading `#` is
 * marked as the file's face: `#` is export_internal,
 * `##` export_external, `###` export_pin. The mark is
 * stripped for the name's identity — `#inc` defines
 * `inc`, and use sites write the bare name.
 *
 * A line that is a string naming a package, with
 * postfix `@~` — `` `lib.sn`@~ `` — is an import: read
 * it (@) and spread its bindings here (~). Only the
 * marked definitions cross over, plus the private
 * names their trees cannot stand without; a name the
 * importing file defines itself always wins. The name
 * is written as it is, never a path — the host hands
 * sources in by name.
 *
 * Run:  node dist/examples/demo-package.js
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
  "`lib.sn — 顔は # の付いた定義だけ`",
  "#inc: x? x + 1",
  "base: 40",
  "#answer: base + 2",
  "secret: 99",
].join("\n");

const program = [
  "`demo54 — パッケージの卵：前置 # と後置 @`",
  "`lib.sn`@~",
  "doubled: inc 41",
  "inc 5",
  "answer",
].join("\n");

console.log("--- program ---");
console.log("--- lib.sn ---");
console.log(lib);
console.log("--- main.sn ---");
console.log(program);

const imports = new Map([["lib.sn", lib]]);
const read = readProgram(program, undefined, { imports });
console.log("--- values ---");
console.log(`取り込み: ${read.imports.map((i) => `${i.name} (${i.resolved ? "解決" : "未解決"})`).join(", ")}`);
console.log(
  `撒かれた定義: ${[...read.definitions.entries()]
    .map(([n, e]) => (e.exportLevel !== undefined ? `${n} (#×${e.exportLevel})` : n))
    .join(", ")} — secret は来ていない`,
);
const values = evaluateProgram(program, { imports });
for (const v of values.values) {
  if (v.text.includes(":")) continue;
  console.log(`値の段: ${v.text} => ${v.value !== undefined ? printValue(v.value) : "!_"}`);
}

const { wasm, skipped } = compileProgram(program, undefined, { imports });
const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
const exportsRec = instance.exports as Record<string, Exported | undefined>;
const val = (p: [bigint, number]): bigint | undefined => (p[1] === 1 ? p[0] : undefined);
console.log(`WASM: ${wasm.length} バイト, skipped: ${skipped.length}`);
console.log(`WASM: inc 5 => ${val((exportsRec["inc"] as Exported)(5n))}, doubled => ${val((exportsRec["doubled"] as Exported)())}, secret => ${exportsRec["secret"] === undefined ? "なし" : "ある"}`);
