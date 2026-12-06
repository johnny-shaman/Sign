/**
 * Bracket functions at work: a parameter written with one bracket
 * is one reference seat (R64). The whole row (or one vessel) is
 * received in that seat, and the pattern inside the bracket says
 * how it is taken apart — names project from the front, a spread
 * name takes the rest as one List, and a nested bracket mirrors a
 * nested vessel.
 * Run with: npm run build && node dist/examples/demo-pattern.js
 */
import { evaluateProgram, printValue } from "../src/evaluate.js";

export const PROGRAM = [
  "`参照の例：仮引数のカッコが席になる`",
  "fp : [a b c] ? a + b",
  "fp 1 2",
  "fp [1 2]",
  "wr : [x ~xs] ? xs",
  "wr 1 2 3",
  "np : [[a b] c] ? a + c",
  "np [1 2] 9",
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
