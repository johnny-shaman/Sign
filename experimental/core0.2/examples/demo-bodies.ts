/**
 * Block bodies at work: branches, a procedure, and recursion.
 * Run with: npm run build && node dist/examples/demo-bodies.js
 * (Indentation below is TABs, as in alpha1.)
 */
import { evaluateProgram, printValue } from "../src/evaluate.js";

export const PROGRAM = [
  "`本体の例：枝と手続きと再帰`",
  "pr : x ?",
  "\tx < 0 : 1",
  "\tx * 2",
  "sum : n ?",
  "\tn < 1 : 0",
  "\tn + (sum (n - 1))",
  "proc : x ?",
  "\tx + 1",
  "\tx * 10",
  "pr 3",
  "pr -5",
  "sum 5",
  "proc 3",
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
