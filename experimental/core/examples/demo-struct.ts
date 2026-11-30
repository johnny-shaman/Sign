/**
 * Structures at work (§2): a bare `name :` header holds a block of
 * fields, fields are gotten by name or by written position with
 * the literal key `'` (R26), a bracket pattern receives a
 * structure by matching field names, and `==` is the entity's
 * data being the same — nothing else.
 * Run with: npm run build && node dist/examples/demo-struct.js
 */
import { evaluateProgram, printValue } from "../src/evaluate.js";

export const PROGRAM = [
  "`構造体の例：欄は名前で引く`",
  "pt :",
  "\tx : 3",
  "\ty : 4",
  "pt ' y",
  "pt ' 0",
  "f : [x y] ? x + y",
  "f pt",
  "pt == pt",
].join("\n");

console.log("--- program ---");
console.log(PROGRAM);
console.log("--- values (値の段) ---");
const { values, notices } = evaluateProgram(PROGRAM);
for (const row of values) {
  const shown = row.notYet !== undefined ? `not-yet: ${row.notYet}` : printValue(row.value as never);
  console.log(`line ${row.line}: ${row.text}  =>  ${shown}`);
}
for (const notice of notices) {
  console.log(`information: line ${notice.line}: ${notice.reason}`);
}
