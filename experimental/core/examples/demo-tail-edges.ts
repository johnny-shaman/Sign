import { evaluateProgram, printValue } from "../src/evaluate.js";

// Return positions on edges (V10): a call on a `,` / `;`
// edge whose later edges are all !_ is a return — the
// call is held, the later edges are read first, and the
// loop turns at depth 5000 where the plain reading
// would run out of depth.
const program = [
  "`辺の返す所の例：後ろの辺が全部 !_ なら、辺の呼び出しも末尾`",
  "inc : x ? x + 1",
  "lz : n ? (3 < 2)",
  "lc : n ? (n < 1 & 9) | (lc (n - 1) , (3 < 2))",
  "lc 5000",
  "(inc , lz 99) 5",
  "cd : q ? (q < 1 & 0) | _ (cd (q - 1))",
  "cd 5000",
  "lv : n ? (n < 1 & 42) | lv (n - 1) ; inc",
  "lv 5000",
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
