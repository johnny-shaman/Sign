import { evaluateProgram, printValue } from "../src/evaluate.js";
import { deriveTypes } from "../src/types.js";

// The type file generator: plain Sign code carries no
// annotations; the types are derived on their own and
// written with ->, for a separate file. The conversion
// rules are followed through uses, and where an operation
// determines the type outright the signature says so
// concretely (Int, Float, Char, Str, Addr, Range): a get
// carries the elements' type, the range family pins its
// operands to Int, address arithmetic stays an address.
// What no operation determines stays A or ? — `x + 1`
// does not pin x, because it may be Int, Char or Float.
// Below, the same program's ordinary execution comes
// first, so the values the types describe stand next to
// the type file itself. Names the file does not define
// (w, w2) are inputs: at the value stage an undefined
// name is `!_`, so `h : w 5` is 5 and `w2 ~ 9` cannot
// form a range; in the type file they are listed as
// inputs, typed by their uses.
const program = [
  "`型ファイルの例：素のコードは無注釈のまま`",
  "inc : x ? x + 1",
  "add : a b ? a + b",
  "plus1 : add 1",
  "go : x ? plus1 (inc x)",
  "pt :",
  "\tx : 3",
  "\ty : 4",
  "gx : pt ' x",
  "lst : [1 2 3]",
  "total : [+] lst",
  "rng : 1 ~ 5",
  "term : rng ' 2",
  "ad2 : 0x10 + 0x8",
  "torange : x ? x ~ 5",
  "p : $inc",
  "open : @p",
  "sum : n ? (n < 1 & 0) | n + (sum (n - 1))",
  "use : f x ? @f x",
  "h : w 5",
  "r : w2 ~ 9",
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
console.log("generated type file:");
for (const line of deriveTypes(program).text.split("\n")) {
  console.log(line);
}
