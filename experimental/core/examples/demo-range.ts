/**
 * Ranges at work (§3.7, R26, R51): `a ~ b` is an interval value,
 * a range written as a literal key of `'` slices a List or a
 * structure (a structure's slice keeps its field names), and a
 * `~` against a sequence spreads it into the row.
 * Run with: npm run build && node dist/examples/demo-range.js
 */
import { evaluateProgram, printValue } from "../src/evaluate.js";

export const PROGRAM = [
  "`範囲の例：区間の値、範囲の鍵、撒く`",
  "1 ~ 5",
  "5 ~ 1",
  "[1 2 3] ' 1~",
  "[1 2 3] ' [0 ~ 1]",
  "[1 2 3] ' [2 ~ 0]",
  "pt :",
  "\tx : 3",
  "\ty : 4",
  "pt ' 1~",
  "1 ~* 2 ~ 256",
  "(1 ~* 2 ~ 256) ' [0 ~ 3]",
  "sub : a b ? a - b",
  "vs : 3 10",
  "sub vs~",
].join("\n");

console.log("--- program ---");
console.log(PROGRAM);
console.log("--- values (値の段) ---");
const { values, notices } = evaluateProgram(PROGRAM);
for (const row of values) {
  const shown = row.notYet !== undefined ? `not-yet: ${row.notYet}` : printValue(row.value as never);
  console.log(`line ${row.line}: ${row.text}  =>  ${shown}`);
}
for (const notice of notices) {
  console.log(`information: line ${notice.line}: ${notice.reason}`);
}
