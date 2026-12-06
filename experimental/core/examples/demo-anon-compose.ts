import { evaluateProgram, printValue } from "../src/evaluate.js";
import { deriveTypes } from "../src/types.js";

// Composition made only of anonymous functions: no name
// anywhere in the composition itself. Bracket lambdas
// standing side by side compose (L L), and what flows in
// runs through the stages in written order — the first
// function first (coproduct_spec §3.1, R40). The chain
// can end in a range, mix with a point-free fold, and be
// taken by address as a whole and opened again with @.
const program = [
  "`無名関数だけの合成：合成そのものに名前は無い`",
  "([x ? x + 1] [y ? y * 2]) 5",
  "c : [x ? x + 1] [y ? y * 2]",
  "c 5",
  "e : [x ? x + 1] [y ? y * 2] [z ? z - 3]",
  "e 10",
  "chain : [y ? y + 1] [x ? x ~ 5]",
  "chain 3",
  "mix : [x ? x + 1] [+]",
  "mix 10",
  "via : @$([x ? x + 1] [y ? y * 2])",
  "via 5",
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
console.log("generated type file:");
for (const line of deriveTypes(program).text.split("\n")) {
  console.log(line);
}
