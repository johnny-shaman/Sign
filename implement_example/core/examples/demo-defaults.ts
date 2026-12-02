import { evaluateProgram, printValue } from "../src/evaluate.js";

// Parameter blocks and defaults (R107): under a bare header,
// one mouth per line — a name, a `name : default`, or a
// bracket row for a reference seat — and a shallower `?` row
// carries the body. A partial application left at a return
// site whose open mouths all carry defaults is filled.
const program = [
  "`既定値の例：仮引数ブロックと、戻り所での充填`",
  "gq :",
  "\t\tx",
  "\t\ty : 1",
  "\t? x + y",
  "gq 5",
  "gq 5 10",
  "t : y ? gq y",
  "t 1",
  "mix :",
  "\t\t[a b]",
  "\t\ty : 1",
  "\t? a + b + y",
  "mix [[1 2]]",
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
