/**
 * The value stage at work: the same program the reader demo reads,
 * now evaluated. Run with: npm run build && node dist/examples/demo-values.js
 */
import { evaluateProgram, printValue } from "../src/evaluate.js";

export const PROGRAM = [
  "`値の段の小さな例`",
  "inc : [x ? x + 1]",
  "pairs : 1 2 3 4 5",
  "[+ 2] [* 3] 5",
  "inc 5",
  "[+] pairs",
  "[* 2,] pairs",
  "0 <= 0 < 5",
  "(3 < 2) - 2",
  "5 / 0",
  "inc (3 < 2)",
  "nosuchname",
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
