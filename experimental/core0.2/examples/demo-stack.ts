import { evaluateProgram, printValue } from "../src/evaluate.js";

// The own-stack machine (V10): the value stage's
// evaluations are generators on an array, turned by one
// driver loop, so how deep a program can go is decided
// by the depth limit and by memory — not by the JS
// stack. A deep non-tail recursion answers truly when
// the limit is raised, and is cut by the limit (never
// answered wrongly) when it is not.
const program = [
  "`自前のスタック機械の例：深い非末尾の再帰`",
  "sum : n ? (n < 1 & 0) | n + (sum (n - 1))",
  "sum 50000",
].join("\n");

console.log("--- program ---");
console.log(program);
console.log("--- values (値の段) ---");
for (const [label, options] of [
  ["default limit (10000)", undefined],
  ["nestLimit: 1000000", { nestLimit: 1000000 }],
] as const) {
  const { values, notices } = evaluateProgram(program, options);
  console.log(`-- ${label} --`);
  for (const row of values) {
    const shown = row.notYet !== undefined ? `not-yet: ${row.notYet}` : printValue(row.value as never);
    console.log(`line ${row.line}: ${row.text}  =>  ${shown}`);
  }
  for (const notice of notices) {
    console.log(`information: line ${notice.line}: ${notice.reason}`);
  }
}
