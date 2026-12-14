/**
 * Demo: the left of an arrow is the passed value's
 * type.
 *
 * A function's left side is not declared ahead of
 * time — it is the type of the value actually passed.
 * So the `.st` measures the left from the file's own
 * shown calls, the same way it measures returns:
 *
 *   - `gcd 12 18` passes two Ints, so both of gcd's
 *     seats settle to Int.
 *   - `cd`'s second seat is an open bracket pattern:
 *     it keeps its openness and takes the elements'
 *     measured birth — [Int ~Int].
 *   - a structure's type rides in its key names:
 *     each field is an identifier pair carrying a
 *     type. A seat the shown code hands a structure
 *     to takes the structure itself — pairs and all —
 *     whether the seat opens it by key name or takes
 *     it whole. The structure's own name (pt) is not
 *     a type name; the structure is just a structure.
 *
 * Run:  node dist/examples/demo-types3.js
 */

import { evaluateProgram, printValue } from "../src/evaluate.js";
import { deriveHeader } from "../src/types.js";

const program = [
  "gcd : a b ? (b = 0) & a | gcd b (a % b)",
  "r : gcd 12 18",
  "cd : n [~s] ?",
  "\tn = 0 : s ' 0",
  "\tcd (n - 1) (s ' 1~)",
  "t : cd 2 [10 20 30]",
  "pt :",
  "\tx : 3",
  "\ty : 4",
  "gx : s ? s ' x",
  "u : gx pt",
  "sub : [y x] ? y - x",
  "w : sub pt",
].join("\n");

console.log("--- program ---");
console.log("`demo58 — 左の型は、渡された値の型: 口も実測、構造体はキー名が型を運ぶ`");
console.log(program);

console.log("--- values ---");
const { text, header } = deriveHeader(program);
console.log("導出した .st:");
console.log(text);
const { values } = evaluateProgram(program, { header });
for (const lv of values) {
  if (
    lv.value !== undefined &&
    (lv.text.startsWith("r :") || lv.text.startsWith("t :") || lv.text.startsWith("u :") || lv.text.startsWith("w :"))
  ) {
    console.log(`${lv.text}  ==>  ${printValue(lv.value)}`);
  }
}
