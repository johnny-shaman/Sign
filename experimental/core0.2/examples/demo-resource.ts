import { evaluateProgram, printValue } from "../src/evaluate.js";

// Resources (V10): a tail call loops in place, so deep
// tail recursion answers; a non-tail computation that
// crosses the depth limit is cut off at the line — the
// line's answer is !_ with a notice, no operator rescues
// it, and an unread right side cannot cut anything.
const program = [
  "`資源の例：末尾は輪で回り、打ち切りは行の答え`",
  "down : n ?",
  "\tn < 1 : 0",
  "\tdown (n - 1)",
  "down 50000",
  "deep : n ?",
  "\tn < 1 : 0",
  "\t1 + (deep (n - 1))",
  "deep 100",
  "(deep 100000) | 0",
  "5 | (deep 100000)",
].join("\n");

console.log("--- program ---");
console.log(program);
console.log("--- values (値の段) ---");
const { values, notices } = evaluateProgram(program);
for (const row of values) {
  const shown = row.notYet !== undefined ? `not-yet: ${row.notYet}` : printValue(row.value as never);
  console.log(`line ${row.line}: ${row.text}  =>  ${shown}`);
}
for (const notice of notices) {
  console.log(`information: line ${notice.line}: ${notice.reason}`);
}
