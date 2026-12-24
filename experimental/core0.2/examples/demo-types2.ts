/**
 * Demo: the type file as the whole ledger — no RTTI.
 *
 * A type has to live somewhere. Sign puts it in the
 * `.st` file, keyed by the place it belongs to:
 *
 *   - an address value is a key of its own, and its
 *     line states the place's shape: written and read
 *     here, it is a heap cell, `Cell(W)` — a `#` write
 *     declares what stands there, and an `@` read at
 *     the same address takes that type back out.
 *     Nothing rides with the value at run time,
 *     because the place itself names the type.
 *   - an address the file only reads is an input:
 *     `@` is a single read, its line is `Input(E)`,
 *     and E does not settle in the file, so it stands
 *     open. Likewise `#` is a single write — a place
 *     only written is `Sink(W)`, W the written type.
 *   - a `#` write's own type is the destination
 *     address it answers.
 *   - what derivation still leaves open, the file's
 *     own shown code measures: `gcd 12 18` actually
 *     answers an Int, so gcd's return tail and r's
 *     type settle in the file — covered uses only.
 *
 * Run:  node dist/examples/demo-types2.js
 */

import { evaluateProgram, printValue } from "../src/evaluate.js";
import { deriveHeader } from "../src/types.js";

const program = [
  "port : 0x10000000",
  "out : port # 65",
  "v : @port",
  "sense : @0x10000004",
  "gcd : a b ? (b = 0) & a | gcd b (a % b)",
  "r : gcd 12 18",
].join("\n");

console.log("--- program ---");
console.log("`demo57 — 型は .st に全部ある: アドレスがキー、返値は実測、RTTI は無し`");
console.log(program);

console.log("--- values ---");
const { text, header } = deriveHeader(program);
console.log("導出した .st:");
console.log(text);
const { values } = evaluateProgram(program, { header });
for (const lv of values) {
  if (lv.value !== undefined && (lv.text.startsWith("port") || lv.text.startsWith("r :"))) {
    console.log(`${lv.text}  ==>  ${printValue(lv.value)}`);
  }
}
console.log("(# の書きと @ の読みはハード側の仕事なので、値の段には取り込まれない)");
