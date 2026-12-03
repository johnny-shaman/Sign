import { evaluateProgram, printValue } from "../src/evaluate.js";

// The negations are abolished (2026-12-04): `!=` and `!==`
// were negation selectors, and the language does not need
// them — "different" is said with the positive `=` / `==`
// and a `|` fall-through. They were deleted from the
// operator table outright: an operator cannot follow an
// operator, so every deleted spelling fails as an ordinary
// read error, with no refusal machinery to keep.
const deleted = ["3 != 4", "3 !== 4", "[!=] 3 4", "a!=4", "1 === 1"];
console.log("--- deleted spellings ---");
for (const src of deleted) {
  try {
    evaluateProgram(src);
    console.log(`${src}  =>  read (unexpected)`);
  } catch (error) {
    console.log(`${src}  =>  read error: ${(error as Error).message}`);
  }
}

// The positive forms: `=` by value across the number
// family, `==` the data itself, and the branch that takes
// the other side by falling through.
const program = [
  "`正の形：違うことは = / == と | の落下で言う`",
  "1 = 1.0",
  "1 == 1.0",
  "[1 2] == [1 3]",
  "pick : y ? (y = 2 & 10) | 20",
  "pick 3",
  "pick 2",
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
