/**
 * Demo: chars and strings reach the compiled stage.
 * A char literal's value is its code point, and its
 * kind stays Char: shifting one char by a number (+
 * or -) gives a char back, every other combination
 * gives a number — the value stage's own
 * determination, as types.ts states it. A string is
 * a List of chars (§2): a sequence record of code
 * points, so gets, slices, folds and recursion by
 * slices walk it like any row, it flows through
 * functions whole (a forwarded parameter takes the
 * kind of the seat it fills), and `#` writes its
 * chars in order, once each — the MMIO guarantee.
 * These are a compiler's first tools: the program
 * below lexes a line of Sign source with them.
 *
 * Run:  node dist/examples/demo-strings.js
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

type Exported = (...args: bigint[]) => [bigint, number];

const program = [
  "`demo48 — 文字と文字列：文字列は文字の List。字句読みの道具がコンパイル段に揃った`",
  "line : `inc : x ? x + 1`",
  "sp : ` ` ' 0",
  "len : s ? ((s ' 0) & 1 + (len (s ' 1~))) | 0",
  "cntSp : s ? ((s ' 0) & (((s ' 0) = sp & 1) | 0) + cntSp (s ' 1~)) | 0",
  "head : s ? s ' 0",
  "tail : s ? s ' -1",
  "up : \\a + 1",
  "both : \\a + \\b",
  "n : len line",
  "spaces : cntSp line",
  "h : head line",
  "t : tail line",
  "w : 01x9000 # line",
  "b0 : 01x9000 ' 0",
  "b5 : 01x9005 ' 0",
].join("\n");

console.log("--- program ---");
console.log(program);
console.log("--- values (値の段) ---");

const { values } = evaluateProgram(program);
for (const v of values) {
  console.log(
    v.notYet !== undefined
      ? `line ${v.line}: ${v.text} => not-yet: ${v.notYet}`
      : `line ${v.line}: ${v.text} => ${v.value !== undefined ? printValue(v.value) : "!_"}`,
  );
}

const { wasm, skipped } = compileProgram(program);
const instance = new WebAssembly.Instance(new WebAssembly.Module(wasm), {});
const exportsRec = instance.exports as Record<string, Exported | undefined>;
const ex = (n: string): Exported => exportsRec[n] as Exported;
console.log(`wasm module: ${wasm.length} bytes, skipped: ${skipped.length}`);
console.log("--- wasm ---");
const val = (p: [bigint, number]): bigint | undefined => (p[1] === 1 ? p[0] : undefined);
console.log(`up : \\a + 1     => ${val(ex("up")())}  (a char shifted by a number: the char \\b)`);
console.log(`both : \\a + \\b  => ${val(ex("both")())}  (two chars: a number)`);
console.log(`n : len line    => ${val(ex("n")())}  (recursion by slices counts the chars)`);
console.log(`spaces          => ${val(ex("spaces")())}  (chars compared to a char taken from a string)`);
console.log(`h : head line   => ${val(ex("h")())}  (the char \\i)`);
console.log(`t : tail line   => ${val(ex("t")())}  (the char \\1)`);
console.log(`w : # line      => ${val(ex("w")())}  (the write answers its destination, 案1)`);
console.log(`b0, b5          => ${val(ex("b0")())}, ${val(ex("b5")())}  (the chars landed as bytes, in order)`);
