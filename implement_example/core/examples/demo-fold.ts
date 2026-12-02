import { evaluateProgram, printValue } from "../src/evaluate.js";

// Folds (R31): [<] / [<=] are min, [>] / [>=] are max,
// [==] / [=] give the common value or !_.
const program = [
  "`畳みの例：[<] は min、[>] は max、[==] は全部等しいか`",
  "[<] [3 1 2]",
  "[>] [3 1 2]",
  "[==] [2 2 2]",
  "[==] [2 2 3]",
  "[<] `cab`",
  "[+] [1 2 3]",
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
