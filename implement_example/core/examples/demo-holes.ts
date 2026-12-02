/**
 * Holes at work: a bare `_` in a plain function's mouth makes a
 * function (R16), surplus arguments fill holes (R34), and a hole at
 * the last mouth followed by a function composes the identity (R46).
 * Run with: npm run build && node dist/examples/demo-holes.js
 */
import { evaluateProgram, printValue } from "../src/evaluate.js";

export const PROGRAM = [
  "`穴の例：_ が関数を作る`",
  "sub : [a b ? a - b]",
  "h : sub _ 3",
  "g : sub 10 _",
  "h 10",
  "g 3",
  "sub _ 3 10",
  "inc : [x ? x + 1]",
  "inc _ inc 5",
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
