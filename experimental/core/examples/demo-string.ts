import { evaluateProgram, printValue } from "../src/evaluate.js";

// Strings and chars: a string is a List of chars; chars share
// the arithmetic family with numbers.
const program = [
  "`文字列と文字の例：文字列は文字の List`",
  "s : `hello`",
  "s",
  "s ' 0",
  "s ' 1~",
  "\\a + 1",
  "`ab` == [\\a \\b]",
  "[+] `ab`",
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
