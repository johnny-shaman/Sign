/**
 * Sign's own syntax, read by the spec-following reader.
 * Run with: npm run build && node dist/examples/demo-text.js
 *
 * The program is printed first, then the resolved tree of each line,
 * in the spec's notation: (construct …) (compose …) (apply …).
 */
import { printTree, readProgram } from "../src/syntax.js";

export const PROGRAM = [
  "`小さな例。コメントは文字列で書く`",
  "x : -353.15134",
  "Hello : `Hello`",
  "inc : [x ? x + 1]",
  "[+ 3] 4",
  "[+ 2] [* 3] 5",
  "1 2 3",
  "1, 2, 3",
  "inc 5",
  "_ 1 2 3",
  "5 [+ 1] 3",
].join("\n");

console.log("--- program ---");
console.log(PROGRAM);
console.log("--- read (読む段) ---");
const { definitions, lines } = readProgram(PROGRAM);
for (const [name, def] of definitions) {
  console.log(`define ${name} : kind ${def.kind}, tree ${printTree(def.tree)}`);
}
for (const line of lines) {
  console.log(`line ${line.line}: ${line.text}  =>  ${printTree(line.tree)}  (kind ${line.kind})`);
}
