import { evaluateProgram, printValue } from "../src/evaluate.js";
import { readProgram } from "../src/syntax.js";
import { deriveTypes } from "../src/types.js";

// IO, deliberately entangled: `#` writes through a place.
// The write's answer is V12 even in the spec, so the value
// stage refuses it by name — but the boundary is checked:
// a function address on the left of `#` is a level
// mismatch (R62), and writing to a difference or a shifted
// address is refused where it is read, because a
// difference is not a position (G21). A literal address,
// and a name holding one, are places.
const program = [
  "`IOの例：# は場所へ書く`",
  "p5 : 5",
  "q : $p5",
  "q # 7",
  "0x10 # 5",
  "a : 0x10",
  "a # 5",
].join("\n");

const refused = ["p5 : 5", "sh : $p5 + 0x10", "sh # 5"].join("\n");

console.log("--- program ---");
console.log(program);
console.log("--- values (値の段) ---");
const { values, notices } = evaluateProgram(program);
for (const row of values) {
  const shown = row.notYet !== undefined ? "not-yet: a # write (its answer is V12)" : printValue(row.value as never);
  console.log(`line ${row.line}: ${row.text}  =>  ${shown}`);
}
for (const notice of notices) {
  console.log(`information: line ${notice.line}: ${notice.reason}`);
}
try {
  readProgram(refused);
  console.log("the shifted write read without refusal (unexpected)");
} catch (error) {
  console.log(`reader: ${(error as Error).message}`);
}
console.log("generated type file:");
for (const line of deriveTypes(program).text.split("\n")) {
  console.log(line);
}
