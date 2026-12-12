import { evaluateProgram, printValue, readProgram, printTree } from "../src/index.js";

// The negations are revived (2026-12-04, the same day they
// were briefly abolished): `!=` and `!==` return as
// right-associative chain operators in the equality
// domain. Comparisons have two domains — the order family
// (`<` `>` `<=` `>=`) folds left, its three-term chain
// taking the middle; the equality family (`=` `==` `!=`
// `!==`) folds right, a chain reading as adjacent pairs
// sharing the middle term, at any length. And the
// negation selectors carry the surviving-side law: a `!_`
// on one side is strictly not equal to anything that is
// there, so the surviving side is answered.
// (`===` stays deleted: it was never in the table, and
// `==` followed by `=` still has no reading.)
try {
  evaluateProgram("1 === 1");
  console.log("1 === 1  =>  read (unexpected)");
} catch (error) {
  console.log(`1 === 1  =>  read error: ${(error as Error).message}`);
}
for (const src of ["x : 1 = 1 = 1", "x : 1 != 2 != 1", "x : 1 < 2 < 3"]) {
  const { rows } = readProgram(src);
  console.log(`${src}  =>  ${printTree(rows[0]?.tree as never)}`);
}

const program = [
  "`2つのドメイン：大小は左結合（3項は中を取る）、等値は右結合の連鎖`",
  "0 <= 0 < 5",
  "0 <= 5 < 5",
  "`右結合の連鎖：隣り合うペアが真ん中を共有する`",
  "1 != 2 != 1",
  "1 != 2 != 3",
  "1 = 1 = 2",
  "2 = 2 = 2",
  "`残っている側の法則：片方が !_ なら、残っている側が返る`",
  "(3 < 2) != 3",
  "3 != (3 < 2)",
  "(3 < 2) !== 3",
  "`生まれの違う同値は = では真、== では外れる（その否定も逆になる）`",
  "1 != 1.0",
  "1 !== 1.0",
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
