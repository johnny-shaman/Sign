import { evaluateProgram, printValue } from "../src/evaluate.js";

// Multi-line brackets (R117): a multi-line bracket stands on
// its own lines — after the opening bracket a line break,
// every row on its own line, and a line break before the
// closing bracket too. A structure is DEFINED by an indented
// block of fields; brackets generate a value on the spot —
// which is how a structure is written inside a function
// block, where indented rows are branches. Field separators
// are line breaks, always.
const program = [
  "`複数行の括りの例：定義は字下げ、カッコはその場で生成`",
  "pt :",
  "\tx : 3",
  "\ty : 4",
  "f : n ?",
  "\tn > 0 : [",
  "\t\t\ta : 1",
  "\t\t\tb : 2",
  "\t\t]",
  "\t[",
  "\t\ta : 0",
  "\t\tb : 0",
  "\t]",
  "f 5",
  "f -1",
  "v : [",
  "\t1 2",
  "\t3 4",
  "]",
  "v ' [0 ~ 1]",
  "[",
  "\tx : 3",
  "\ty : 4",
  "] == pt",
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
