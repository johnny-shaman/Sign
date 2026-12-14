/**
 * The vessel at work: a bracket holds a sequence as one value, the
 * product keeps its dimensions (`1 2 , 3 4` is two rows, the same
 * value as `[1 2] , [3 4]`), `==` compares deeply, and sequences
 * pass through mouths — spread over a plain function's mouths,
 * whole into one mouth, and from one composition stage to the next.
 * Run with: npm run build && node dist/examples/demo-vessel.js
 */
import { evaluateProgram, printValue } from "../src/evaluate.js";

export const PROGRAM = [
  "`器の例：並びが1つの値になる`",
  "vs : [1 2 3]",
  "vs",
  "1 2 , 3 4",
  "[1 2] , [3 4]",
  "[+] vs",
  "sub : [a b ? a - b]",
  "sub [10 3]",
  "[1 2] == [1 2]",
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
