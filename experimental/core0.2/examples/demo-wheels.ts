import { evaluateProgram, printValue } from "../src/evaluate.js";

// The wheel-stops (V10): a call is fixed by its function
// and its actual arguments, so a tail loop that returns
// to a state it already passed, and a call re-entered
// with the same arguments while it is still being
// answered, can never answer. Both stop the line as
// V12 not-yet — before any limit is reached — and the
// next line runs. Mutual recursion itself is fine:
// definitions are collected before they are read (P2).
const program = [
  "`輪止めの例：前に通った状態へ戻る輪と、同じ実引数の再入`",
  "lp : n ? lp n",
  "lp 1",
  "u : n ? 1 + (u n)",
  "u 1",
  "even : n ? (n == 0 & 1) | odd (n - 1)",
  "odd : n ? (n == 0 & 0) | even (n - 1)",
  "even 10",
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
