/**
 * Demo: the type file is a header. A source's types
 * are generated into a `.st` file of the same name,
 * in the same folder, and read back in as a header:
 * each name then carries its type — the left of the
 * arrow is the memory model itself, the mouths in
 * the shape they lie in — before the source is read.
 * A call folds by the type the name carries, so a
 * multi-mouth function calling itself, and a call
 * standing above its definition, fold like any other
 * call. A bracket seat is one mouth of that shape,
 * never split into its elements; a defaulted mouth
 * writes its default's type after a colon.
 *
 * Run:  node dist/examples/demo-header.js
 */

import { compileProgram } from "../src/compile.js";
import { evaluateProgram, printValue } from "../src/evaluate.js";
import { deriveHeader } from "../src/types.js";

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

const program = [
  "`demo49 — 型ファイル .st：ヘッダとして読み込むと、名前が型を持ち歩く`",
  "r : add2 3 4",
  "gcd : a b ? (b = 0) & a | gcd b (a % b)",
  "g : gcd 12 18",
  "add2 : a b ? a + b",
  "gq :",
  "\t\tx",
  "\t\ty : 1",
  "\t? x + y",
].join("\n");

console.log("--- program ---");
console.log(program);

const { text, header } = deriveHeader(program);
console.log("--- prog.st (自動生成・同じフォルダに置く) ---");
console.log(text);

console.log("--- values (値の段) ---");
const plain = evaluateProgram(program);
const plainOf = (prefix: string): string => printValue(plain.values.find((v) => v.text.startsWith(prefix))?.value as never);
console.log(`ヘッダ無し: r => ${plainOf("r :")}, g => ${plainOf("g :")}  (型が付いていないので、呼び出しは行のまま)`);
const headed = evaluateProgram(program, { header });
for (const v of headed.values) {
  console.log(
    v.notYet !== undefined
      ? `line ${v.line}: ${v.text} => not-yet: ${v.notYet}`
      : `line ${v.line}: ${v.text} => ${v.value !== undefined ? printValue(v.value) : "!_"}`,
  );
}

const plainCompiled = compileProgram(program);
console.log(`ヘッダ無し: wasm skipped: ${plainCompiled.skipped.map((s) => s.name).join(", ")}`);
const { wasm, skipped } = compileProgram(program, header);
const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
const exportsRec = instance.exports as Record<string, Exported | undefined>;
const ex = (n: string): Exported => exportsRec[n] as Exported;
console.log(`wasm module: ${wasm.length} bytes, skipped: ${skipped.length}`);
console.log("--- wasm ---");
const val = (p: [bigint, number]): bigint | undefined => (p[1] === 1 ? p[0] : undefined);
console.log(`r : add2 3 4 (定義より上の呼び出し) => ${val(ex("r")())}`);
console.log(`g : gcd 12 18 (多口の自己再帰)     => ${val(ex("g")())}`);
