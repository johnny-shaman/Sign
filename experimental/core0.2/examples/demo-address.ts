import { evaluateProgram, printValue } from "../src/evaluate.js";

// Literal addresses (R62/R98): `0x…` and width-prefixed
// `NxHHHH` are values in a 64-bit unsigned word. Address
// arithmetic stays in the address domain where it has an
// arrow; the mixed and arrowless forms answer !_ —
// carried — with their notices. A `k~` get shifts the
// address by k words of its born width; a range key is
// the unseen List of the places at those positions.
const program = [
  "`番地の例：0x… の算術と、ずらす取得`",
  "0x10 + 0x8",
  "04x1000 ' 1~",
  "0x10 && 0xF",
  "0x10 / 0x4",
  "0x10 ' [1 ~ 3]",
  "0x10 + 1",
  "(0x10 + 1) * 2",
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
