import { evaluateProgram, printValue } from "../src/evaluate.js";

// Keys of the projection are literals (R26): a name, a
// position, a range. The `~k` and `[k]` forms are one key
// (R79) — the slice of that single position, kept as a
// vessel where the plain position key gives the element.
// A computed key is refused by name.
const program = [
  "`鍵の例：~k と [k] は1つ分の切り出し`",
  "[1 2 3] ' 1",
  "([1 2 3] ' ~1) == 2",
  "[1 2 3] ' ~-1",
  "pt :",
  "\tx : 3",
  "\ty : 4",
  "pt ' [0]",
  "pt ' ~1",
  "[1 2 3] ' (1 + 1)",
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
