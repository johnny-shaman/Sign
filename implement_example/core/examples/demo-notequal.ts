import { evaluateProgram, printValue } from "../src/evaluate.js";

// The negations: `!=` denies the tier-13 `=` (by value
// across the number family), `!==` denies `==` (the data
// itself). Neither folds — as point-free forms they are
// plain two-argument functions (R32), like the shifts.
const program = [
  "`否定の例：!= は = の、!== は == の否定`",
  "3 != 4",
  "3 != 3",
  "3 !== 4",
  "[1 2] !== [1 3]",
  "inc : x ? x + 1",
  "dbl : x ? x * 2",
  "$inc !== $dbl",
  "[!=] 3 4",
  "[<<] 3 4",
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
