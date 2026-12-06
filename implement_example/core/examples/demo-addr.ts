import { evaluateProgram, printValue } from "../src/evaluate.js";

// Function addresses (R49/R62/R78): `$` turns a function into
// a value that can travel; `@` lowers an address back to the
// function; addresses compare by tree identity.
const program = [
  "`番地の例：$ で関数を値にし、@ で下ろす`",
  "inc : x ? x + 1",
  "dbl : x ? x * 2",
  "$inc",
  "$inc == $inc",
  "$inc == $dbl",
  "@$inc 5",
  "use : f x ? @f x",
  "use $dbl 5",
  "$5",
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
