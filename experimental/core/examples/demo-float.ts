import { evaluateProgram, printValue } from "../src/evaluate.js";

// Floats and bit operators. A float lifts arithmetic to
// Float; failures are !_ with a notice, never a silent
// infinity. Bit operators run over Int in the 64-bit
// width. The last two lines are the same arithmetic
// bracket twice — without line breaks, and with.
const program = [
  "`浮動小数とビットの例`",
  "1.5 + 2.25",
  "3 * 1.5",
  "7.0 / 2",
  "7 / 2",
  "1.5 < 2",
  "12 && 10",
  "12 || 10",
  "12 ;; 10",
  "1 << 10",
  "1024 >> 4",
  "!!5",
  "[1.5 + 2.25 * 2]",
  "[",
  "\t1.5 +",
  "\t\t2.25 * 2",
  "]",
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
